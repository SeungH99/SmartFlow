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
