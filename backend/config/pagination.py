import base64
import json
import re
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone

from django.db import connection, transaction
from django.db.models import Q
from rest_framework.pagination import BasePagination
from rest_framework.response import Response

from config.api_exceptions import InvalidInput
from config.query_params import parse_uuid
from config.serializer_fields import UtcDateTimeField

_DIGITS = re.compile(r"[0-9]+")
_CURSOR_CHARS = re.compile(r"[A-Za-z0-9_-]+")
# 이보다 긴 숫자는 int() 변환 전에 거절한다(Python의 정수 문자열 길이 제한에 닿으면 500이 난다).
_MAX_DIGITS = 9
# cursor는 JSON(UTF-8)을 base64url로 담는다. 가장 긴 정상 cursor는 SKU(최대 64자)가 JSON에서 문자당 가장 길게 부풀 때
# (제어 문자는 \u00XX 6바이트, 한글 3바이트, 이모지 4바이트)이고 약 624자다(test_keyset_pagination이 확인한다).
# 여유를 두고 768자를 넘으면 JSON을 해석하기 전에 거절한다.
_MAX_CURSOR_LENGTH = 768
# 문자열 키는 SKU뿐이다(Product.sku max_length=64).
_MAX_STR_LENGTH = 64

# 정렬 키 값의 종류. cursor 안에서는 모두 문자열로 담는다.
STR = "str"
UUID = "uuid"
DATETIME = "datetime"
INT = "int"

NEXT = "n"
PREVIOUS = "p"


@dataclass(frozen=True)
class Keyset:
    """목록 하나의 정렬 키. fields는 (queryset 조회 이름, 값 종류)이고 마지막은 행을 하나로 정하는 열이다.

    모든 키가 같은 방향이다(descending이면 전부 내림차순). name은 cursor에 들어가 다른 목록의 cursor를 거절하는 데 쓴다.
    """

    name: str
    fields: tuple
    descending: bool = False


class _BadCursor(ValueError):
    pass


def _encode_value(kind, value):
    if kind == DATETIME:
        return value.astimezone(timezone.utc).isoformat()
    return str(value)


def _decode_value(kind, raw):
    """cursor 안의 값 하나를 종류에 맞게 엄격히 해석한다. 맞지 않으면 _BadCursor."""
    if not isinstance(raw, str):
        raise _BadCursor
    if kind == INT:
        # 사용자 id(bigint)처럼 음수가 없는 정수. 자릿수를 제한해 int 변환과 PostgreSQL bigint 범위를 지킨다.
        if not re.fullmatch(r"[0-9]{1,18}", raw):
            raise _BadCursor
        return int(raw)
    if kind == UUID:
        parsed = parse_uuid(raw)
        if parsed is None:
            raise _BadCursor
        return parsed
    if kind == DATETIME:
        try:
            parsed = datetime.fromisoformat(raw)
            if parsed.tzinfo is None or parsed.utcoffset() is None:
                raise _BadCursor
            return parsed.astimezone(timezone.utc)
        except (ValueError, OverflowError):
            raise _BadCursor from None
    # 문자열: 저장된 SKU가 가질 수 있는 값은 모두 받는다(U+200B, U+00AD 같은 서식 문자 포함).
    # 길이 제한, NUL(PostgreSQL이 못 받는다), 짝 없는 서로게이트(UTF-8로 못 바꾼다), 공백 문자(SKU는 공백이 없다
    # product_sku_normalized)만 거절한다.
    if not 1 <= len(raw) <= _MAX_STR_LENGTH or chr(0) in raw or any(char.isspace() for char in raw):
        raise _BadCursor
    try:
        raw.encode("utf-8")
    except UnicodeEncodeError:
        raise _BadCursor from None
    return raw


def encode_cursor(keyset, direction, values, inclusive=False):
    payload = {"l": keyset.name, "d": direction, "k": [_encode_value(kind, v) for (_, kind), v in zip(keyset.fields, values)]}
    if inclusive:
        payload["i"] = 1
    # ensure_ascii=False: 한글 SKU가 문자당 6바이트(\uXXXX)로 부풀어 cursor가 한도를 넘지 않게 한다.
    text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    return base64.urlsafe_b64encode(text.encode("utf-8")).decode("ascii").rstrip("=")


