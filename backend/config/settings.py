import os

from django.core.exceptions import ImproperlyConfigured


def env_list(name, default=""):
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
DEBUG = os.getenv("DJANGO_DEBUG", "0") == "1"
ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1")
CSRF_TRUSTED_ORIGINS = env_list("DJANGO_CSRF_TRUSTED_ORIGINS")
if any("*" in host or host.startswith(".") for host in ALLOWED_HOSTS):
    raise ImproperlyConfigured("DJANGO_ALLOWED_HOSTS must list exact hosts.")
if any("*" in origin for origin in CSRF_TRUSTED_ORIGINS):
    raise ImproperlyConfigured("DJANGO_CSRF_TRUSTED_ORIGINS must list exact origins.")

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "rest_framework",
    "organizations",
    "catalog",
    "customers",
    "members",
    "inventory",
    "sales",
    "purchasing",
    "dashboard",
    "idempotency",
]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "config.middleware.api_response_headers",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "config.middleware.password_change_required",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]
AUTH_USER_MODEL = "organizations.User"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
TIME_ZONE = "UTC"
USE_TZ = True

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ["POSTGRES_DB"],
        "USER": os.environ["POSTGRES_USER"],
        "PASSWORD": os.environ["POSTGRES_PASSWORD"],
        "HOST": os.environ["POSTGRES_HOST"],
        "PORT": os.environ["POSTGRES_PORT"],
        "OPTIONS": {"connect_timeout": 3},
    }
}

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = "Lax"
SESSION_COOKIE_SECURE = os.getenv("DJANGO_SECURE_COOKIES", "0") == "1"
CSRF_COOKIE_HTTPONLY = True
CSRF_COOKIE_SAMESITE = "Lax"
CSRF_COOKIE_SECURE = SESSION_COOKIE_SECURE
CSRF_FAILURE_VIEW = "config.problems.csrf_failure"

# HSTS는 운영에서만 켠다(EC2 .env의 DJANGO_HSTS_SECONDS). 처음에는 짧게 두고 HTTPS가 안정되면 늘린다.
SECURE_HSTS_SECONDS = int(os.getenv("DJANGO_HSTS_SECONDS") or "0")
SECURE_HSTS_INCLUDE_SUBDOMAINS = SECURE_HSTS_SECONDS > 0
# HTTP→HTTPS 리다이렉트는 Nginx가 한다(deploy/nginx/prod.conf.template). Django까지 오는 요청은
# 이미 HTTPS이므로 Django가 다시 리다이렉트하지 않는다. 그래서 W008 경고를 끈다.
# W021(HSTS preload)도 끈다. preload 목록에 오르면 되돌리기 어렵고 도메인의 모든 하위 도메인에
# HTTPS가 강제된다. 개인 도메인을 쓰는 데모라 preload를 약속하지 않는다.
SECURE_SSL_REDIRECT = False
SILENCED_SYSTEM_CHECKS = ["security.W008", "security.W021"]

# Django의 기본 설정은 DEBUG=False일 때 오류를 관리자 메일로만 보낸다. 이 프로젝트는 메일을
# 보내지 않으므로 오류를 stderr로 보내 컨테이너 로그에 스택 추적을 남긴다. DEBUG=True일 때는
# 기본 설정처럼 INFO 이상(4xx 경고 포함)을 보낸다.
# 부모 django 로거를 다시 정의하면 dictConfig가 자식 django.server 로거의 핸들러를 지운다.
# 개발 서버의 요청 로그가 사라지지 않도록 django.server 항목을 Django 기본값 그대로 다시 적는다.
# 잘못된 Host 헤더(django.security.DisallowedHost)도 ERROR라서 운영 로그에 남는다. 의도한 동작이다.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "plain": {"format": "{levelname} {name} {message}", "style": "{"},
        "django.server": {
            "()": "django.utils.log.ServerFormatter",
            "format": "[{server_time}] {message}",
            "style": "{",
        },
    },
    "handlers": {
        "stderr": {
            "class": "logging.StreamHandler",
            "formatter": "plain",
            "level": "INFO" if DEBUG else "ERROR",
        },
        "django.server": {
            "class": "logging.StreamHandler",
            "formatter": "django.server",
            "level": "INFO",
        },
    },
    "loggers": {
        "django": {"handlers": ["stderr"], "level": "INFO"},
        "django.server": {"handlers": ["django.server"], "level": "INFO", "propagate": False},
        # 저장소 오류(잠금 시간 초과, 거래 계약 위반)의 요청 ID 로그.
        "smartflow": {"handlers": ["stderr"], "level": "INFO"},
    },
}

# R4: 업무 쓰기 트랜잭션의 잠금 대기 제한(PostgreSQL lock_timeout 값). 넘으면 전체를 롤백하고 503 STORAGE_BUSY다.
WRITE_LOCK_TIMEOUT = "3s"

# 엑셀·CSV 가져오기 한도(2.0 기능 4, 4-F). 파일 크기의 서버 쪽 짝은 nginx client_max_body_size 3m이다(E2-16).
IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024
IMPORT_MAX_ROWS = 1000
IMPORT_MAX_ERRORS_SHOWN = 50

# 엑셀·CSV 내보내기 행 상한(2.0 기능 4, E2-22). 넘으면 400이고 필터를 좁히게 한다.
EXPORT_MAX_ROWS = 10_000

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["organizations.authentication.SessionAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "EXCEPTION_HANDLER": "config.api_exceptions.handle_exception",
}

# 비밀번호 변경(첫 비밀번호 변경, 1.0 기능 5)이 쓰는 Django 검증기. 로그인과 시드는 검증하지 않는다.
# 문구는 organizations.passwords가 한국어로 바꾼다.
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 10}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]
