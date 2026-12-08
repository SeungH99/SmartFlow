from django.db import OperationalError
from rest_framework import exceptions

from config.problems import problem_response


class CsrfFailed(exceptions.PermissionDenied):
    pass


class InvalidInput(exceptions.APIException):
    """쿼리나 본문 검증 실패. errors는 [{field, message}] 목록이다."""

    status_code = 400
    default_code = "invalid_input"

    def __init__(self, errors):
        super().__init__()
        self.errors = errors


def handle_exception(exc, context):
    from rest_framework.views import exception_handler

    request = context["request"]
    if isinstance(exc, InvalidInput):
        return problem_response(request, "INVALID_INPUT", errors=exc.errors)
    if isinstance(exc, CsrfFailed):
        return problem_response(request, "CSRF_FAILED")
    if isinstance(exc, (exceptions.NotAuthenticated, exceptions.AuthenticationFailed)):
        return problem_response(request, "AUTH_REQUIRED")
    if isinstance(exc, OperationalError):
        return problem_response(request, "STORAGE_BUSY")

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