def decode_cursor(keyset, raw):
    """(방향, 키 값 튜플, 경계 포함 여부)를 돌려준다. 우리가 낸 모양과 한 글자라도 다르면 _BadCursor다."""
    if not 1 <= len(raw) <= _MAX_CURSOR_LENGTH or not _CURSOR_CHARS.fullmatch(raw):
        raise _BadCursor
    try:
        # 바이트를 그대로 json.loads에 주면 UTF-16/32도 받아들이므로 UTF-8로 먼저 엄격히 푼다.
        payload = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)).decode("utf-8"))
    except (ValueError, RecursionError):
        raise _BadCursor from None
    if not isinstance(payload, dict) or payload.get("l") != keyset.name or payload.get("d") not in (NEXT, PREVIOUS):
        raise _BadCursor
    keys = payload.get("k")
    if not isinstance(keys, list) or len(keys) != len(keyset.fields):
        raise _BadCursor
    values = tuple(_decode_value(kind, item) for (_, kind), item in zip(keyset.fields, keys))
    inclusive = payload.get("i") == 1 and type(payload.get("i")) is int
    # 정규 모양으로 다시 만들어 같은지 본다: 다른 키, 다른 표기(Z 접미 등), 대체 base64 표기를 모두 거절한다.
    if encode_cursor(keyset, payload["d"], values, inclusive) != raw:
        raise _BadCursor
    return payload["d"], values, inclusive


def _after(keyset, values, direction, inclusive):
    """direction이 NEXT면 정렬상 values 뒤, PREVIOUS면 앞의 행만 고르는 조건(inclusive면 values 자신 포함).

    (a, b) > (x, y)를 a > x OR (a = x AND b > y)로 풀어 쓰고, 맨 앞 키의 경계 a >= x를 AND로 한 번 더 건다.
    같은 뜻이지만 앞 키의 범위가 인덱스 시작 위치가 되어, OR만으로는 못 쓰는 인덱스 범위 탐색을 하게 한다
    (쪽이 깊어도 건너뛰는 행을 읽지 않는다).
    """
    forward = direction == NEXT
    suffix = "lt" if keyset.descending == forward else "gt"
    condition = Q()
    for index, ((lookup, _), value) in enumerate(zip(keyset.fields, values)):
        last = index == len(values) - 1
        step = Q(**{f"{lookup}__{suffix}e" if last and inclusive else f"{lookup}__{suffix}": value})
        for (earlier, _), earlier_value in zip(keyset.fields[:index], values[:index]):
            step &= Q(**{earlier: earlier_value})
        condition |= step
    if len(values) > 1:
        condition &= Q(**{f"{keyset.fields[0][0]}__{suffix}e": values[0]})
    return condition


@contextmanager
def _consistent_read():
    """건수, 쪽의 키, 반대쪽 확인, 쪽의 행을 한 스냅숏에서 읽는다(REPEATABLE READ, 읽기 전용 트랜잭션).

    읽는 사이에 다른 요청이 쓰면 READ COMMITTED에서는 키와 행이 어긋나 쪽이 짧거나 필터에서 빠진 행이 섞인다.
    이미 트랜잭션 안이면(테스트, ATOMIC_REQUESTS) 격리 수준을 바꿀 수 없으므로 그대로 둔다.
    """
    if connection.in_atomic_block:
        yield
        return
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        yield


