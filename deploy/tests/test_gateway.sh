#!/usr/bin/env bash
# 게이트웨이의 KnowledgeHub(KH) 서버 블록을 실제 nginx 이미지로 확인한다.
#   bash deploy/tests/test_gateway.sh
# compose.yaml과 compose.prod.yaml의 gateway 서비스(이미지, 환경 변수, 마운트, 네트워크)를 그대로 쓰고,
# ERP와 KH의 backend, frontend만 같은 nginx 이미지의 대역으로 바꾼다(deploy/tests/gateway/).
# 이미 떠 있는 스택과 겹치지 않게 프로젝트 이름, 공용 네트워크 이름, 포트를 따로 쓴다. 끝나면 만든 것만 지운다.
#   GATEWAY_TEST_HTTP_PORT, GATEWAY_TEST_HTTPS_PORT: gateway를 여는 호스트 포트(기본 18180, 18543)
# 필요한 것: docker compose, curl, openssl, jq
set -uo pipefail
# Git Bash가 docker에 넘기는 /etc/nginx 같은 경로를 Windows 경로로 바꾸지 않게 한다. curl은 /dev/null을 바꿔야 하므로 docker에만 적용한다.
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }
# 셸에 남은 Compose 설정이 시험 스택을 바꾸지 않게 한다. .env는 --env-file로 대신한다.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES SMARTFLOW_EDGE_NETWORK SMARTFLOW_KH_HOST SMARTFLOW_HOST

repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo" || exit 1

prefix=sfgw$$
edge=$prefix-edge
http_port=${GATEWAY_TEST_HTTP_PORT:-18180}
https_port=${GATEWAY_TEST_HTTPS_PORT:-18543}
erp_host=smartflow.test
kh_host=kh.smartflow.test
state=deploy/.state/gwtest-$$
env_file=$state/env
work=$state/work
failures=0

cleanup() {
  kh down --volumes --remove-orphans > /dev/null 2>&1
  erp down --volumes --remove-orphans > /dev/null 2>&1
  docker network rm "$edge" > /dev/null 2>&1
  rm -rf "$state"
}
trap cleanup EXIT

erp() {
  docker compose -p "$prefix-erp" --env-file "$env_file" \
    -f compose.yaml -f compose.prod.yaml -f deploy/tests/gateway/erp-stub.override.yaml "$@"
}
kh() {
  SMARTFLOW_EDGE_NETWORK=$edge docker compose -p "$prefix-kh" -f deploy/tests/gateway/kh-stub.yaml "$@"
}
# 대역 없이 실제 파일만 겹친 설정(구성 검사용). 두 번째 인자 이후는 docker compose 인자다.
real() {
  local file=$1
  shift
  docker compose --env-file "$file" -f compose.yaml -f compose.prod.yaml "$@"
}

write_env() { # <KH 호스트> [공용 네트워크 이름]
  {
    echo "POSTGRES_PASSWORD=gateway-test"
    echo "DJANGO_SECRET_KEY=gateway-test"
    echo "SMARTFLOW_HOST=$erp_host"
    echo "SMARTFLOW_KH_HOST=$1"
    echo "SMARTFLOW_STATE_DIR=./$state"
    echo "SMARTFLOW_HTTP_PORT=$http_port"
    echo "SMARTFLOW_HTTPS_PORT=$https_port"
    echo "DJANGO_HSTS_SECONDS=300"
    if [ -n "${2:-}" ]; then echo "SMARTFLOW_EDGE_NETWORK=$2"; fi
  } > "$env_file"
}

check() {
  local name=$1 actual=$2 expected=$3
  if [ "$actual" = "$expected" ]; then
    echo "통과: $name"
  else
    echo "실패: $name" >&2
    printf '  기대: %s\n  실제: %s\n' "$expected" "$actual" >&2
    failures=$((failures + 1))
  fi
}
check_has() { # 이름, 전체 글, 들어 있어야 할 글(고정 문자열)
  if printf '%s' "$2" | grep -qF -- "$3"; then
    echo "통과: $1"
  else
    echo "실패: $1" >&2
    printf '  찾는 글: %s\n  실제: %s\n' "$3" "$2" >&2
    failures=$((failures + 1))
  fi
}
check_nonzero() {
  if [ "$2" != 0 ]; then
    echo "통과: $1 (종료 코드 $2)"
  else
    echo "실패: $1 (종료 코드가 0이다)" >&2
    failures=$((failures + 1))
  fi
}
die() { echo "시험을 준비하지 못했다: $*" >&2; exit 1; }

# 호스트 포트로 들어가는 요청. --connect-to로 Host 헤더는 포트 없이 둔다.
tls() { # <호스트> <경로> [curl 인자...]
  local host=$1 path=$2
  shift 2
  curl --silent --show-error --max-time 60 --connect-to "$host:443:127.0.0.1:$https_port" \
    --cacert "$state/letsencrypt/live/$host/fullchain.pem" "$@" "https://$host$path"
}
tls_insecure() {
  local host=$1 path=$2
  shift 2
  curl --silent --max-time 10 --insecure --connect-to "$host:443:127.0.0.1:$https_port" "$@" "https://$host$path"
}
plain() {
  local host=$1 path=$2
  shift 2
  curl --silent --max-time 10 --connect-to "$host:80:127.0.0.1:$http_port" "$@" "http://$host$path"
}
exit_code() { "$@" > /dev/null 2>&1; echo $?; }
tls_status() { tls "$@" --output /dev/null --write-out '%{http_code}' 2> /dev/null || true; }
first_word() { awk '{print $1; exit}'; }
field() { sed -n "s/.* $1=\([^ ]*\).*/\1/p"; }
wait_for() { # <최대 초> <명령...>
  local limit=$1 i=0
  shift
  until "$@" > /dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -ge "$limit" ] && return 1
    sleep 1
  done
}
header() { # <헤더 파일> <이름> : 값을 CR 없이
  sed -n "s/^$2: *//Ip" "$1" | tr -d '\r' | head -n 1
}
ge() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a >= b) }'; }
lt() { awk -v a="$1" -v b="$2" 'BEGIN { exit !(a < b) }'; }

