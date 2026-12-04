import os
import subprocess
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]

# A child process sets up Django with the given DEBUG value and logs the way Django itself
# does: an unhandled exception goes to django.request as ERROR with exc_info, and a 4xx
# response goes there as WARNING.
LOG_LIKE_DJANGO = """
import logging
import django

django.setup()
logger = logging.getLogger("django.request")
try:
    raise RuntimeError("probe failure inside a view")
except RuntimeError:
    logger.error("Internal Server Error: /probe/", exc_info=True)
logger.warning("Not Found: /probe-missing/")
# runserver writes one line per request through django.server, at INFO.
logging.getLogger("django.server").info('"GET /probe-request/ HTTP/1.1" 200 2')
"""


def run_with_debug(debug):
    return subprocess.run(
        [sys.executable, "-c", LOG_LIKE_DJANGO],
        cwd=BACKEND_DIR,
        env={**os.environ, "DJANGO_SETTINGS_MODULE": "config.settings", "DJANGO_DEBUG": debug},
        capture_output=True,
        text=True,
        timeout=30,
    )


def test_server_errors_reach_stderr_with_traceback_when_debug_is_off():
    result = run_with_debug("0")
    assert result.returncode == 0, result.stderr
    assert "Internal Server Error: /probe/" in result.stderr
    assert "RuntimeError: probe failure inside a view" in result.stderr


def test_client_errors_stay_out_of_stderr_when_debug_is_off():
    result = run_with_debug("0")
    assert result.returncode == 0, result.stderr
    assert "Not Found: /probe-missing/" not in result.stderr


def test_debug_mode_still_prints_client_errors():
    result = run_with_debug("1")
    assert result.returncode == 0, result.stderr
    assert "Not Found: /probe-missing/" in result.stderr
    assert "Internal Server Error: /probe/" in result.stderr


def test_development_server_still_logs_every_request_when_debug_is_off():
    result = run_with_debug("0")
    assert result.returncode == 0, result.stderr
    assert '"GET /probe-request/ HTTP/1.1" 200 2' in result.stderr
    assert "INFO django.server" not in result.stderr
