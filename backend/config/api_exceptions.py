import logging

from django.db import OperationalError
from rest_framework import exceptions

from config.problems import problem_response

logger = logging.getLogger("smartflow.storage")


class CsrfFailed(exceptions.PermissionDenied):
    pass


class MembershipInactive(exceptions.PermissionDenied):
    """이 조직의 소속이 비활성이다(1.0 기능 5, D4). 다른 조직의 접근은 그대로다."""


class CannotChangeSelf(exceptions.PermissionDenied):
    """자기 자신의 역할, 상태, 비밀번호는 바꾸지 못한다(1.0 기능 5, 403 CANNOT_CHANGE_SELF)."""


class MemberSharedAccount(exceptions.PermissionDenied):
    """비밀번호를 바꾸려는 사용자가 다른 조직에도 속해 있다(403 MEMBER_SHARED_ACCOUNT). 계정은 조직 하나의 것이 아니다."""


class DemoAccountProtected(exceptions.PermissionDenied):
    """모두가 쓰는 공개 데모 계정(seed_demo의 DEMO_ACCOUNTS)이라 바꿀 수 없다(403 DEMO_ACCOUNT_PROTECTED)."""


class InvalidInput(exceptions.APIException):
    """쿼리나 본문 검증 실패. errors는 [{field, message}] 목록이다.

    화면이 문구가 아니라 값으로 알아봐야 하는 오류는 error에 code를, 본문에 extra(예: reserved_quantity)를 더한다.
    """

    status_code = 400
    default_code = "invalid_input"

    def __init__(self, errors, extra=None):
        super().__init__()
        self.errors = errors
        self.extra = extra


class StorageIntegrityError(Exception):
    """유효한 요청인데 저장된 데이터가 거래 계약과 맞지 않을 때(예: 잔고 행 누락).

    메시지는 운영 로그 전용이다. 응답에는 일반 문구와 요청 ID만 나간다.
    """


def handle_exception(exc, context):
    from rest_framework.views import exception_handler

    request = context["request"]
    if isinstance(exc, InvalidInput):
        return problem_response(request, "INVALID_INPUT", errors=exc.errors, extra=exc.extra)
    if isinstance(exc, CsrfFailed):
        return problem_response(request, "CSRF_FAILED")
    if isinstance(exc, MemberSharedAccount):
        return problem_response(request, "MEMBER_SHARED_ACCOUNT")
    if isinstance(exc, DemoAccountProtected):
        return problem_response(request, "DEMO_ACCOUNT_PROTECTED")
    if isinstance(exc, CannotChangeSelf):
        return problem_response(request, "CANNOT_CHANGE_SELF")
    if isinstance(exc, MembershipInactive):
        return problem_response(request, "MEMBERSHIP_INACTIVE")
    if isinstance(exc, (exceptions.NotAuthenticated, exceptions.AuthenticationFailed)):
        return problem_response(request, "AUTH_REQUIRED")
    if isinstance(exc, StorageIntegrityError):
        logger.error("거래 계약 위반 request_id=%s detail=%s", request.request_id, exc)
        return problem_response(request, "STORAGE_INTEGRITY_ERROR")
    if isinstance(exc, OperationalError):
        # 잠금 시간 초과(55P03)를 포함한다. 원본 예외 문구는 남기지 않고 SQLSTATE만 남긴다.
        logger.error(
            "저장소 오류로 요청을 되돌렸습니다 request_id=%s sqlstate=%s",
            request.request_id,
            getattr(exc.__cause__, "sqlstate", None),
        )
        return problem_response(request, "STORAGE_BUSY")

    if getattr(context.get("view"), "multipart_only", False):
        # 가져오기 뷰(계획 E2-15)만 JSON이 아니라 multipart 파일을 받으므로 두 오류의 문구가 다르다.
        if isinstance(exc, exceptions.UnsupportedMediaType):
            return problem_response(request, "UNSUPPORTED_MEDIA_TYPE", detail="이 경로는 multipart/form-data 파일을 받습니다.")
        if isinstance(exc, exceptions.ParseError):
            return problem_response(
                request,
                "INVALID_INPUT",
                errors=[{"field": "/file", "message": "업로드 본문을 읽을 수 없습니다. 파일을 다시 선택해 올려 주세요."}],
            )

    response = exception_handler(exc, context)
    if response is None:
        return None

    if isinstance(exc, exceptions.ValidationError):
        errors = [
            {
                "field": "" if name == "non_field_errors" else f"/{name}",
                "message": "올바른 문자열을 입력하세요.",
            }
            for name in response.data
        ]
        return problem_response(request, "INVALID_INPUT", errors=errors)

    if isinstance(exc, exceptions.ParseError):
        return problem_response(
            request, "INVALID_INPUT", errors=[{"field": "", "message": "올바른 JSON을 입력하세요."}]
        )

    code = {
        403: "ROLE_REQUIRED",
        404: "NOT_FOUND",
        405: "METHOD_NOT_ALLOWED",
        406: "NOT_ACCEPTABLE",
        415: "UNSUPPORTED_MEDIA_TYPE",
    }.get(response.status_code, "INTERNAL_ERROR")
    headers = {name: value for name, value in response.headers.items() if name.lower() != "content-type"}
    return problem_response(request, code, headers=headers)