mkdir -p "$work" || die "작업 디렉터리"
docker network create "$edge" > /dev/null || die "공용 네트워크 $edge"
deploy/dev-cert.sh "$erp_host" "$state" > /dev/null || die "ERP 인증서"
mkdir -p "$state/acme/.well-known/acme-challenge"

# ---------------------------------------------------------------------------
# 8. 실제 Compose 파일 검사(대역 없이 compose.yaml과 compose.prod.yaml만 겹친 결과)
# ---------------------------------------------------------------------------
write_env "$kh_host" "$edge"
real "$env_file" config > "$work/config.yaml" 2> "$work/config.err" || die "compose config: $(cat "$work/config.err")"
svc() { awk -v s="  $1:" '$0 == s { on = 1; next } on && /^  [^ ]/ { exit } on { print }' "$work/config.yaml"; }
svc_networks() { svc "$1" | awk '/^    networks:/ { on = 1; next } on && /^    [^ ]/ { exit } on { print }'; }
net_entry() { awk -v k="      $1:" '$0 == k { on = 1; next } on && /^      [^ ]/ { exit } on { print }'; }

check "compose: backend의 erp-backend 별칭은 app 네트워크에만 있다" "$(svc_networks backend | net_entry app | grep -c 'erp-backend')" 1
check "compose: backend의 erp-backend 별칭은 한 번뿐이다" "$(svc_networks backend | grep -c 'erp-backend')" 1
check "compose: frontend의 erp-frontend 별칭은 app 네트워크에만 있다" "$(svc_networks frontend | net_entry app | grep -c 'erp-frontend')" 1
check "compose: frontend의 erp-frontend 별칭은 한 번뿐이다" "$(svc_networks frontend | grep -c 'erp-frontend')" 1
check "compose: backend는 database 네트워크에도 붙는다" "$(svc_networks backend | grep -c '^      database:')" 1
check "compose: gateway는 app 네트워크에 붙는다" "$(svc_networks gateway | grep -c '^      app:')" 1
check "compose: gateway는 공용 네트워크(edge)에 붙는다" "$(svc_networks gateway | grep -c '^      edge:')" 1
check "compose: gateway는 database 네트워크에 붙지 않는다" "$(svc_networks gateway | grep -c '^      database:')" 0
check "compose: backend는 공용 네트워크에 붙지 않는다" "$(svc_networks backend | grep -c '^      edge:')" 0
check "compose: frontend는 공용 네트워크에 붙지 않는다" "$(svc_networks frontend | grep -c '^      edge:')" 0
top_edge=$(awk '/^networks:/ { on = 1; next } on && /^[^ ]/ { exit } on { print }' "$work/config.yaml" | awk '$0 == "  edge:" { on = 1; next } on && /^  [^ ]/ { exit } on { print }')
check_has "compose: 공용 네트워크는 external이다" "$top_edge" "external: true"
check_has "compose: SMARTFLOW_EDGE_NETWORK가 공용 네트워크 이름이 된다" "$top_edge" "name: $edge"
check_has "compose: SMARTFLOW_KH_HOST를 gateway에 넘긴다" "$(svc gateway)" "SMARTFLOW_KH_HOST: $kh_host"
gateway_volumes=$(svc gateway | tr '\\' '/' | awk '/^    volumes:/ { on = 1; next } on && /^    [^ ]/ { exit } on { print }')
mount_source() { printf '%s\n' "$gateway_volumes" | grep -B1 "target: $1\$" | head -n 1; }
check_has "compose: KH 설정 생성 스크립트를 /docker-entrypoint.d에 마운트" "$(mount_source /docker-entrypoint.d/30-kh-server.sh)" "deploy/nginx/30-kh-server.sh"
check_has "compose: 12시간 재읽기 스크립트를 마운트" "$(mount_source /docker-entrypoint.d/40-reload-certificates.sh)" "deploy/nginx/40-reload-certificates.sh"
check_has "compose: KH 템플릿 디렉터리를 마운트" "$(mount_source /etc/nginx/kh-templates)" "deploy/nginx/kh"
check_has "compose: ERP 템플릿은 그대로 마운트" "$(mount_source /etc/nginx/templates/default.conf.template)" "deploy/nginx/prod.conf.template"
check "compose: KH 템플릿은 /etc/nginx/templates 밖에 둔다(이미지의 치환 단계가 읽지 않게)" "$(printf '%s\n' "$gateway_volumes" | grep -c 'target: /etc/nginx/templates/kh')" 0

write_env "$kh_host"
default_edge=$(real "$env_file" config 2> /dev/null | awk '/^networks:/ { on = 1; next } on && /^[^ ]/ { exit } on { print }' | awk '$0 == "  edge:" { on = 1; next } on && /^  [^ ]/ { exit } on { print }')
check_has "compose: 공용 네트워크 이름의 기본값은 portfolio-edge" "$default_edge" "name: portfolio-edge"
write_env "" "$edge"
check_has "compose: SMARTFLOW_KH_HOST가 비어도 gateway 환경 변수는 정의된다(빈 값)" "$(real "$env_file" config 2> /dev/null | awk '$0 == "  gateway:" { on = 1; next } on && /^  [^ ]/ { exit } on { print }')" "SMARTFLOW_KH_HOST"

prod_template=deploy/nginx/prod.conf.template
check "ERP 템플릿: backend, frontend 이름을 직접 쓰지 않는다" "$(grep -cE 'http://(backend|frontend):' "$prod_template")" 0
check "ERP 템플릿: erp-backend:8000을 쓴다(443 블록의 로그인 경로와 /api/v1/, 상태 검사)" "$(grep -c 'http://erp-backend:8000' "$prod_template")" 3
check "ERP 템플릿: erp-frontend:3000을 쓴다(443 블록과 상태 검사)" "$(grep -c 'http://erp-frontend:3000' "$prod_template")" 2

