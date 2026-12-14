#!/usr/bin/env bash
# A7 온보딩 확인: 빈 Compose 프로젝트에서 DB, 마이그레이션, API, UI가 순서대로 준비되는지 단계별 시간을 재고,
# 인증 조회(200, 예상 SKU 1개)와 거래를 확인한 뒤 seed_demo를 다시 실행해 잔고, 이력, 주문이 그대로인지 검사한다.
#
#   scripts/a7-onboarding.sh
#
# 개발자의 기본 스택(프로젝트 smartflow-erp, 포트 3000)과 데이터는 건드리지 않는다.
# 별도 프로젝트 이름(기본 smartflow-a7)과 포트(기본 3100)를 쓰고, `down -v`도 그 프로젝트의 볼륨에만 적용한다.
#
# 환경 변수(모두 선택):
#   A7_PROJECT  Compose 프로젝트 이름. 기본 smartflow-a7. 기본 스택 이름(smartflow-erp)은 거부한다.
#   A7_PORT     게이트웨이 포트. 기본 3100.
#   A7_KEEP=1   끝난 뒤 스택을 내리지 않고 남겨 둔다(다음 실행은 처음에 다시 비운다).
#   A7_WAIT     단계별 대기 한도(초). 기본 180.
#   A7_PREBUILT=1  이미지 빌드 단계를 건너뛴다. smartflow-a7-backend:local과 smartflow-a7-frontend를 미리 만들어 둔 CI용이다.
#   DEMO_PASSWORD  없으면 .env, 없으면 .env.example의 값을 쓴다.
#
# 실패하면 어느 단계에서 멈췄는지(단계 이름), 서비스 상태와 로그 끝부분을 출력하고 0이 아닌 값으로 끝난다.
set -euo pipefail

cd "$(dirname "$0")/.."

# 개발자 셸에 남은 Compose 설정(운영 구성 파일 겹치기 등)이 이 검사에 섞이지 않게 한다.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES

PROJECT=${A7_PROJECT:-smartflow-a7}
PORT=${A7_PORT:-3100}
WAIT=${A7_WAIT:-180}
BASE="http://127.0.0.1:$PORT"
ORG_A=a1000000-0000-4000-8000-000000000001
SKU=TWL-4080-GY

if [ "$PROJECT" = "smartflow-erp" ]; then
  echo "A7 중단: 기본 스택(smartflow-erp)은 지우지 않습니다. A7_PROJECT를 다른 이름으로 지정하세요." >&2
  exit 2
fi

if [ -f .env ]; then env_file=.env; else env_file=.env.example; fi
# 기본 설정 파일의 포트 대신 이 검사의 포트를 쓴다. 셸 환경 변수는 env 파일보다 우선한다.
export SMARTFLOW_PORT=$PORT
export COMPOSE_PROJECT_NAME=$PROJECT
dc() { docker compose -p "$PROJECT" -f compose.yaml --env-file "$env_file" "$@"; }

password=${DEMO_PASSWORD:-$(sed -n 's/^DEMO_PASSWORD=//p' "$env_file" | tail -n 1 | tr -d '\r')}
[ -n "$password" ] || { echo "A7 중단: DEMO_PASSWORD가 비어 있습니다." >&2; exit 2; }
export DEMO_PASSWORD=$password

work=$(mktemp -d)
stage="준비"
stage_names=()
stage_secs=()
started=$(date +%s%3N)

ms() { date +%s%3N; }
elapsed() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.1f", (b - a) / 1000 }'; }

# 단계를 시작하고, 끝나면 걸린 시간을 기록한다. 실패하면 EXIT 트랩이 단계 이름을 보고한다.
begin() { stage=$1; stage_start=$(ms); echo "[$stage] 시작"; }
finish() {
  local took
  took=$(elapsed "$stage_start" "$(ms)")
  stage_names+=("$stage")
  stage_secs+=("$took")
  echo "[$stage] 통과 (${took}s)"
}
fail() { echo "A7 실패 [$stage]: $*" >&2; exit 1; }

