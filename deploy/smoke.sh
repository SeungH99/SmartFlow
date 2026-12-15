#!/usr/bin/env bash
# 배포된 스택이 HTTPS로 제대로 응답하는지 바깥에서 확인한다.
#   deploy/smoke.sh <호스트>
# 로컬과 CI에서는 다른 포트와 자체 서명 인증서를 쓸 수 있다.
#   SMOKE_HTTP_CONNECT=127.0.0.1:8080 SMOKE_HTTPS_CONNECT=127.0.0.1:8443 \
#   SMOKE_CACERT=deploy/.state/letsencrypt/live/<호스트>/fullchain.pem deploy/smoke.sh <호스트>
set -euo pipefail

host=${1:?사용법: deploy/smoke.sh <호스트>}
http=()
https=()
if [ -n "${SMOKE_HTTP_CONNECT:-}" ]; then http+=(--connect-to "$host:80:$SMOKE_HTTP_CONNECT"); fi
if [ -n "${SMOKE_HTTPS_CONNECT:-}" ]; then https+=(--connect-to "$host:443:$SMOKE_HTTPS_CONNECT"); fi
if [ -n "${SMOKE_CACERT:-}" ]; then https+=(--cacert "$SMOKE_CACERT"); fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

request() { curl --silent --show-error --max-time 10 "$@"; }
fail() { echo "smoke 실패: $*" >&2; exit 1; }
pass() { echo "통과: $*"; }

# 1. 평문 요청은 같은 경로의 HTTPS로 301 리다이렉트된다.
redirect=$(request "${http[@]}" --output /dev/null --write-out '%{http_code} %{redirect_url}' "http://$host/login")
[ "$redirect" = "301 https://$host/login" ] || fail "HTTP 리다이렉트가 '301 https://$host/login'이 아니다: $redirect"
pass "HTTP → HTTPS 301"

# 2. 모르는 Host로 온 평문 요청은 응답하지 않는다. localhost는 nginx 이미지의 기본 설정이
#    남아 있으면 환영 페이지로 응답하는 이름이다.
for unknown in unknown.invalid localhost; do
  if request "${http[@]}" --output /dev/null --header "Host: $unknown" "http://$host/" 2>/dev/null; then
    fail "모르는 Host($unknown) 요청에 응답했다"
  fi
done
pass "모르는 Host 거부"

# 3. 백엔드가 DB까지 준비됐다.
ready=$(request "${https[@]}" --output /dev/null --write-out '%{http_code}' "https://$host/api/v1/health/ready/")
[ "$ready" = "200" ] || fail "ready가 200이 아니다: $ready"
pass "ready 200"

# 4. 화면이 응답하고 HSTS 헤더와 보안 헤더가 붙는다.
#    CSP는 화면 서버(Next.js의 proxy.ts)가 요청마다 nonce와 함께 붙이고, 나머지 셋은 게이트웨이가 붙인다.
request "${https[@]}" --dump-header "$work/login.headers" --output /dev/null "https://$host/login"
grep -qi '^HTTP/[0-9.]* 200' "$work/login.headers" || fail "/login이 200이 아니다"
grep -qi '^strict-transport-security:' "$work/login.headers" || fail "/login 응답에 HSTS 헤더가 없다"
grep -qi "^content-security-policy:.*script-src[^;]*'nonce-" "$work/login.headers" || fail "/login 응답에 nonce가 든 CSP 헤더가 없다"
for name in x-content-type-options referrer-policy x-frame-options; do
  grep -qi "^$name:" "$work/login.headers" || fail "/login 응답에 $name 헤더가 없다"
done
pass "/login 200, HSTS 헤더, CSP와 보안 헤더"

# 5. 화면 서버가 내부 주소로 백엔드에서 세션을 읽는다. 세션이 없으면 로그인으로 보낸다.
#    백엔드가 화면 서버의 요청을 거부하면 리다이렉트가 아니라 오류 화면(200)이 온다.
session=$(request "${https[@]}" --output /dev/null --write-out '%{http_code} %{redirect_url}' "https://$host/organizations")
[ "$session" = "307 https://$host/login" ] || fail "/organizations가 로그인으로 리다이렉트되지 않는다: $session"
pass "화면 서버의 세션 조회"

# 6. 쿠키에 Secure, HttpOnly, SameSite=Lax가 붙는다. 세션 쿠키도 같은 설정을 쓴다.
request "${https[@]}" --dump-header "$work/csrf.headers" --output "$work/csrf.json" "https://$host/api/v1/auth/csrf/"
cookie_line=$(grep -i '^set-cookie: csrftoken=' "$work/csrf.headers" || true)
[ -n "$cookie_line" ] || fail "CSRF 쿠키가 없다"
for flag in Secure HttpOnly SameSite=Lax; do
  echo "$cookie_line" | grep -qi "; *$flag" || fail "CSRF 쿠키에 $flag가 없다"
done
pass "쿠키 Secure; HttpOnly; SameSite=Lax"

# 7. HTTPS에서 CSRF 검증이 통과한다. 없는 계정으로 로그인하면 CSRF 거부(CSRF_FAILED)가 아니라
#    인증 실패(AUTH_REQUIRED)가 와야 한다. 브라우저처럼 Origin을 보낸다.
token=$(sed -n 's/.*"csrf_token": *"\([^"]*\)".*/\1/p' "$work/csrf.json")
cookie=$(echo "$cookie_line" | sed 's/^[^=]*=\([^;]*\);.*/\1/')
[ -n "$token" ] && [ -n "$cookie" ] || fail "CSRF 토큰을 읽지 못했다"
login=$(request "${https[@]}" --output "$work/login.json" --write-out '%{http_code}' \
  --header "Origin: https://$host" --header "Content-Type: application/json" \
  --header "X-CSRFToken: $token" --cookie "csrftoken=$cookie" \
  --data '{"username":"smoke-no-such-user","password":"smoke-wrong-password"}' \
  "https://$host/api/v1/auth/login/")
[ "$login" = "403" ] && grep -q '"code": *"AUTH_REQUIRED"' "$work/login.json" ||
  fail "없는 계정 로그인이 403 AUTH_REQUIRED가 아니다: $login $(cat "$work/login.json")"
pass "HTTPS CSRF 검증 후 로그인 거부(AUTH_REQUIRED)"

echo "smoke 통과: $host"