# ---------------------------------------------------------------------------
# 1. SMARTFLOW_KH_HOST가 비어 있으면 KH 설정이 없고 gateway가 뜬다
# ---------------------------------------------------------------------------
write_env "" "$edge"
erp up --detach --wait --wait-timeout 90 gateway > "$work/up.log" 2>&1 || { cat "$work/up.log" >&2; die "ERP 대역과 gateway 기동"; }
gw=$(erp ps --quiet gateway)
check "KH 호스트 비어 있음: conf.d에 KH 설정 파일이 없다" "$(docker exec "$gw" ls /etc/nginx/conf.d | tr '\n' ' ')" "default.conf "
check "KH 호스트 비어 있음: ERP 화면 응답" "$(tls "$erp_host" / | first_word)" erp-frontend
check "KH 호스트 비어 있음: ERP API 응답" "$(tls "$erp_host" /api/v1/x | first_word)" erp-backend
check "KH 호스트 비어 있음: 80은 301" "$(plain "$erp_host" /login --output /dev/null --write-out '%{http_code} %{redirect_url}')" "301 https://$erp_host/login"
check "KH 호스트 비어 있음: KH 이름의 80 요청은 응답 없음(52)" "$(exit_code plain "$kh_host" /)" 52
check_nonzero "KH 호스트 비어 있음: KH 이름의 443 TLS 연결은 거부" "$(exit_code tls_insecure "$kh_host" /)"

# ---------------------------------------------------------------------------
# 2. KH 호스트는 있고 KH 컨테이너와 KH 인증서가 없을 때 gateway가 뜬다
# ---------------------------------------------------------------------------
write_env "$kh_host" "$edge"
erp up --detach --wait --wait-timeout 90 gateway > "$work/up.log" 2>&1 || { cat "$work/up.log" >&2; die "KH 호스트를 켠 gateway 기동"; }
gw=$(erp ps --quiet gateway)
check "KH 인증서 없음: KH 설정 파일이 생겼다" "$(docker exec "$gw" ls /etc/nginx/conf.d | tr '\n' ' ')" "default.conf kh.conf "
check "KH 인증서 없음: 443 서버 블록이 없다" "$(docker exec "$gw" grep -c 'listen 443' /etc/nginx/conf.d/kh.conf)" 0
check_has "KH 인증서 없음: 이유를 로그에 한 줄 남긴다" "$(docker logs "$gw" 2>&1 | grep '30-kh-server.sh')" "$kh_host"
check "KH 인증서 없음: ERP 화면 응답" "$(tls "$erp_host" / | first_word)" erp-frontend
echo "acme-token-value" > "$state/acme/.well-known/acme-challenge/token1"
check "KH 인증서 없음: KH 80의 acme 경로는 파일을 내준다" "$(plain "$kh_host" /.well-known/acme-challenge/token1)" "acme-token-value"
check "KH 인증서 없음: KH 80의 나머지는 301" "$(plain "$kh_host" '/a/b?c=1' --output /dev/null --write-out '%{http_code} %{redirect_url}')" "301 https://$kh_host/a/b?c=1"
check_nonzero "KH 인증서 없음: KH 443 TLS 연결은 거부" "$(exit_code tls_insecure "$kh_host" /)"
check "KH 인증서 없음: ERP 80은 여전히 301" "$(plain "$erp_host" /login --output /dev/null --write-out '%{http_code} %{redirect_url}')" "301 https://$erp_host/login"

# ---------------------------------------------------------------------------
# KH 인증서가 못 쓰는 상태(손상, 키와 짝이 안 맞음)여도 gateway는 뜨고 ERP는 영향이 없다. KH 호스트는 80 블록만 둔다.
# 시작할 때(entrypoint 단계, nginx 시작 전)와 실행 중(12시간 주기를 줄인 3초 루프, docker exec) 양쪽을 본다.
# ---------------------------------------------------------------------------
erp_ready() { [ "$(tls "$erp_host" / | first_word)" = erp-frontend ]; }
exec_out=
unusable_logs() { docker logs "$gw" 2>&1 | grep -c '30-kh-server.sh: KH 인증서를 쓸 수 없어'; }
unusable_checks() { # <이름> <nginx 오류 출력에 들어 있어야 할 글>
  check "$1: ERP 화면 응답" "$(tls "$erp_host" / | first_word)" erp-frontend
  check "$1: KH 80의 acme 경로는 파일을 내준다" "$(plain "$kh_host" /.well-known/acme-challenge/token1)" "acme-token-value"
  check "$1: KH 80의 나머지는 301" "$(plain "$kh_host" /a --output /dev/null --write-out '%{http_code} %{redirect_url}')" "301 https://$kh_host/a"
  check_nonzero "$1: KH 443 TLS 연결은 거부" "$(exit_code tls_insecure "$kh_host" /)"
  check "$1: kh.conf에 443 블록이 없다" "$(docker exec "$gw" grep -c 'listen 443' /etc/nginx/conf.d/kh.conf)" 0
  check "$1: 디스크의 설정이 nginx -t를 통과한다" "$(exit_code docker exec "$gw" nginx -t)" 0
  check_has "$1: 로그에 이유(nginx의 오류 출력)가 남는다" "$(docker logs "$gw" 2>&1; printf '%s\n' "$exec_out")" "$2"
}
live_dir=$state/letsencrypt/live/$kh_host
mkdir -p "$live_dir"
echo "not a pem" > "$live_dir/fullchain.pem"
echo "not a pem" > "$live_dir/privkey.pem"
docker restart "$gw" > /dev/null || die "gateway 다시 시작(손상된 KH 인증서)"
wait_for 40 erp_ready || { echo "실패: 손상된 KH 인증서로 gateway가 다시 시작한 뒤 응답하지 않는다" >&2; failures=$((failures + 1)); }
unusable_checks "손상된 KH 인증서(시작할 때)" "cannot load certificate"
two_runs() { [ "$(unusable_logs)" -ge 2 ]; }
if wait_for 20 two_runs; then echo "통과: 손상된 KH 인증서: 12시간 주기(시험은 3초)의 다시 만들기도 돌았다"; else echo "실패: 손상된 KH 인증서: 주기 실행의 로그가 20초 안에 나오지 않았다" >&2; failures=$((failures + 1)); fi
unusable_checks "손상된 KH 인증서(실행 중)" "cannot load certificate"

