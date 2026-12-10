"""멱등 요청 서비스. 입고와 T3의 주문 명령(생성, 수정, 확정, 출고)이 함께 쓴다.

뷰가 부르는 순서(API 명세서 5절, R5):

    key = read_idempotency_key(request)          # 헤더 형식. 400이면 여기서 끝난다.
    ...본문 형식 검증(저장 상태와 무관)...          # 400이면 여기서 끝난다.
    return run_idempotent(
        request, key=key, membership=self.membership,
        operation="receipts.create", target_key="collection",
        canonical={"product_id": "...", "quantity": 5},   # 검증과 정규화를 마친 JSON 값만
        work=lambda: (201, body),                          # 저장 상태 검증과 업무
    )

run_idempotent는 쓰기 트랜잭션 하나를 열고 다음 순서로 처리한다.

1. 같은 범위(조직, 요청자, 작업, 대상, 키)의 저장된 결과를 찾는다. 같은 정규 해시면 저장된 상태와 본문을
   그대로 재생하고, 해시가 다르면 409 IDEMPOTENCY_KEY_CONFLICT다(원래 기록은 건드리지 않는다).
2. 없으면 키 행을 INSERT로 선점한다. 동시에 같은 키가 오면 두 번째는 유일 인덱스에서 첫 요청이 끝나기를
   기다리고, 첫 요청이 커밋하면 IntegrityError를 받아 저장된 행을 다시 읽어 재생한다(R6).
3. work()를 세이브포인트 안에서 실행한다. (상태, 본문)을 돌려주면 같은 행에 저장하고 함께 커밋한다.
   work()가 (상태, 본문, 한 번만 보낼 필드)를 돌려주면 세 번째 딕셔너리는 저장하지 않고 이 응답에만 합친다
   (구성원의 임시 비밀번호처럼 DB에 평문으로 남기면 안 되는 값. 재생은 저장된 본문만 돌려주므로 그 값이 없다).
   DeterministicConflict를 내면 업무 변경만 세이브포인트까지 되돌리고 409 응답을 저장해 커밋한다.
4. 그 밖의 예외(입력 오류 400, 404, 예기치 않은 오류, 잠금 시간 초과)는 키 행까지 전부 롤백된다.
   이 요청들은 저장되지 않으므로 같은 키로 다시 보내면 새 요청으로 처리된다.

권한(멤버십, 역할)은 호출하는 뷰의 OrganizationScopedMixin이 이 서비스보다 먼저 확인한다. 재생도 그 뒤에
일어나므로 권한을 회수한 뒤의 재생은 막힌다.
"""

import hashlib
import json

from django.conf import settings
from django.db import IntegrityError, connection, transaction
from django.http import JsonResponse

from config.api_exceptions import InvalidInput
from config.problems import problem_response
from config.query_params import parse_uuid
from idempotency.models import IdempotencyRecord

KEY_HEADER = "Idempotency-Key"
# 저장하는 결과 상태. 모델 CHECK 제약과 같다. 400, 404, 5xx는 저장하지 않는다.
STORED_STATUSES = (200, 201, 409)


class DeterministicConflict(Exception):
    """결정적 업무 409(INSUFFICIENT_STOCK, ORDER_STATE_CONFLICT). 응답을 저장하고 재생한다.

    code는 config.problems.PROBLEMS의 409 코드, extra는 shortages나 conflicts 같은 확장 필드다.
    """

    def __init__(self, code, extra=None):
        super().__init__(code)
        self.code = code
        self.extra = extra


def read_idempotency_key(request):
    """Idempotency-Key 헤더를 UUIDv4로 읽는다. 없거나 형식이 틀리면 400 INVALID_INPUT."""
    raw = request.headers.get(KEY_HEADER)
    parsed = parse_uuid(raw) if raw else None
    if parsed is None or parsed.version != 4:
        raise InvalidInput([{"field": KEY_HEADER, "message": "UUIDv4 형식의 요청 키를 헤더에 담아 보내세요."}])
    return parsed


def canonical_request_hash(method, operation, target_key, canonical):
    """검증한 필드의 정규 JSON(키 정렬, 구분자 고정)과 메서드, 작업, 대상을 묶어 SHA-256을 구한다."""
    payload = json.dumps(
        {"method": method, "operation": operation, "target_key": target_key, "request": canonical},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(payload.encode("ascii")).hexdigest()


def set_write_lock_timeout():
    """R4: 현재 트랜잭션에서만 잠금 대기 시간을 제한한다(트랜잭션이 끝나면 원래 값으로 돌아간다)."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT set_config('lock_timeout', %s, true)", [settings.WRITE_LOCK_TIMEOUT])


def _json_response(status, body):
    content_type = "application/problem+json" if status == 409 else "application/json"
    return JsonResponse(body, status=status, content_type=content_type)


def _replay(request, record, request_hash):
    if record.request_hash != request_hash:
        return problem_response(request, "IDEMPOTENCY_KEY_CONFLICT")
    if record.response_status is None:
        # 선점한 트랜잭션 밖에서는 빈 응답 열이 보이지 않아야 한다. 보이면 저장 계약 위반이다.
        raise RuntimeError("멱등 기록에 저장된 응답이 없습니다.")
    return _json_response(record.response_status, record.response_body)


def run_idempotent(request, *, key, membership, operation, target_key, canonical, work):
    request_hash = canonical_request_hash(request.method, operation, target_key, canonical)
    scope = {
        "org_id": membership.org_id,
        "user_id": membership.user_id,
        "operation": operation,
        "target_key": target_key,
        "key": key,
    }
    with transaction.atomic():
        existing = IdempotencyRecord.objects.filter(**scope).first()
        if existing is not None:
            return _replay(request, existing, request_hash)

        try:
            with transaction.atomic():
                record = IdempotencyRecord.objects.create(request_hash=request_hash, **scope)
        except IntegrityError:
            # 같은 키의 다른 요청이 먼저 커밋했다. 선점 실패가 아닌 다른 제약 위반이면 그대로 올린다.
            existing = IdempotencyRecord.objects.filter(**scope).first()
            if existing is None:
                raise
            return _replay(request, existing, request_hash)

        # 잠금 대기 제한은 키를 선점한 뒤에 건다. 같은 키의 재시도는 첫 요청이 끝날 때까지 기다렸다가
        # 재생해야 하므로(R6), 키 선점 대기에는 이 제한을 적용하지 않는다.
        set_write_lock_timeout()
        once = None
        try:
            with transaction.atomic():
                result = work()
            status, body = result[0], result[1]
            once = result[2] if len(result) > 2 else None
        except DeterministicConflict as conflict:
            problem = problem_response(request, conflict.code, extra=conflict.extra)
            status, body = problem.status_code, json.loads(problem.content)

        if status not in STORED_STATUSES:
            raise ValueError(f"저장할 수 없는 응답 상태입니다: {status}")
        record.response_status = status
        record.response_body = body
        record.save(update_fields=["response_status", "response_body"])
    return _json_response(status, {**body, **once} if once else body)
