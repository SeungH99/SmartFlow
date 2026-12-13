#!/usr/bin/env bash
# deploy/deploy.sh의 순서와 되돌리기를 가짜 docker, git, smoke로 확인한다.
#   bash deploy/tests/test_deploy.sh
# 실제 컨테이너나 네트워크는 쓰지 않는다. 가짜 명령은 호출을 calls 파일에 적는다.
set -euo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failures=0

setup() {
  rm -rf "$work/app" "$work/bin" "$work/state" "$work/stub"
  mkdir -p "$work/app/deploy" "$work/bin" "$work/state" "$work/stub"
  cp "$repo/deploy/deploy.sh" "$work/app/deploy/deploy.sh"
  printf 'SMARTFLOW_STATE_DIR=%s\nSMARTFLOW_HOST=erp.demo.example\n' "$work/state" > "$work/app/.env"
  : > "$work/stub/calls"

  cat > "$work/app/deploy/smoke.sh" <<'STUB'
#!/usr/bin/env bash
sha=$(cat "$STUB/current")
echo "smoke $sha $1" >> "$STUB/calls"
! grep -qx "$sha" "$STUB/smoke_fails" 2>/dev/null
STUB

  cat > "$work/bin/git" <<'STUB'
#!/usr/bin/env bash
case "$1" in
  fetch) ;;
  checkout) echo "${@: -1}" > "$STUB/current" ;;
esac
STUB

  cat > "$work/bin/docker" <<'STUB'
#!/usr/bin/env bash
case "$2" in
  ps) if [ -f "$STUB/db_running" ]; then echo db-container; fi ;;
  exec)
    if [ "$4" = backend ]; then
      echo "backfill $(cat "$STUB/current")" >> "$STUB/calls"
      ! grep -qx "$(cat "$STUB/current")" "$STUB/backfill_fails" 2>/dev/null
    else
      echo "dump for $(cat "$STUB/current" 2>/dev/null)"
      [ ! -f "$STUB/dump_fails" ]
    fi ;;
  prune) echo "prune" >> "$STUB/calls" ;;
  pull)
    echo "pull $SMARTFLOW_TAG" >> "$STUB/calls"
    ! grep -qx "$SMARTFLOW_TAG" "$STUB/pull_fails" 2>/dev/null ;;
  up) echo "up $SMARTFLOW_TAG" >> "$STUB/calls" ;;
esac
STUB
  # flock은 Windows의 Git Bash에 없다. 호출 인자만 locks 파일에 적고, flock_fails 파일이 있으면 시간 초과처럼 1로 끝난다.
  cat > "$work/bin/flock" <<'STUB'
#!/usr/bin/env bash
echo "flock $*" >> "$STUB/locks"
[ ! -f "$STUB/flock_fails" ]
STUB
  chmod +x "$work/app/deploy/smoke.sh" "$work/bin/git" "$work/bin/docker" "$work/bin/flock"
}