deploy/dev-cert.sh "$kh_host" "$work/pair-a" > /dev/null || die "짝 시험용 인증서 A"
deploy/dev-cert.sh other.smartflow.test "$work/pair-b" > /dev/null || die "짝 시험용 인증서 B"
cp "$work/pair-a/letsencrypt/live/$kh_host/fullchain.pem" "$live_dir/fullchain.pem"
cp "$work/pair-b/letsencrypt/live/other.smartflow.test/privkey.pem" "$live_dir/privkey.pem"
# docker exec의 오류 출력은 컨테이너 로그가 아니라 exec를 부른 쪽에 나온다(issue-cert.sh --webroot도 이 출력을 그대로 보여 준다).
exec_code=0
exec_out=$(docker exec "$gw" sh /docker-entrypoint.d/30-kh-server.sh 2>&1) || exec_code=$?
check "키와 인증서가 다른 쌍: 설정 다시 만들기 종료 코드" "$exec_code" 0
unusable_checks "키와 인증서가 다른 쌍(docker exec)" "key values mismatch"

# ---------------------------------------------------------------------------
# 4. KH 인증서는 있고 KH 스택이 없으면 KH는 502, ERP는 정상. 나중에 띄우면 재시작 없이 응답한다
#    인증서는 gateway가 떠 있는 동안 생기고, 다음 주기(시험에서는 3초)에 수동 단계 없이 읽힌다.
# ---------------------------------------------------------------------------
deploy/dev-cert.sh "$kh_host" "$state" > /dev/null || die "KH 인증서"
kh_listening() { [ "$(tls_status "$kh_host" /)" = 502 ]; }
if wait_for 30 kh_listening; then
  echo "통과: KH 인증서가 생긴 뒤 다음 주기에 443 블록이 켜진다(KH 스택 없음 → 502)"
else
  echo "실패: KH 인증서가 생긴 뒤 30초 안에 443 블록이 켜지지 않았다" >&2
  failures=$((failures + 1))
fi
check "KH 스택 없음: 502 (화면 경로)" "$(tls_status "$kh_host" /)" 502
check "KH 스택 없음: 502 (API 경로)" "$(tls_status "$kh_host" /api/v1/x)" 502
check "KH 스택 없음: ERP 화면은 정상" "$(tls "$erp_host" / | first_word)" erp-frontend
check "KH 스택 없음: ERP API는 정상" "$(tls "$erp_host" /api/v1/x | first_word)" erp-backend
check_nonzero "KH 스택 없음: 모르는 Host의 443은 거부" "$(exit_code tls_insecure unknown.invalid /)"

# 설정 다시 만들기는 실행 중인 컨테이너에서 다시 돌려도 같은 결과다(issue-cert.sh --webroot가 이렇게 부른다).
before=$(docker exec "$gw" cksum /etc/nginx/conf.d/kh.conf)
check "KH 설정 다시 만들기: 종료 코드" "$(exit_code docker exec "$gw" sh /docker-entrypoint.d/30-kh-server.sh)" 0
check "KH 설정 다시 만들기: 내용이 같다" "$(docker exec "$gw" cksum /etc/nginx/conf.d/kh.conf)" "$before"
check "KH 설정 다시 만들기: nginx -t" "$(exit_code docker exec "$gw" nginx -t)" 0
check "KH 설정 다시 만들기: nginx 변수가 남고 치환 자리표시는 없다" "$(docker exec "$gw" grep -c '\${' /etc/nginx/conf.d/kh.conf)" 0
check_has "KH 설정 다시 만들기: \$host 같은 nginx 변수가 남는다" "$(docker exec "$gw" cat /etc/nginx/conf.d/kh.conf)" 'return 301 https://$host$request_uri;'

started_before=$(docker inspect --format '{{.State.StartedAt}}' "$gw")
kh up --detach --wait --wait-timeout 90 > "$work/kh-up.log" 2>&1 || { cat "$work/kh-up.log" >&2; die "KH 대역 기동"; }
kh_frontend_ok() { [ "$(tls "$kh_host" / | first_word)" = kh-frontend ]; }
if wait_for 40 kh_frontend_ok; then
  echo "통과: KH 스택을 나중에 띄우면 gateway 재시작 없이 KH 호스트가 응답한다"
else
  echo "실패: KH 스택을 띄운 뒤 40초 안에 KH 호스트가 응답하지 않았다" >&2
  failures=$((failures + 1))
fi
check "KH 스택 나중에 기동: gateway는 다시 시작하지 않았다" "$(docker inspect --format '{{.State.StartedAt}}' "$gw")" "$started_before"
check "KH 스택 나중에 기동: API 경로" "$(tls "$kh_host" /api/v1/x | first_word)" kh-backend

# ---------------------------------------------------------------------------
# 3. Host별 응답이 섞이지 않는다. ERP의 backend, frontend와 KH의 같은 이름이 공용 네트워크에서 겹치는 상황이다.
#    이름은 nginx가 시작할 때 풀리므로 KH 스택이 떠 있는 채로 gateway를 다시 시작한다.
# ---------------------------------------------------------------------------
docker restart "$gw" > /dev/null || die "gateway 다시 시작"
wait_for 40 erp_ready || { echo "gateway가 다시 시작한 뒤 응답하지 않는다" >&2; failures=$((failures + 1)); }
wait_for 40 kh_frontend_ok || { echo "gateway가 다시 시작한 뒤 KH 호스트가 응답하지 않는다" >&2; failures=$((failures + 1)); }
wrong=0
for _ in $(seq 20); do
  [ "$(tls "$erp_host" / | first_word)" = erp-frontend ] || wrong=$((wrong + 1))
  [ "$(tls "$erp_host" /api/v1/x | first_word)" = erp-backend ] || wrong=$((wrong + 1))
done
check "Host 구분: ERP 호스트 40회 요청에서 ERP 표식이 아닌 응답 수" "$wrong" 0
check "Host 구분: KH 화면" "$(tls "$kh_host" /login | first_word)" kh-frontend
check "Host 구분: KH API" "$(tls "$kh_host" /api/v1/auth/csrf/ | first_word)" kh-backend
check "Host 구분: 모르는 Host의 80은 응답 없음(52)" "$(exit_code plain unknown.invalid /)" 52
check_nonzero "Host 구분: 모르는 Host의 443은 handshake 거부" "$(exit_code tls_insecure unknown.invalid /)"

