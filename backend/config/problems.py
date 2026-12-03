from django.http import JsonResponse


PROBLEMS = {
    "INVALID_INPUT": (
        400,
        "입력값을 확인하세요",
        "요청 형식이나 필수 입력값이 올바르지 않습니다.",
        "표시된 입력값을 수정해 다시 시도하세요.",
    ),
    "AUTH_REQUIRED": (
        403,
        "로그인이 필요합니다",
        "로그인 정보 또는 현재 세션을 확인할 수 없습니다.",
        "로그인 정보를 확인해 다시 로그인하세요.",
    ),
    "CSRF_FAILED": (
        403,
        "요청을 확인할 수 없습니다",
        "요청을 검증하는 CSRF 정보가 유효하지 않습니다.",
        "현재 세션의 CSRF 정보를 다시 받은 뒤 요청을 확인하세요.",
    ),
    "ROLE_REQUIRED": (
        403,
        "요청 권한이 없습니다",
        "현재 역할로 이 요청을 수행할 수 없습니다.",
        "접근할 수 있는 화면으로 돌아가세요.",
    ),
    "NOT_FOUND": (
        404,
        "대상을 찾을 수 없습니다",
        "요청한 대상을 찾을 수 없습니다.",
        "접근할 수 있는 화면에서 다시 시작하세요.",
    ),
    "METHOD_NOT_ALLOWED": (
        405,
        "지원하지 않는 요청 방식입니다",
        "이 경로에서는 해당 HTTP 메서드를 지원하지 않습니다.",
        "요청 경로와 메서드를 확인하세요.",
    ),
    "NOT_ACCEPTABLE": (
        406,
        "지원하지 않는 응답 형식입니다",
        "이 경로는 JSON 응답을 제공합니다.",
        "요청의 Accept 헤더를 확인하세요.",
    ),
    "UNSUPPORTED_MEDIA_TYPE": (
        415,
        "지원하지 않는 요청 형식입니다",
        "이 경로는 JSON 본문을 받습니다.",
        "요청 본문과 Content-Type 헤더를 확인하세요.",
    ),
    "STORAGE_BUSY": (
        503,
        "데이터베이스를 사용할 수 없습니다",
        "데이터베이스에 연결할 수 없거나 준비되지 않았습니다.",
        "잠시 후 다시 시도하세요.",
    ),
    "INTERNAL_ERROR": (
        500,
        "요청을 처리할 수 없습니다",
        "처리 중 문제가 발생했습니다.",
        "같은 문제가 계속되면 요청 ID와 함께 문의하세요.",
    ),
}


def problem_response(request, code, *, errors=None, headers=None):
    status, title, detail, recovery = PROBLEMS[code]
    body = {
        "type": "urn:smartflow:problem:" + code.lower().replace("_", "-"),
        "title": title,
        "status": status,
        "detail": detail,
        "code": code,
        "request_id": request.request_id,
        "recovery": recovery,
    }
    if errors:
        body["errors"] = errors
    return JsonResponse(body, status=status, content_type="application/problem+json", headers=headers)


def csrf_failure(request, reason=""):
    return problem_response(request, "CSRF_FAILED")


def bad_request(request, exception=None):
    return problem_response(request, "INVALID_INPUT")


def not_found(request, exception):
    return problem_response(request, "NOT_FOUND")


def server_error(request):
    return problem_response(request, "INTERNAL_ERROR")
