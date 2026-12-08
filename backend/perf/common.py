"""세 스크립트가 함께 쓰는 보조 함수: Django 초기화, 퍼센타일, 세션 로그인을 하는 작은 HTTP 클라이언트."""

import http.client
import json
import math
import os
import sys
import urllib.parse
from http.cookies import SimpleCookie

# 성능 측정용 가상 조직과 계정. 데모 시드(seed_demo)의 조직·계정과 겹치지 않는다.
PERF_ORG_ID = "a9000000-0000-4000-8000-0000000000a9"
PERF_ORG_NAME = "성능측정유통"
PERF_USERNAME = "perf-admin"
# 조직 안의 SKU 접두. 측정용 상품은 PRF-, 경합 시험용 임시 상품은 PRF-HOT-로 시작한다.
SKU_PREFIX = "PRF-"
HOT_PREFIX = "PRF-HOT-"


def setup_django():
    """`python -m perf.x`로 실행한 스크립트에서 ORM을 쓸 수 있게 한다."""
    sys.path.insert(0, os.getcwd())
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    import django

    django.setup()


def perf_password():
    password = os.getenv("PERF_PASSWORD") or os.getenv("DEMO_PASSWORD", "")
    if not password.strip():
        raise SystemExit("PERF_PASSWORD 또는 DEMO_PASSWORD가 필요합니다.")
    return password


def percentile(values, q):
    """선형 보간 없는 최근접 순위(nearest-rank) 퍼센타일. 100개 표본의 p95는 95번째로 작은 값이다."""
    ordered = sorted(values)
    rank = max(1, math.ceil(q / 100 * len(ordered)))
    return ordered[rank - 1]


def summarize(values_ms):
    return {
        "n": len(values_ms),
        "p50": percentile(values_ms, 50),
        "p95": percentile(values_ms, 95),
        "max": max(values_ms),
        "mean": sum(values_ms) / len(values_ms),
    }


def fmt(stats):
    return f"n={stats['n']} p50={stats['p50']:.1f}ms p95={stats['p95']:.1f}ms max={stats['max']:.1f}ms mean={stats['mean']:.1f}ms"


class ApiSession:
    """쿠키(sessionid, csrftoken)를 직접 들고 있는 HTTP 클라이언트. 요청마다 새 연결을 만들지 않고 연결 하나를 재사용한다.

    base는 http://host:port, host_header는 ALLOWED_HOSTS에 있는 Host 값이다(게이트웨이로 붙을 때 localhost).
    `clone()`은 같은 쿠키로 별도 TCP 연결을 만든다. 서버(개발 서버)는 연결마다 스레드를 쓰므로 DB 연결도 따로다.
    """

    def __init__(self, base, host_header=None):
        parsed = urllib.parse.urlparse(base)
        self.host = parsed.hostname
        self.port = parsed.port or 80
        self.host_header = host_header or parsed.netloc
        self.cookies = {}
        self.conn = http.client.HTTPConnection(self.host, self.port, timeout=60)

    def clone(self):
        other = ApiSession(f"http://{self.host}:{self.port}", self.host_header)
        other.cookies = dict(self.cookies)  # 복사본이라 한 연결의 Set-Cookie가 다른 연결에 번지지 않는다.
        return other

    def request(self, method, path, body=None, headers=None):
        send = {"Host": self.host_header, "Accept": "application/json"}
        if self.cookies:
            send["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        if method != "GET" and "csrftoken" in self.cookies:
            send["X-CSRFToken"] = self.cookies["csrftoken"]
        payload = None
        if body is not None:
            payload = json.dumps(body).encode()
            send["Content-Type"] = "application/json"
        send.update(headers or {})
        self.conn.request(method, path, body=payload, headers=send)
        response = self.conn.getresponse()
        data = response.read()
        for header in response.headers.get_all("Set-Cookie") or []:
            jar = SimpleCookie(header)
            for name, morsel in jar.items():
                self.cookies[name] = morsel.value
        return response.status, data

    def login(self, username, password):
        status, _ = self.request("GET", "/api/v1/auth/csrf/")
        assert status == 200, f"csrf {status}"
        status, data = self.request("POST", "/api/v1/auth/login/", {"username": username, "password": password})
        assert status == 200, f"login {status} {data[:200]!r}"
        # 로그인하면 CSRF 토큰이 바뀌므로 다시 받는다.
        status, _ = self.request("GET", "/api/v1/auth/csrf/")
        assert status == 200, f"csrf {status}"