# 넘기는 헤더: 클라이언트가 보낸 값은 덮어쓰거나 비운다.
echoed=$(tls "$kh_host" /api/v1/x -H 'X-Forwarded-For: 1.2.3.4' -H 'Forwarded: for=9.9.9.9' -H 'X-Forwarded-Port: 1' -H 'X-Forwarded-Prefix: /x')
check "KH 헤더: Host" "$(printf '%s' "$echoed" | field host)" "$kh_host"
check "KH 헤더: X-Forwarded-Host" "$(printf '%s' "$echoed" | field xfh)" "$kh_host"
check "KH 헤더: X-Forwarded-Proto" "$(printf '%s' "$echoed" | field xfp)" https
check "KH 헤더: X-Forwarded-For는 클라이언트 값을 덮어쓰고 X-Real-IP와 같다" "$(printf '%s' "$echoed" | field xff)" "$(printf '%s' "$echoed" | field xri)"
check "KH 헤더: 클라이언트가 보낸 X-Forwarded-For가 남지 않는다" "$(printf '%s' "$echoed" | field xff | grep -c '1.2.3.4')" 0
check "KH 헤더: X-Forwarded-Port는 비운다" "$(printf '%s' "$echoed" | field xfport)" ""
check "KH 헤더: Forwarded는 비운다" "$(printf '%s' "$echoed" | field fwd)" ""

# ---------------------------------------------------------------------------
# 5. 업로드 한도와 413
# ---------------------------------------------------------------------------
head -c 27262977 /dev/zero > "$work/over26m.bin"  # 26 MiB + 1바이트
head -c 26214400 /dev/zero > "$work/file25m.bin"  # 25 MiB 파일 하나
tls "$kh_host" /api/v1/upload-batches/ -X POST --data-binary "@$work/over26m.bin" -H 'Content-Type: application/octet-stream' \
  --dump-header "$work/413.headers" --output "$work/413.json" --write-out '%{http_code}' > "$work/413.code" 2> "$work/413.err"
check "413: 26 MiB 초과 본문의 상태" "$(cat "$work/413.code")" 413
check "413: Content-Type" "$(header "$work/413.headers" content-type)" "application/problem+json"
check "413: Cache-Control" "$(header "$work/413.headers" cache-control)" "no-store"
check "413: HSTS 헤더" "$(header "$work/413.headers" strict-transport-security)" "max-age=300; includeSubDomains"
check "413: 본문 code" "$(jq -r .code "$work/413.json")" FILE_TOO_LARGE
check "413: 본문 status" "$(jq -r .status "$work/413.json")" 413
check "413: 본문 type" "$(jq -r .type "$work/413.json")" "urn:knowledgehub:problem:file-too-large"
check "413: 본문 next_action" "$(jq -r .next_action "$work/413.json")" REPLACE_FILE
check "413: 본문 필드(KH problem_body와 같은 이름)" "$(jq -r 'keys | join(",")' "$work/413.json")" "code,detail,next_action,recovery,request_id,status,title,type"
check "413: 제목, 설명, 안내는 비어 있지 않다" "$(jq -r '[.title, .detail, .recovery] | map(length > 0) | all' "$work/413.json")" true
check "413: request_id가 X-Request-ID 헤더와 같다" "$(jq -r .request_id "$work/413.json")" "$(header "$work/413.headers" x-request-id)"
check "413: request_id는 32자 16진수" "$(jq -r .request_id "$work/413.json" | grep -cE '^[0-9a-f]{32}$')" 1

tls "$kh_host" /api/v1/upload-batches/ -X POST -F "file=@$work/file25m.bin;filename=big.pdf" --output "$work/upload.out" --write-out '%{http_code}' > "$work/upload.code" 2> "$work/upload.err"
check "업로드: 25 MiB 파일의 multipart 요청은 통과한다" "$(cat "$work/upload.code")" 200
check "업로드: 업스트림(KH backend)까지 간다" "$(first_word < "$work/upload.out")" kh-backend
check_has "업로드: 업스트림이 받은 메서드" "$(cat "$work/upload.out")" "method=POST"
check "업로드: ERP의 /api/v1/ 한도(3m)는 그대로다" "$(tls "$erp_host" /api/v1/upload/ -X POST --data-binary "@$work/file25m.bin" --output /dev/null --write-out '%{http_code}' 2> /dev/null || true)" 413

