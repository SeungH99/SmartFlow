#!/usr/bin/env bash
# A9 성능 측정: 별도 Compose 프로젝트에 1만 SKU 가상 데이터를 만들고, 핵심 목록의 웜 p50/p95와 요청당 쿼리 수,
# 같은 SKU 10건 동시 확정의 잠금 대기, 지연, 실패율을 잰다.
#
#   bash scripts/a9-perf.sh
#
# 개발자의 기본 스택(프로젝트 smartflow-erp, 포트 3000)과 데이터는 건드리지 않는다.
# 별도 프로젝트 이름(기본 smartflow-a9)과 포트(기본 3200)를 쓰고 `down -v`도 그 프로젝트의 볼륨에만 적용한다.
# 단계: 1 정리와 빌드, 2 스택 올리기(DB, 마이그레이션, API, 프런트엔드, 게이트웨이), 3 데이터 생성(perf.seed_perf),
#       4 백엔드 재시작(첫 배치를 차가운 상태로 재기 위해), 5 목록 측정(perf.measure, 게이트웨이 경유), 6 경합 시험(perf.contention).
#
# 환경 변수(모두 선택):
#   A9_PROJECT  Compose 프로젝트 이름. 기본 smartflow-a9. 기본 스택 이름(smartflow-erp)은 거부한다.
#   A9_PORT     게이트웨이 포트. 기본 3200.
#   A9_REPS     웜 구간 반복 횟수(1회 = 100요청). 기본 5.
#   A9_ROUNDS   경합 시험 라운드 수(시나리오마다). 기본 20.
#   A9_SKUS, A9_ORDERS  데이터 크기. 기본 10000, 6000.
#   A9_KEEP=1   끝난 뒤 스택을 내리지 않고 남겨 둔다.
#   A9_WAIT     단계별 대기 한도(초). 기본 300.
#   DEMO_PASSWORD  없으면 .env, 없으면 .env.example의 값을 쓴다(측정 계정 perf-admin의 비밀번호로도 쓴다).
set -euo pipefail

cd "$(dirname "$0")/.."

# 개발자 셸에 남은 Compose 설정이 섞이지 않게 한다.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES

PROJECT=${A9_PROJECT:-smartflow-a9}
PORT=${A9_PORT:-3200}
WAIT=${A9_WAIT:-300}
REPS=${A9_REPS:-5}
ROUNDS=${A9_ROUNDS:-20}
SKUS=${A9_SKUS:-10000}
ORDERS=${A9_ORDERS:-6000}

if [ "$PROJECT" = "smartflow-erp" ]; then
  echo "A9 중단: 기본 스택(smartflow-erp)은 지우지 않습니다. A9_PROJECT를 다른 이름으로 지정하세요." >&2
  exit 2
fi

if [ -f .env ]; then env_file=.env; else env_file=.env.example; fi
export SMARTFLOW_PORT=$PORT
export COMPOSE_PROJECT_NAME=$PROJECT
dc() { docker compose -p "$PROJECT" -f compose.yaml --env-file "$env_file" "$@"; }

password=${DEMO_PASSWORD:-$(sed -n 's/^DEMO_PASSWORD=//p' "$env_file" | tail -n 1 | tr -d '\r')}
[ -n "$password" ] || { echo "A9 중단: DEMO_PASSWORD가 비어 있습니다." >&2; exit 2; }
export DEMO_PASSWORD=$password

stage="준비"
work=$(mktemp -d)
begin() { stage=$1; echo "[$stage] 시작"; }

teardown() {
  if [ "${A9_KEEP:-0}" = "1" ]; then
    echo "A9_KEEP=1: 프로젝트 $PROJECT 를 남겨 둡니다. 지우려면 docker compose -p $PROJECT down -v"
  else
    dc down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
}

on_exit() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    echo "" >&2
    echo "A9 실패: 단계 '$stage'에서 멈췄습니다. (프로젝트 $PROJECT, 포트 $PORT)" >&2
    dc ps -a >&2 || true
    dc logs --tail 40 backend >&2 || true
  fi
  rm -rf "$work"
  teardown
  exit "$code"
}
trap on_exit EXIT

# 진행 출력은 임시 파일에 모으고, 실패했을 때만 끝부분을 보여 준다(a7-onboarding.sh와 같다).
quiet() {
  "$@" >"$work/step.log" 2>&1 || { tail -n 20 "$work/step.log" >&2; return 1; }
}

# 백엔드 컨테이너 안에서 파이썬 모듈을 실행한다. 비밀번호는 환경 변수로만 넘긴다.
run_py() { dc exec -T -e DEMO_PASSWORD "$@"; }

begin "1. 정리와 빌드"
dc down --volumes --remove-orphans >/dev/null 2>&1 || true
quiet dc build backend

begin "2. 스택 올리기"
quiet dc up --detach --wait --wait-timeout "$WAIT" backend gateway

echo "## 측정 환경"
echo "Docker: $(docker info --format 'CPU {{.NCPU}}개, 메모리 {{.MemTotal}} bytes, {{.OperatingSystem}}, 커널 {{.KernelVersion}}')"
echo "호스트: $(uname -srm 2>/dev/null || true)"
if command -v powershell.exe >/dev/null 2>&1; then
  powershell.exe -NoProfile -Command "[Console]::OutputEncoding = [Text.Encoding]::UTF8; \$c = Get-CimInstance Win32_Processor | Select-Object -First 1; \$m = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory; \$o = Get-CimInstance Win32_OperatingSystem; 'CPU: ' + \$c.Name.Trim() + ' (' + \$c.NumberOfCores + '코어 ' + \$c.NumberOfLogicalProcessors + '스레드), RAM ' + [math]::Round(\$m/1GB,1) + ' GiB, ' + \$o.Caption + ' ' + \$o.Version" | tr -d '\r' || true
fi

begin "3. 데이터 생성(perf.seed_perf)"
first=$(run_py backend python -m perf.seed_perf --skus "$SKUS" --orders "$ORDERS" | tee /dev/stderr | grep -E '행,|원장 유형별|주문 상태별' | sed 's/, [0-9]* [kMG]*B$//; s/, [0-9.]* [a-zA-Z]*$//')
echo "[3. 데이터 생성] 같은 명령을 한 번 더 실행해 재실행 결과가 같은지 확인합니다."
second=$(run_py backend python -m perf.seed_perf --skus "$SKUS" --orders "$ORDERS" | grep -E '행,|원장 유형별|주문 상태별' | sed 's/, [0-9]* [kMG]*B$//; s/, [0-9.]* [a-zA-Z]*$//')
[ "$first" = "$second" ] || { echo "A9 실패: 재실행 결과의 행 수가 달라졌습니다." >&2; echo "$first" >&2; echo "$second" >&2; exit 1; }
echo "재실행 결과 같음(행 수, 원장 유형별, 주문 상태별)."

begin "4. 백엔드 재시작(첫 배치를 차가운 상태로)"
quiet dc restart backend
quiet dc up --detach --wait --wait-timeout "$WAIT" backend gateway

begin "5. 목록 측정(perf.measure, 게이트웨이 경유)"
run_py backend python -m perf.measure --base http://gateway:80 --host-header localhost --reps "$REPS" --explain

begin "6. 경합 시험(perf.contention, 백엔드 직접)"
run_py backend python -m perf.contention --base http://backend:8000 --host-header backend --rounds "$ROUNDS"

stage="끝"
echo "A9 완료"