class KeysetPagination(BasePagination):
    """키셋(cursor) 페이지네이션. 요청은 선택 cursor와 page_size, 응답은 count, next_cursor, previous_cursor, results다.

    뷰는 keyset(Keyset)을 선언하고 get_queryset으로 조직과 필터만 적용한 queryset을 준다. 정렬은 여기서 keyset으로 정한다.
    쪽의 행 키만 먼저 읽고(OFFSET 없이 keyset 조건과 LIMIT) 그 키로 행을 한 번 더 읽으므로, 뷰의 prepare_page(select_related나
    요약 annotate)는 돌려주는 행에만 걸리고 쪽 깊이와 무관하게 비용이 같다. count는 prepare_page 없는 queryset에서 센다.
    뷰가 include_as_of = True를 선언하면 응답에 as_of(이 쪽을 읽은 서버 시각, UTC ISO 8601 Z)를 더한다. 쪽의 숫자가 그 시각의
    값이라는 표시이고, 읽기 스냅숏 바로 앞에서 잰다.
    page는 받지 않고 400이다. 해석할 수 없는 cursor도 400이다. 현재 조직의 행만 읽으므로 변조해도 다른 조직에 닿지 않는다.
    """

    page_size = 50
    max_page_size = 100
    page_size_query_param = "page_size"
    cursor_query_param = "cursor"

    def _read_page_size(self, raw):
        if not _DIGITS.fullmatch(raw):
            raise ValueError("1 이상의 정수를 입력하세요.")
        if len(raw.lstrip("0")) > _MAX_DIGITS:
            raise ValueError(f"{self.max_page_size} 이하의 정수를 입력하세요.")
        value = int(raw)
        if value < 1:
            raise ValueError("1 이상의 정수를 입력하세요.")
        if value > self.max_page_size:
            raise ValueError(f"{self.max_page_size} 이하의 정수를 입력하세요.")
        return value

    def _read_params(self, request, keyset):
        params = request.query_params
        errors = []
        size = self.page_size
        raw_size = params.get(self.page_size_query_param)
        if raw_size is not None:
            try:
                size = self._read_page_size(raw_size)
            except ValueError as error:
                errors.append({"field": f"/{self.page_size_query_param}", "message": str(error)})
        if "page" in params:
            errors.append({"field": "/page", "message": "page는 받지 않습니다. 응답의 next_cursor나 previous_cursor를 cursor로 보내세요."})
        cursor = None
        raw_cursor = params.get(self.cursor_query_param)
        if raw_cursor is not None:
            try:
                cursor = decode_cursor(keyset, raw_cursor)
            except _BadCursor:
                errors.append({"field": f"/{self.cursor_query_param}", "message": "해석할 수 없는 cursor입니다. 응답이 준 값을 그대로 보내세요."})
        if errors:
            raise InvalidInput(errors)
        return size, cursor

    def paginate_queryset(self, queryset, request, view=None):
        keyset = view.keyset
        size, cursor = self._read_params(request, keyset)
        lookups = [lookup for lookup, _ in keyset.fields]
        prefix = "-" if keyset.descending else ""
        natural = [prefix + lookup for lookup in lookups]
        reverse = [("" if keyset.descending else "-") + lookup for lookup in lookups]

        self.as_of = datetime.now(timezone.utc) if getattr(view, "include_as_of", False) else None
        with _consistent_read():
            self.count = queryset.count()
            direction, boundary, inclusive = cursor if cursor else (NEXT, None, False)

            keys = queryset.order_by(*(natural if direction == NEXT else reverse))
            if boundary is not None:
                keys = keys.filter(_after(keyset, boundary, direction, inclusive))
            # 한 행 더 읽어 같은 방향에 더 있는지 안다.
            page_keys = list(keys.values_list(*lookups)[: size + 1])
            more = len(page_keys) > size
            page_keys = page_keys[:size]
            if direction == PREVIOUS:
                page_keys.reverse()

            # 반대쪽 cursor. 쪽이 비었으면 cursor 키 자리가 경계이고 포함 여부를 뒤집는다.
            opposite = PREVIOUS if direction == NEXT else NEXT
            if page_keys:
                edge = page_keys[0] if direction == NEXT else page_keys[-1]
                edge_inclusive = False
            else:
                edge, edge_inclusive = boundary, not inclusive
            # 첫 쪽(cursor 없음)은 앞이 없다. cursor가 있으면 반대쪽에 행이 남았는지 한 번 확인한다.
            has_opposite = cursor is not None and queryset.filter(_after(keyset, edge, opposite, edge_inclusive)).exists()
            same = encode_cursor(keyset, direction, page_keys[-1 if direction == NEXT else 0]) if page_keys and more else None
            other = encode_cursor(keyset, opposite, edge, edge_inclusive) if has_opposite else None
            self.next_cursor, self.previous_cursor = (same, other) if direction == NEXT else (other, same)

            if not page_keys:
                return []
            prepare = getattr(view, "prepare_page", None)
            # 키 조회가 정한 행만 읽는다. 뷰의 필터를 다시 걸지 않으므로 스냅숏 밖(트랜잭션 안인 환경)에서도
            # 읽는 사이에 필터에서 빠진 행 때문에 쪽이 짧아지지 않는다.
            rows = queryset.model._default_manager.filter(**{f"{lookups[-1]}__in": [key[-1] for key in page_keys]})
            rows = rows.order_by(*natural)
            return list(prepare(rows) if prepare else rows)

    def get_paginated_response(self, data):
        body = {
            "count": self.count,
            "next_cursor": self.next_cursor,
            "previous_cursor": self.previous_cursor,
        }
        if self.as_of is not None:
            body["as_of"] = UtcDateTimeField().to_representation(self.as_of)
        body["results"] = data
        return Response(body)