# 본문 한도(1m)가 기본값인 경로의 413도 같은 problem+json이다: 질의 경로와 화면 경로(location 안에 error_page를 두지 않고 server 수준에 둔다).
head -c 1100000 /dev/zero > "$work/over1m.bin"
for target in "질의 경로:/api/v1/organizations/8c1f0b9e-0000-4000-8000-000000000001/queries/" "화면 경로:/" "로그인 경로:/api/v1/auth/login/"; do
  label=${target%%:*}
  path=${target#*:}
  tls "$kh_host" "$path" -X POST --data-binary "@$work/over1m.bin" -H 'Content-Type: application/octet-stream' \
    --dump-header "$work/413b.headers" --output "$work/413b.json" --write-out '%{http_code}' > "$work/413b.code" 2> /dev/null
  check "413(본문 1m 초과, $label): 상태" "$(cat "$work/413b.code")" 413
  check "413(본문 1m 초과, $label): Content-Type" "$(header "$work/413b.headers" content-type)" "application/problem+json"
  check "413(본문 1m 초과, $label): 본문 code" "$(jq -r .code "$work/413b.json" 2> /dev/null)" FILE_TOO_LARGE
done

check "앱이 낸 413은 가로채지 않는다(상태)" "$(tls_status "$kh_host" /api/v1/app-413/)" 413
check "앱이 낸 413은 가로채지 않는다(본문)" "$(tls "$kh_host" /api/v1/app-413/)" "app-413"
check "앱이 낸 429는 가로채지 않는다(상태)" "$(tls_status "$kh_host" /api/v1/app-429/)" 429
check "앱이 낸 429는 가로채지 않는다(본문)" "$(tls "$kh_host" /api/v1/app-429/)" "app-429"

# ---------------------------------------------------------------------------
# 7. 질의 경로는 버퍼링 없이 흐른다. 대역이 첫 조각을 보내고 2초 뒤 둘째 조각을 보낸다.
#    같은 대역을 거치는 다른 /api/v1/ 경로(slow)는 버퍼링되어 둘이 함께 도착한다.
# ---------------------------------------------------------------------------
# 대조는 HTTP/1.1로 한다. HTTP/2 클라이언트에는 nginx가 버퍼링하는 경로에서도 작은 조각을 바로 보내서
# (nginx 1.28에서 확인) curl이 HTTP/2를 고르는 환경에서는 두 경로의 차이가 보이지 않는다.
stream_times() { # <경로> <결과 파일>
  tls "$kh_host" "$1" --http1.1 -N -X POST -d '' | while IFS= read -r line; do
    case "$line" in
      'data: one') echo "one $(date +%s.%N)" ;;
      'data: two') echo "two $(date +%s.%N)" ;;
    esac
  done > "$2"
}
gap() { awk '/^one/ { a = $2 } /^two/ { b = $2 } END { printf "%.2f", b - a }' "$1"; }
stream_times /api/v1/organizations/8c1f0b9e-0000-4000-8000-000000000001/queries/ "$work/stream-query.txt"
check "스트리밍: 질의 경로에서 두 조각이 모두 도착" "$(wc -l < "$work/stream-query.txt" | tr -d ' ')" 2
query_gap=$(gap "$work/stream-query.txt")
if ge "$query_gap" 1.0; then echo "통과: 스트리밍: 질의 경로의 첫 조각이 둘째보다 ${query_gap}초 먼저 도착"; else echo "실패: 스트리밍: 질의 경로의 두 조각 간격이 ${query_gap}초다(1초 이상이어야 한다)" >&2; failures=$((failures + 1)); fi
stream_times /api/v1/slow/ "$work/stream-slow.txt"
slow_gap=$(gap "$work/stream-slow.txt")
if lt "$slow_gap" 0.5; then echo "통과: 스트리밍 대조: 다른 /api/v1/ 경로는 버퍼링되어 간격이 ${slow_gap}초다"; else echo "실패: 스트리밍 대조: 다른 경로의 간격이 ${slow_gap}초다(0.5초 미만이어야 대조가 성립한다)" >&2; failures=$((failures + 1)); fi

nginx_dump=$(docker exec "$gw" nginx -T 2> /dev/null)
query_block=$(printf '%s\n' "$nginx_dump" | awk '/location ~ \^\/api\/v1\/organizations/ { on = 1 } on { print } on && /^    }/ { exit }')
check_has "설정: 질의 경로의 proxy_buffering off" "$query_block" "proxy_buffering off;"
check_has "설정: 질의 경로의 gzip off" "$query_block" "gzip off;"
check "설정: proxy_buffering off는 질의 경로 한 곳뿐이다" "$(printf '%s\n' "$nginx_dump" | grep -c 'proxy_buffering off')" 1
check "설정: proxy_read_timeout 300s" "$(printf '%s\n' "$nginx_dump" | grep -c 'proxy_read_timeout 300s')" 1

# ---------------------------------------------------------------------------
# 6. 요청 제한. 로그인 경로는 분당 30회(burst 10)라 한 번에 많이 보내면 429다.
# ---------------------------------------------------------------------------
tls "$kh_host" '/api/v1/auth/login/?n=[1-16]' -X POST -d '' --output /dev/null --write-out '%{http_code}\n' 2> /dev/null | tr -d '\r' > "$work/login.codes"
login_ok=$(grep -c '^200$' "$work/login.codes")
login_limited=$(grep -c '^429$' "$work/login.codes")
if [ "$login_ok" -ge 11 ] && [ "$login_ok" -le 13 ] && [ $((login_ok + login_limited)) -eq 16 ]; then
  echo "통과: 로그인 제한: 16회 중 ${login_ok}회 통과(첫 요청 + burst 10), ${login_limited}회 429"
else
  echo "실패: 로그인 제한: 16회 중 200이 ${login_ok}회, 429가 ${login_limited}회다(기대: 200이 11~13회, 나머지 429)" >&2
  failures=$((failures + 1))
fi
check "로그인 제한: 처음 11회는 업스트림까지 간다" "$(head -n 11 "$work/login.codes" | sort -u | tr '\n' ' ')" "200 "
tls "$kh_host" /api/v1/auth/login/ -X POST -d '' --dump-header "$work/429.headers" --output "$work/429.json" --write-out '%{http_code}' > "$work/429.code" 2> /dev/null
check "429: 상태" "$(cat "$work/429.code")" 429
check "429: Content-Type" "$(header "$work/429.headers" content-type)" "application/problem+json"
check "429: Retry-After" "$(header "$work/429.headers" retry-after)" 10
check "429: Cache-Control" "$(header "$work/429.headers" cache-control)" "no-store"
check "429: HSTS 헤더" "$(header "$work/429.headers" strict-transport-security)" "max-age=300; includeSubDomains"
check "429: 본문 code" "$(jq -r .code "$work/429.json")" RATE_LIMITED
check "429: 본문 status" "$(jq -r .status "$work/429.json")" 429
check "429: 본문 type" "$(jq -r .type "$work/429.json")" "urn:knowledgehub:problem:rate-limited"
check "429: 본문 필드(KH problem_body와 같은 이름)" "$(jq -r 'keys | join(",")' "$work/429.json")" "code,detail,recovery,request_id,status,title,type"
check "429: request_id가 X-Request-ID 헤더와 같다" "$(jq -r .request_id "$work/429.json")" "$(header "$work/429.headers" x-request-id)"
check "로그인 제한: 같은 IP의 다른 경로(시연 로그인 아님)는 영향이 없다" "$(tls_status "$kh_host" /api/v1/x)" 200

tls "$kh_host" '/api/v1/auth/demo-login/?n=[1-16]' -X POST -d '' --output /dev/null --write-out '%{http_code}\n' 2> /dev/null | tr -d '\r' > "$work/demo.codes"
check "시연 로그인 제한: 16회 중 429가 있다" "$([ "$(grep -c '^429$' "$work/demo.codes")" -ge 2 ] && echo yes || echo no)" yes
check "시연 로그인 제한: 로그인과 별도로 처음 요청은 통과" "$(head -n 1 "$work/demo.codes")" 200