teardown() {
  if [ "${A7_KEEP:-0}" = "1" ]; then
    echo "A7_KEEP=1: 프로젝트 $PROJECT 를 남겨 둡니다(주소 $BASE). 지우려면 docker compose -p $PROJECT down -v"
  else
    dc down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
}

on_exit() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    echo "" >&2
    echo "A7 실패: 단계 '$stage'에서 멈췄습니다. (프로젝트 $PROJECT, $BASE)" >&2
    dc ps -a >&2 || true
    dc logs --tail 40 >&2 || true
  fi
  rm -rf "$work"
  teardown
  exit "$code"
}
trap on_exit EXIT

# ---------- 도구 ----------

# 알려진 단계 한도 안에서 서비스가 healthy가 될 때까지 기다린다.
# 진행 출력은 숨기고, 실패했을 때만 Compose의 오류 출력을 보여 준다.
up_wait() {
  dc up --detach --wait --wait-timeout "$WAIT" "$@" >"$work/up.log" 2>&1 || { tail -n 15 "$work/up.log" >&2; return 1; }
}

uuid4() {
  local hex variant
  hex=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  variant=$(printf '%x' $(( (0x${hex:16:2} & 0x3f) | 0x80 )))
  echo "${hex:0:8}-${hex:8:4}-4${hex:13:3}-${variant}${hex:18:2}-${hex:20:12}"
}

# 필드 값 뽑기. 응답은 JSON 한 덩어리이므로 첫 번째로 나오는 값을 읽는다.
jstr() { grep -o "\"$2\": *\"[^\"]*\"" <<<"$1" | head -n 1 | sed 's/.*: *"\(.*\)"/\1/'; }
jnum() { grep -o "\"$2\": *-\?[0-9]\+" <<<"$1" | head -n 1 | sed 's/.*: *//'; }

# 계정별 쿠키 파일로 게이트웨이에 요청한다. 표준 출력은 "본문\n상태코드".
#   call 계정 메서드 경로 [본문 [멱등 키]]
call() {
  local user=$1 method=$2 path=$3 body=${4:-} key=${5:-} jar="$work/$1.jar" token
  token=$(curl --silent --show-error --max-time 15 --cookie-jar "$jar" --cookie "$jar" "$BASE/api/v1/auth/csrf/" | sed -n 's/.*"csrf_token": *"\([^"]*\)".*/\1/p')
  local args=(--silent --show-error --max-time 30 --cookie-jar "$jar" --cookie "$jar" --request "$method"
    --header "Origin: $BASE" --header "X-CSRFToken: $token" --write-out '\n%{http_code}')
  [ -n "$body" ] && args+=(--header "Content-Type: application/json" --data "$body")
  [ -n "$key" ] && args+=(--header "Idempotency-Key: $key")
  curl "${args[@]}" "$BASE$path"
}
body_of() { printf '%s' "${1%$'\n'*}"; }
code_of() { printf '%s' "${1##*$'\n'}"; }
expect() { # 응답 기대상태 설명
  local code
  code=$(code_of "$1")
  [ "$code" = "$2" ] || fail "$3: HTTP $code (기대 $2) $(body_of "$1" | head -c 300)"
}

