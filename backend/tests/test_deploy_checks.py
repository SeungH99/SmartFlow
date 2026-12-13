import os
import secrets
import subprocess
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]

# The values the EC2 .env sets (deploy/README.md). The secret key is random per run, as on EC2.
PRODUCTION = {
    "DJANGO_DEBUG": "0",
    "DJANGO_SECURE_COOKIES": "1",
    "DJANGO_HSTS_SECONDS": "300",
    "DJANGO_ALLOWED_HOSTS": "erp.demo.example",
    "DJANGO_CSRF_TRUSTED_ORIGINS": "https://erp.demo.example",
}


def run_python(code, **overrides):
    return subprocess.run(
        [sys.executable, "-c", code],
        cwd=BACKEND_DIR,
        env={**os.environ, "DJANGO_SETTINGS_MODULE": "config.settings", **overrides},
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_deploy_checks_pass_with_production_values():
    result = subprocess.run(
        [sys.executable, "manage.py", "check", "--deploy", "--fail-level", "WARNING"],
        cwd=BACKEND_DIR,
        env={**os.environ, **PRODUCTION, "DJANGO_SECRET_KEY": secrets.token_urlsafe(50)},
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "no issues" in result.stdout


def test_hsts_is_off_unless_configured():
    code = "from django.conf import settings; print(settings.SECURE_HSTS_SECONDS, settings.SECURE_HSTS_INCLUDE_SUBDOMAINS)"
    default = run_python(code, DJANGO_HSTS_SECONDS="")
    assert default.returncode == 0, default.stderr
    assert default.stdout.split() == ["0", "False"]

    configured = run_python(code, DJANGO_HSTS_SECONDS="300")
    assert configured.returncode == 0, configured.stderr
    assert configured.stdout.split() == ["300", "True"]


def test_https_redirect_is_left_to_nginx():
    # Nginx answers every plain HTTP request with a 301 before it reaches Django
    # (deploy/nginx/prod.conf.template), so Django must not redirect again.
    code = "from django.conf import settings; print(settings.SECURE_SSL_REDIRECT, settings.SILENCED_SYSTEM_CHECKS)"
    result = run_python(code)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "False ['security.W008', 'security.W021']"


def test_dockerfile_prod_stage_copies_every_project_app():
    # 운영 이미지에 Django 앱이 빠지면 배포에서만 깨진다. 외부 앱이 아니라 backend/ 바로 아래 디렉터리인 앱이 대상이다.
    code = "from django.conf import settings; print(*settings.INSTALLED_APPS)"
    result = run_python(code)
    assert result.returncode == 0, result.stderr
    project_apps = [app for app in result.stdout.split() if (BACKEND_DIR / app / "__init__.py").is_file()]
    assert {"organizations", "catalog", "customers", "members", "inventory", "sales", "purchasing", "idempotency"} <= set(project_apps)

    dockerfile = (BACKEND_DIR / "Dockerfile").read_text(encoding="utf-8")
    prod = dockerfile.split("AS prod", 1)[1]
    copied = set()
    for line in prod.splitlines():
        parts = line.split()
        # "COPY sales ./sales" 꼴만 센다.
        if len(parts) == 3 and parts[0] == "COPY" and parts[2] == f"./{parts[1]}":
            copied.add(parts[1])
    missing = [app for app in project_apps if app not in copied]
    assert not missing, f"Dockerfile prod 단계에 COPY <앱> ./<앱> 줄이 없는 앱: {missing}"