# ---------------------------------------------------------------------------
# 6-1. ERP 호스트: 로그인 경로만 분당 30회(burst 10)로 제한한다. 존(erp_login)은 KH 존과 따로다.
#      같은 IP가 앞에서 KH 로그인 존에 남긴 몫은 ERP 존과 무관하다. ERP 존은 이 절에서 처음 쓴다.
# ---------------------------------------------------------------------------
tls "$erp_host" '/api/v1/auth/login/?n=[1-16]' -X POST -d '' --output /dev/null --write-out '%{http_code}\n' 2> /dev/null | tr -d '\r' > "$work/erp-login.codes"
erp_login_ok=$(grep -c '^200$' "$work/erp-login.codes")
erp_login_limited=$(grep -c '^429$' "$work/erp-login.codes")
if [ "$erp_login_ok" -ge 11 ] && [ "$erp_login_ok" -le 13 ] && [ $((erp_login_ok + erp_login_limited)) -eq 16 ]; then
  echo "통과: ERP 로그인 제한: 16회 중 ${erp_login_ok}회 통과(첫 요청 + burst 10), ${erp_login_limited}회 429"
else
  echo "실패: ERP 로그인 제한: 16회 중 200이 ${erp_login_ok}회, 429가 ${erp_login_limited}회다(기대: 200이 11~13회, 나머지 429)" >&2
  failures=$((failures + 1))
fi
check "ERP 로그인 제한: 처음 11회는 업스트림까지 간다" "$(head -n 11 "$work/erp-login.codes" | sort -u | tr '\n' ' ')" "200 "
tls "$erp_host" /api/v1/auth/login/ -X POST -d '' --dump-header "$work/erp429.headers" --output "$work/erp429.json" --write-out '%{http_code}' > "$work/erp429.code" 2> /dev/null
check "ERP 429: 상태" "$(cat "$work/erp429.code")" 429
check "ERP 429: Content-Type" "$(header "$work/erp429.headers" content-type)" "application/problem+json"
check "ERP 429: Retry-After" "$(header "$work/erp429.headers" retry-after)" 10
check "ERP 429: Cache-Control" "$(header "$work/erp429.headers" cache-control)" "no-store"
check "ERP 429: HSTS 헤더" "$(header "$work/erp429.headers" strict-transport-security)" "max-age=300; includeSubDomains"
check "ERP 429: 본문 code" "$(jq -r .code "$work/erp429.json")" RATE_LIMITED
check "ERP 429: 본문 status" "$(jq -r .status "$work/erp429.json")" 429
check "ERP 429: 본문 type" "$(jq -r .type "$work/erp429.json")" "urn:smartflow:problem:rate-limited"
check "ERP 429: 본문 필드(ERP problem_response와 같은 이름)" "$(jq -r 'keys | join(",")' "$work/erp429.json")" "code,detail,recovery,request_id,status,title,type"
check "ERP 429: 제목, 설명, 안내는 비어 있지 않다" "$(jq -r '[.title, .detail, .recovery] | map(length > 0) | all' "$work/erp429.json")" true
check "ERP 429: request_id가 X-Request-ID 헤더와 같다" "$(jq -r .request_id "$work/erp429.json")" "$(header "$work/erp429.headers" x-request-id)"
check "ERP 429: request_id는 32자 16진수" "$(jq -r .request_id "$work/erp429.json" | grep -cE '^[0-9a-f]{32}$')" 1

# 제한은 로그인 경로뿐이다. ERP의 같은 IP가 한도에 걸려 있어도 다른 API와 화면은 영향이 없다.
check "ERP 로그인 제한: 같은 IP의 다른 API 경로는 영향이 없다" "$(tls_status "$erp_host" /api/v1/x)" 200
check "ERP 로그인 제한: 같은 IP의 화면 경로는 영향이 없다" "$(tls_status "$erp_host" /login)" 200
check "ERP 로그인 제한: 같은 IP의 세션 경로(로그인 뒤 바로 부르는 경로)는 영향이 없다" "$(tls_status "$erp_host" /api/v1/auth/session/)" 200
check "ERP 로그인 제한: KH 호스트 요청은 ERP 존의 영향을 받지 않는다" "$(tls_status "$kh_host" /api/v1/x)" 200
check "앱이 낸 429는 ERP에서도 가로채지 않는다(본문)" "$(tls "$erp_host" /api/v1/app-429/)" "app-429"

# 화면 응답: 고정 보안 헤더와 HSTS. API 응답에는 nginx가 붙이지 않는다(Django가 붙인다).
tls "$erp_host" /login --dump-header "$work/erp-page.headers" --output /dev/null 2> /dev/null
check "ERP 화면 헤더: X-Content-Type-Options" "$(header "$work/erp-page.headers" x-content-type-options)" nosniff
check "ERP 화면 헤더: Referrer-Policy" "$(header "$work/erp-page.headers" referrer-policy)" same-origin
check "ERP 화면 헤더: X-Frame-Options" "$(header "$work/erp-page.headers" x-frame-options)" DENY
check "ERP 화면 헤더: HSTS" "$(header "$work/erp-page.headers" strict-transport-security)" "max-age=300; includeSubDomains"
check "ERP 화면 헤더: CSP는 nginx가 붙이지 않는다(Next.js가 붙인다)" "$(header "$work/erp-page.headers" content-security-policy)" ""
tls "$erp_host" /api/v1/x --dump-header "$work/erp-api.headers" --output /dev/null 2> /dev/null
check "ERP API 헤더: nginx는 고정 보안 헤더를 붙이지 않는다" "$(header "$work/erp-api.headers" x-content-type-options)$(header "$work/erp-api.headers" referrer-policy)$(header "$work/erp-api.headers" x-frame-options)" ""
tls "$kh_host" /login --dump-header "$work/kh-page.headers" --output /dev/null 2> /dev/null
check "KH 화면 헤더: ERP의 고정 보안 헤더를 붙이지 않는다" "$(header "$work/kh-page.headers" x-content-type-options)$(header "$work/kh-page.headers" referrer-policy)$(header "$work/kh-page.headers" x-frame-options)" ""

