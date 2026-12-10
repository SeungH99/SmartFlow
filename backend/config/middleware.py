from uuid import uuid4

from django.core.exceptions import DisallowedHost

from config.problems import bad_request, problem_response


def api_response_headers(get_response):
    def middleware(request):
        request.request_id = str(uuid4())
        try:
            request.get_host()
        except DisallowedHost:
            response = bad_request(request)
        else:
            response = get_response(request)

        response.headers["X-Request-ID"] = request.request_id
        response.headers["Cache-Control"] = "no-store"
        return response

    return middleware


# 임시 비밀번호 사용자가 비밀번호를 바꾸기 전에도 부를 수 있는 API(1.0 계획 D7). 이 밖의 /api/ 경로는 모두 막는다.
# 상태 확인(health)은 사용자와 무관한 경로이고, CSRF 발급과 로그인은 로그인 화면이 쓴다.
PASSWORD_CHANGE_ALLOWED_PATHS = frozenset(
    {
        "/api/v1/auth/csrf/",
        "/api/v1/auth/login/",
        "/api/v1/auth/session/",
        "/api/v1/auth/logout/",
        "/api/v1/auth/password/",
        "/api/v1/health/live/",
        "/api/v1/health/ready/",
    }
)


def password_change_required(get_response):
    """User.must_change_password가 참이면 허용 목록 밖의 API를 403 PASSWORD_CHANGE_REQUIRED로 막는다.

    뷰마다 확인하지 않고 URL 앞에서 한 번 막으므로 앞으로 더하는 API(대시보드 등)도 같은 규칙을 받는다.
    인증하지 않은 요청은 그대로 지나가 각 뷰가 403 AUTH_REQUIRED로 답한다.
    """

    def middleware(request):
        if request.path.startswith("/api/") and request.path not in PASSWORD_CHANGE_ALLOWED_PATHS:
            user = request.user
            if user.is_authenticated and user.must_change_password:
                return problem_response(request, "PASSWORD_CHANGE_REQUIRED")
        return get_response(request)

    return middleware