deploy() {
  local code=0
  STUB=$work/stub PATH=$work/bin:$PATH bash "$work/app/deploy/deploy.sh" "$1" > "$work/output" 2>&1 || code=$?
  echo "$code"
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

calls() { tr '\n' ';' < "$work/stub/calls"; }
last_good() { cat "$work/state/LAST_GOOD" 2>/dev/null || echo none; }

setup
check "첫 배포: 종료 코드" "$(deploy aaa)" 0
check "첫 배포: 받기 → 기동 → 백필 → smoke 순서" "$(calls)" "pull aaa;up aaa;backfill aaa;smoke aaa erp.demo.example;prune;"
check "첫 배포: LAST_GOOD 기록" "$(last_good)" aaa
check "첫 배포: 상태 디렉터리의 deploy.lock을 잠금" "$(cat "$work/stub/locks")" "flock -w 600 9"
check "첫 배포: 잠금 파일이 상태 디렉터리에 있음" "$(test -f "$work/state/deploy.lock" && echo yes || echo no)" yes
check "첫 배포: DB가 없으면 스냅샷 없음" "$(ls "$work/state/snapshots" 2>/dev/null | wc -l | tr -d ' ')" 0

touch "$work/stub/db_running"
: > "$work/stub/calls"
check "다음 배포: 종료 코드" "$(deploy bbb)" 0
check "다음 배포: LAST_GOOD 갱신" "$(last_good)" bbb
check "다음 배포: 배포 전 스냅샷 1개" "$(ls "$work/state/snapshots" | grep -c -- '-before-bbb.dump$')" 1
check "다음 배포: 스냅샷은 이전 커밋의 DB" "$(cat "$work/state/snapshots"/*-before-bbb.dump)" "dump for aaa"

echo ccc > "$work/stub/smoke_fails"
: > "$work/stub/calls"
check "smoke 실패: 0이 아닌 종료 코드" "$(deploy ccc)" 1
check "smoke 실패: LAST_GOOD으로 다시 기동" "$(calls)" "pull ccc;up ccc;backfill ccc;smoke ccc erp.demo.example;pull bbb;up bbb;smoke bbb erp.demo.example;"
check "smoke 실패: LAST_GOOD 유지" "$(last_good)" bbb
check "smoke 실패: 코드도 LAST_GOOD으로" "$(cat "$work/stub/current")" bbb

echo ddd > "$work/stub/pull_fails"
: > "$work/stub/calls"
check "이미지 받기 실패: 0이 아닌 종료 코드" "$(deploy ddd)" 1
check "이미지 받기 실패: 새 커밋을 기동하지 않고 되돌림" "$(calls)" "pull ddd;pull bbb;up bbb;smoke bbb erp.demo.example;"
check "이미지 받기 실패: LAST_GOOD 유지" "$(last_good)" bbb

echo fff > "$work/stub/backfill_fails"
: > "$work/stub/calls"
check "백필 실패: 0이 아닌 종료 코드" "$(deploy fff)" 1
check "백필 실패: smoke 없이 LAST_GOOD으로 되돌리고 되돌릴 때는 백필하지 않음" "$(calls)" "pull fff;up fff;backfill fff;pull bbb;up bbb;smoke bbb erp.demo.example;"
check "백필 실패: LAST_GOOD 유지" "$(last_good)" bbb

for n in 1 2 3 4 5 6; do touch -d "2026-01-0$n" "$work/state/snapshots/2026010${n}T000000Z-before-old$n.dump"; done
rm -f "$work/stub/pull_fails"
check "스냅샷 정리: 종료 코드" "$(deploy eee)" 0
check "스냅샷 정리: 최근 5개만 남김" "$(ls "$work/state/snapshots" | wc -l | tr -d ' ')" 5

setup
echo aaa > "$work/stub/smoke_fails"
check "첫 배포 실패: 0이 아닌 종료 코드" "$(deploy aaa)" 1
check "첫 배포 실패: 되돌릴 곳이 없어 다시 기동하지 않음" "$(calls)" "pull aaa;up aaa;backfill aaa;smoke aaa erp.demo.example;"
check "첫 배포 실패: LAST_GOOD 없음" "$(last_good)" none

setup
check "스냅샷 실패 준비: 첫 배포" "$(deploy aaa)" 0
touch "$work/stub/db_running" "$work/stub/dump_fails"
: > "$work/stub/calls"
check "스냅샷 실패: 0이 아닌 종료 코드" "$(deploy bbb)" 1
check "스냅샷 실패: 배포를 시작하지 않음" "$(calls)" ""
check "스냅샷 실패: 실패한 덤프 파일을 남기지 않음" "$(ls "$work/state/snapshots" | wc -l | tr -d ' ')" 0
check "스냅샷 실패: LAST_GOOD 유지" "$(last_good)" aaa

setup
touch "$work/stub/flock_fails"
check "잠금 시간 초과: 0이 아닌 종료 코드" "$(deploy aaa)" 1
check "잠금 시간 초과: 아무것도 하지 않음" "$(calls)" ""
check "잠금 시간 초과: LAST_GOOD 없음" "$(last_good)" none

# nginx 본문 한도: 엑셀 가져오기의 2MB 파일이 통과해야 한다(계획 E2-16). location /api/v1/ 블록 안에만 3m이 있고 화면 경로에는 없다.
api_block() { awk '/location \/api\/v1\/ \{/{on=1} on{print} on&&/\}/{exit}' "$1"; }
screen_block() { awk '/location \/ \{/{on=1} on{print} on&&/\}/{exit}' "$1"; }
for conf in deploy/nginx/default.conf deploy/nginx/prod.conf.template; do
  check "nginx 본문 한도($conf): /api/v1/에 3m" "$(api_block "$repo/$conf" | grep -c '^[[:space:]]*client_max_body_size 3m;$')" 1
  check "nginx 본문 한도($conf): 화면 경로에는 없음" "$(screen_block "$repo/$conf" | grep -c 'client_max_body_size')" 0
  check "nginx 본문 한도($conf): 파일에 한 곳뿐" "$(grep -c '^[[:space:]]*client_max_body_size' "$repo/$conf")" 1
done

if [ "$failures" -gt 0 ]; then
  echo "deploy.sh 테스트 실패: $failures건" >&2
  exit 1
fi
echo "deploy.sh 테스트 통과"