# 설정: ERP 존은 ERP 서버 블록의 로그인 경로 한 곳에서만 쓰고, error_page는 server 수준에만 있다(location 안에 두면 상속이 끊긴다).
erp_conf=$(docker exec "$gw" cat /etc/nginx/conf.d/default.conf)
check "ERP 설정: erp_login 존 선언 한 번" "$(printf '%s\n' "$erp_conf" | grep -c '^limit_req_zone .*zone=erp_login:')" 1
check "ERP 설정: limit_req는 로그인 경로 한 곳뿐이다" "$(printf '%s\n' "$erp_conf" | grep -c '^[[:space:]]*limit_req zone=')" 1
check "ERP 설정: error_page는 한 곳뿐이다(server 수준)" "$(printf '%s\n' "$erp_conf" | grep -c '^[[:space:]]*error_page')" 1
check "ERP 설정: KH 설정은 erp_ 존을 쓰지 않는다" "$(docker exec "$gw" grep -c 'erp_' /etc/nginx/conf.d/kh.conf)" 0

# 일반 제한: 초당 20회, burst 100. 한 연결에서 600개를 동시에 보내면 burst와 그동안 채워진 몫을 넘는 요청은 429다.
# 앞의 시험이 같은 IP로 쓴 몫이 남아 있으면 통과하는 수가 burst보다 적게 나온다. 다 비워질 시간(100 / 20 = 5초)을 기다린다.
sleep 6
tls "$kh_host" '/static/[1-600]' --parallel --parallel-max 50 --output /dev/null --write-out '%{http_code}\n' 2> /dev/null | tr -d '\r' > "$work/general.codes"
general_ok=$(grep -c '^200$' "$work/general.codes")
general_limited=$(grep -c '^429$' "$work/general.codes")
if [ "$general_ok" -ge 100 ] && [ "$general_limited" -ge 50 ] && [ $((general_ok + general_limited)) -eq 600 ]; then
  echo "통과: 일반 제한: 600회 중 ${general_ok}회 통과(burst 100 이상), ${general_limited}회 429"
else
  echo "실패: 일반 제한: 600회 중 200이 ${general_ok}회, 429가 ${general_limited}회다(200이 100회 이상, 429가 50회 이상이어야 한다)" >&2
  failures=$((failures + 1))
fi
# 일반 제한이 /api/v1/ 아래 일반 경로(로그인과 질의가 아닌 경로)에서도 problem+json 429를 낸다.
# location에 error_page가 하나라도 있으면 server 수준의 error_page 429가 상속되지 않아 nginx 기본 HTML이 나온다.
mkdir -p "$work/api429"
tls "$kh_host" '/api/v1/documents/[1-400]' --parallel --parallel-max 50 --output "$work/api429/#1.out" \
  --write-out '%{http_code} %{content_type} %header{retry-after} %{filename_effective}\n' 2> /dev/null | tr -d '\r' > "$work/api429.lines"
grep '^429 ' "$work/api429.lines" > "$work/api429.limited" || true
check "일반 제한(/api/v1/ 일반 경로): 429가 있다" "$([ "$(wc -l < "$work/api429.limited")" -ge 1 ] && echo yes || echo no)" yes
check "일반 제한(/api/v1/ 일반 경로): 429 응답의 Content-Type이 모두 problem+json" "$(awk '$2 != "application/problem+json"' "$work/api429.limited" | wc -l | tr -d ' ')" 0
check "일반 제한(/api/v1/ 일반 경로): 429 응답의 Retry-After가 모두 10" "$(awk '$3 != "10"' "$work/api429.limited" | wc -l | tr -d ' ')" 0
check "일반 제한(/api/v1/ 일반 경로): 429 본문 code" "$(jq -r .code "$(awk 'NR == 1 { print $4 }' "$work/api429.limited")" 2> /dev/null)" RATE_LIMITED

check "일반 제한: ERP 호스트에는 요청 제한이 없다" "$(tls "$erp_host" '/static/[1-150]' --parallel --parallel-max 50 --output /dev/null --write-out '%{http_code}\n' 2> /dev/null | tr -d '\r' | sort -u | tr '\n' ' ')" "200 "

# ---------------------------------------------------------------------------
# SMARTFLOW_KH_HOST 값이 잘못돼도(형식 오류, ERP 호스트와 같은 값) gateway는 뜨고 ERP만 받는다.
# .env의 오타 하나로 ERP가 내려가면 안 된다. 값이 비었을 때와 같은 동작이다.
# ---------------------------------------------------------------------------
for bad in "형식 오류:bad_host.test:SMARTFLOW_KH_HOST가 호스트 이름이 아니다" "ERP 호스트와 같은 값:$erp_host:SMARTFLOW_KH_HOST가 SMARTFLOW_HOST와 같다"; do
  label=${bad%%:*}
  rest=${bad#*:}
  value=${rest%%:*}
  reason=${rest#*:}
  write_env "$value" "$edge"
  if ! erp up --detach --wait --wait-timeout 60 gateway > "$work/up.log" 2>&1; then
    echo "실패: KH 호스트 $label: gateway가 뜨지 않는다" >&2
    tail -n 5 "$work/up.log" >&2
    failures=$((failures + 1))
    continue
  fi
  gw=$(erp ps --quiet gateway)
  check "KH 호스트 $label: ERP 화면 응답" "$(tls "$erp_host" / | first_word)" erp-frontend
  check "KH 호스트 $label: ERP API 응답" "$(tls "$erp_host" /api/v1/x | first_word)" erp-backend
  check "KH 호스트 $label: KH 설정 파일이 없다" "$(docker exec "$gw" ls /etc/nginx/conf.d | tr '\n' ' ')" "default.conf "
  check_has "KH 호스트 $label: 로그에 이유가 남는다" "$(docker logs "$gw" 2>&1)" "$reason"
done

if [ "$failures" -gt 0 ]; then
  echo "게이트웨이 시험 실패: $failures건" >&2
  exit 1
fi
echo "게이트웨이 시험 통과"