login() {
  local user=$1 out escaped
  # JSON 문자열로 넣으므로 \ 와 "를 이스케이프한다(비밀번호에 들어 있어도 본문이 깨지지 않게 한다).
  escaped=${password//\\/\\\\}
  escaped=${escaped//\"/\\\"}
  out=$(call "$user" POST /api/v1/auth/login/ "{\"username\":\"$user\",\"password\":\"$escaped\"}")
  expect "$out" 200 "$user 로그인"
}

org() { echo "/api/v1/organizations/$ORG_A"; }

# ---------- 시작 ----------

echo "A7 온보딩 확인: 프로젝트=$PROJECT 포트=$PORT env=$env_file"
begin "정리(down -v)"
dc down --volumes --remove-orphans >/dev/null 2>&1 || true
finish

begin "이미지 빌드"
if [ "${A7_PREBUILT:-0}" = "1" ]; then
  # CI가 buildx 캐시로 이미지를 미리 만들어 둔 경우다. 아래 단계의 up은 이미 있는 이미지를 다시 빌드하지 않는다.
  echo "A7_PREBUILT=1: 미리 만든 이미지를 씁니다."
else
  dc build >/dev/null || fail "이미지를 만들지 못했습니다. 'docker compose -p $PROJECT build'로 직접 확인하세요."
fi
finish

# 지금부터가 "빈 프로젝트에서 사용 가능까지"의 시간이다(이미지 빌드는 캐시에 따라 편차가 커서 따로 잰다).
ready_start=$(ms)

begin "1. DB 준비"
up_wait db
finish

begin "2. 마이그레이션"
dc up --detach --no-deps migrate >"$work/up.log" 2>&1 || { tail -n 15 "$work/up.log" >&2; fail "migrate 컨테이너를 시작하지 못했습니다."; }
migrate_id=$(dc ps -a -q migrate)
[ -n "$migrate_id" ] || fail "migrate 컨테이너를 찾지 못했습니다."
migrate_code=$(docker wait "$migrate_id")
[ "$migrate_code" = "0" ] || fail "마이그레이션이 종료 코드 $migrate_code 로 끝났습니다."
finish

begin "3. API(backend)"
up_wait backend
finish

begin "4. UI(frontend, gateway)"
up_wait frontend gateway
curl --fail --silent --show-error --max-time 10 --output /dev/null "$BASE/healthz" || fail "$BASE/healthz가 응답하지 않습니다."
curl --fail --silent --show-error --max-time 10 --output /dev/null "$BASE/api/v1/health/ready/" || fail "게이트웨이의 ready가 200이 아닙니다."
curl --fail --silent --show-error --max-time 10 --output /dev/null "$BASE/login" || fail "$BASE/login 화면이 200이 아닙니다."
finish

begin "5. 시드(seed_demo)"
first_seed=$(dc exec -T backend python manage.py seed_demo)
echo "$first_seed"
grep -q "Products: 9 created, 0 reused." <<<"$first_seed" || fail "첫 시드가 상품 9개를 새로 만들지 않았습니다."
grep -q "Stock balances: 9 created, 0 reused." <<<"$first_seed" || fail "첫 시드가 잔고 9개를 새로 만들지 않았습니다."
finish
ready_secs=$(elapsed "$ready_start" "$(ms)")

begin "6. 인증 조회"
# 로그인 전에는 막히고, 로그인 뒤에는 자기 조직의 예상 SKU 1개가 보인다.
out=$(call warehouse-a GET "$(org)/products/?sku=$SKU")
expect "$out" 403 "로그인 전 조회가 거부되지 않았습니다"
login warehouse-a
out=$(call warehouse-a GET "$(org)/products/?sku=$SKU")
expect "$out" 200 "인증 조회"
[ "$(jnum "$(body_of "$out")" count)" = "1" ] || fail "SKU $SKU 조회 건수가 1이 아닙니다: $(body_of "$out" | head -c 300)"
[ "$(jstr "$(body_of "$out")" sku)" = "$SKU" ] || fail "조회한 SKU가 $SKU 가 아닙니다."
product_id=$(jstr "$(body_of "$out")" id)
[ -n "$product_id" ] || fail "상품 ID를 읽지 못했습니다."
finish

begin "7. 거래(입고, 초안, 확정)"
login sales-a
# 1.0 기능 7: 새 입고는 매입 단가(unit_cost)가, 확정할 주문은 모든 품목의 판매 단가(unit_price)가 있어야 한다.
out=$(call warehouse-a POST "$(org)/receipts/" "{\"product_id\":\"$product_id\",\"quantity\":5,\"unit_cost\":5600}" "$(uuid4)")
expect "$out" 201 "입고 5"
out=$(call sales-a POST "$(org)/orders/" "{\"lines\":[{\"product_id\":\"$product_id\",\"quantity\":2,\"unit_price\":8900}]}" "$(uuid4)")
expect "$out" 201 "주문 초안"
order_id=$(jstr "$(body_of "$out")" id)
[ -n "$order_id" ] || fail "주문 ID를 읽지 못했습니다."
out=$(call sales-a POST "$(org)/orders/$order_id/confirm/" '{"version":1}' "$(uuid4)")
expect "$out" 200 "주문 확정"
[ "$(jstr "$(body_of "$out")" status)" = "CONFIRMED" ] || fail "주문이 CONFIRMED가 아닙니다."

balance=$(call warehouse-a GET "$(org)/stock-balances/?sku=$SKU")
expect "$balance" 200 "재고 잔고 조회"
[ "$(jnum "$(body_of "$balance")" on_hand)" = "5" ] || fail "실재고가 5가 아닙니다: $(body_of "$balance" | head -c 300)"
[ "$(jnum "$(body_of "$balance")" reserved)" = "2" ] || fail "예약이 2가 아닙니다."
[ "$(jnum "$(body_of "$balance")" available)" = "3" ] || fail "판매 가능이 3이 아닙니다."
movements=$(call warehouse-a GET "$(org)/stock-movements/?product_id=$product_id")
expect "$movements" 200 "이력 조회"
[ "$(jnum "$(body_of "$movements")" count)" = "2" ] || fail "이력이 2행(RECEIPT, RESERVE)이 아닙니다: $(body_of "$movements" | head -c 300)"
orders=$(call sales-a GET "$(org)/orders/")
expect "$orders" 200 "주문 목록 조회"
[ "$(jnum "$(body_of "$orders")" count)" = "1" ] || fail "주문이 1건이 아닙니다."
detail=$(call sales-a GET "$(org)/orders/$order_id/")
expect "$detail" 200 "주문 상세 조회"
finish

begin "8. 시드 재실행(보존)"
second_seed=$(dc exec -T backend python manage.py seed_demo)
echo "$second_seed"
grep -q "Products: 0 created, 9 reused." <<<"$second_seed" || fail "재실행이 상품을 재사용하지 않았습니다."
grep -q "Stock balances: 0 created, 9 reused." <<<"$second_seed" || fail "재실행이 잔고를 재사용하지 않았습니다."
# 응답 본문 전체(수량, 갱신 시각, 상태, 버전 포함)가 재실행 전과 같아야 한다.
after_balance=$(call warehouse-a GET "$(org)/stock-balances/?sku=$SKU")
after_movements=$(call warehouse-a GET "$(org)/stock-movements/?product_id=$product_id")
after_orders=$(call sales-a GET "$(org)/orders/")
after_detail=$(call sales-a GET "$(org)/orders/$order_id/")
# 잔고 목록의 as_of는 응답을 읽은 서버 시각이라 요청마다 달라진다(이슈 #57). 그 필드만 빼고 비교한다.
without_as_of() { sed -E 's/"as_of": ?"[^"]*", ?//'; }
[ "$(without_as_of <<<"$after_balance")" = "$(without_as_of <<<"$balance")" ] || fail "시드 재실행이 잔고를 바꿨습니다."
[ "$after_movements" = "$movements" ] || fail "시드 재실행이 이력을 바꿨습니다."
[ "$after_orders" = "$orders" ] || fail "시드 재실행이 주문 목록을 바꿨습니다."
[ "$after_detail" = "$detail" ] || fail "시드 재실행이 주문 상세를 바꿨습니다."
# 시드가 만든 계정의 비밀번호도 그대로여서 다시 로그인된다.
login sales-a
finish

total=$(elapsed "$started" "$(ms)")
echo ""
echo "A7 통과: 단계별 시간"
for i in "${!stage_names[@]}"; do
  printf '  %-28s %8ss\n' "${stage_names[$i]}" "${stage_secs[$i]}"
done
echo "  ----"
printf '  %-28s %8ss  (1~5단계: DB 준비부터 시드까지, 이미지 빌드 제외)\n' "빈 프로젝트에서 사용 가능까지" "$ready_secs"
printf '  %-28s %8ss\n' "전체" "$total"
