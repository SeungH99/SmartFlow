#!/usr/bin/env bash
# deploy/backup-db.sh의 성공 경로와 실패 경로를 가짜 docker, aws, flock으로 확인한다.
#   bash deploy/tests/test_backup_db.sh
# 실제 컨테이너, S3, 네트워크는 쓰지 않는다. 가짜 명령은 호출을 calls 파일에 적는다.
set -euo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failures=0
bucket=backup-bucket-for-test

setup() {
  rm -rf "$work/app" "$work/bin" "$work/state" "$work/stub"
  mkdir -p "$work/app/deploy" "$work/bin" "$work/state" "$work/stub"
  cp "$repo/deploy/backup-db.sh" "$work/app/deploy/backup-db.sh" 2> /dev/null || true
  printf 'SMARTFLOW_STATE_DIR=%s\nSMARTFLOW_BACKUP_BUCKET=%s\n' "$work/state" "$bucket" > "$work/app/.env"
  : > "$work/stub/calls"
  touch "$work/stub/db_running"

  # 받은 인자 전체를 calls 파일에 적는다. ps는 DB 컨테이너가 있을 때만 ID를 돌려준다.
  # exec는 덤프 내용을 표준 출력으로 내고, pg_restore --file=/dev/null은 표준 입력을 restore_input에 저장한 뒤 restore_fails 파일이 있으면 잘린 덤프처럼 실패한다.
  cat > "$work/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB/calls"
case "$2" in
  ps)
    if [ -f "$STUB/db_running" ]; then echo db-container; fi ;;
  exec)
    if [ "$5" = pg_restore ]; then
      cat > "$STUB/restore_input"
      if [ -f "$STUB/restore_fails" ]; then
        echo "pg_restore: error: unexpected end of file" >&2
        exit 1
      fi
      echo "; Archive created"
      exit 0
    fi
    if [ -f "$STUB/dump_empty" ]; then exit 0; fi
    echo "pg_dump custom format data"
    [ ! -f "$STUB/dump_fails" ] ;;
esac
STUB

  # cp는 올린 파일의 내용과 경로를 stub에 남긴다. head-object는 올린 파일의 크기를 돌려주고 head_size 파일이 있으면 그 값을 쓴다.
  # 실패할 때의 오류 문구에는 실제 aws처럼 버킷 이름, 역할 ARN, 계정 ID를 넣는다(모두 가상 값).
  cat > "$work/bin/aws" <<'STUB'
#!/usr/bin/env bash
echo "aws $* region=${AWS_DEFAULT_REGION-unset}" >> "$STUB/calls"
case "$1 $2" in
  "s3 cp")
    if [ -f "$STUB/upload_fails" ]; then
      echo "An error occurred (AccessDenied) when calling the PutObject operation: User: arn:aws:sts::123456789012:assumed-role/test-role/i-0123456789abcdef0 is not authorized to perform: s3:PutObject on resource: \"arn:aws:s3:::${4#s3://}\" because no identity-based policy allows it" >&2
      exit 1
    fi
    echo "$3" > "$STUB/uploaded_from"
    cp "$3" "$STUB/uploaded" ;;
  "s3api head-object")
    if [ -f "$STUB/head_fails" ]; then
      echo "An error occurred (AccessDenied) when calling the HeadObject operation: User: arn:aws:sts::123456789012:assumed-role/test-role/i-0123456789abcdef0 is not authorized to perform: s3:GetObject on resource: \"arn:aws:s3:::$4/$6\" for account 123456789012 bucket $4" >&2
      exit 1
    fi
    if [ -f "$STUB/head_size" ]; then cat "$STUB/head_size"; else wc -c < "$STUB/uploaded" | tr -d ' '; fi ;;
esac
STUB

  # flock은 Windows의 Git Bash에 없다. 호출 인자만 locks 파일에 적고, flock_fails 파일이 있으면 시간 초과처럼 1로 끝난다.
  cat > "$work/bin/flock" <<'STUB'
#!/usr/bin/env bash
echo "flock $*" >> "$STUB/locks"
[ ! -f "$STUB/flock_fails" ]
STUB
  chmod +x "$work/bin/docker" "$work/bin/aws" "$work/bin/flock"
}

backup() {
  local code=0
  env -u AWS_DEFAULT_REGION "STUB=$work/stub" "PATH=$work/bin:$PATH" bash "$work/app/deploy/backup-db.sh" > "$work/output" 2>&1 || code=$?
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

# 종료 코드가 0이 아닌지만 확인한다.
check_failed() {
  local name=$1 code=$2
  if [ "$code" != 0 ]; then
    echo "통과: $name"
  else
    echo "실패: $name" >&2
    echo "  기대: 0이 아닌 종료 코드" >&2
    echo "  실제: 0" >&2
    failures=$((failures + 1))
  fi
}

calls() { tr '\n' ';' < "$work/stub/calls"; }
aws_calls() { grep -c '^aws ' "$work/stub/calls" || true; }
leftovers() { find "$work/state" -type f ! -name deploy.lock | wc -l | tr -d ' '; }
uploaded_key() { sed -n 's/^aws s3 cp [^ ]* s3:\/\/[^/]*\/\([^ ]*\) .*/\1/p' "$work/stub/calls"; }

# 성공
setup
check "성공: 종료 코드" "$(backup)" 0
key=$(uploaded_key)
check "성공: 객체 키는 erp/db/<UTC 시각>.dump" "$(printf '%s' "$key" | grep -cE '^erp/db/[0-9]{8}T[0-9]{6}Z\.dump$')" 1
check "성공: 올리기 대상 버킷" "$(grep -c "^aws s3 cp .* s3://$bucket/$key " "$work/stub/calls")" 1
check "성공: 올린 뒤 같은 키를 head-object로 확인" "$(grep -c "^aws s3api head-object --bucket $bucket --key $key " "$work/stub/calls")" 1
check "성공: 호출 순서와 인자(확인 → 덤프 → 전체 읽기 → 올리기 → 확인)" "$(calls | sed -E 's#s3://[^ ]*#s3://B/K#; s#--key [^ ]*#--key K#; s#cp [^ ]*#cp F#; s/ region=[^;]*//g')" "docker compose ps --quiet --status running db;docker compose exec -T db sh -c pg_dump --format=custom -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\";docker compose exec -T db pg_restore --file=/dev/null;aws s3 cp F s3://B/K --only-show-errors;aws s3api head-object --bucket $bucket --key K --query ContentLength --output text;"
check "성공: 덤프 전체 읽기 확인에 덤프 파일을 표준 입력으로 넘김" "$(cat "$work/stub/restore_input")" "pg_dump custom format data"
check "성공: 올린 파일은 덤프 내용 그대로" "$(cat "$work/stub/uploaded")" "pg_dump custom format data"
check "성공: 올린 파일은 상태 디렉터리 아래에 있었음" "$(case "$(cat "$work/stub/uploaded_from")" in "$work/state"/*) echo yes ;; *) echo no ;; esac)" yes
check "성공: 임시 파일을 남기지 않음" "$(leftovers)" 0
check "성공: 상태 디렉터리의 deploy.lock을 잠금" "$(cat "$work/stub/locks")" "flock -w 600 9"
check "성공: 출력에 객체 키와 크기" "$(grep -c "$key.*27" "$work/output")" 1
check "성공: 출력은 한 줄" "$(wc -l < "$work/output" | tr -d ' ')" 1
check "성공: 출력에 버킷 이름이 없음" "$(grep -c "$bucket" "$work/output" || true)" 0
check "성공: 리전 값이 없으면 AWS_DEFAULT_REGION을 건드리지 않음" "$(grep -c 'region=unset' "$work/stub/calls")" 2

# 리전
setup
printf 'SMARTFLOW_BACKUP_REGION=ap-southeast-2\n' >> "$work/app/.env"
check "리전 설정: 종료 코드" "$(backup)" 0
check "리전 설정: aws 호출에 AWS_DEFAULT_REGION 전달" "$(grep -c 'region=ap-southeast-2$' "$work/stub/calls")" 2

# 덤프 실패
setup
touch "$work/stub/dump_fails"
check_failed "덤프 실패: 0이 아닌 종료 코드" "$(backup)"
check "덤프 실패: 올리지 않음" "$(aws_calls)" 0
check "덤프 실패: 임시 파일을 남기지 않음" "$(leftovers)" 0

# 빈 덤프
setup
touch "$work/stub/dump_empty"
check_failed "빈 덤프: 0이 아닌 종료 코드" "$(backup)"
check "빈 덤프: 올리지 않음" "$(aws_calls)" 0
check "빈 덤프: 전체 읽기 확인까지 가지 않음" "$(grep -c pg_restore "$work/stub/calls" || true)" 0
check "빈 덤프: 임시 파일을 남기지 않음" "$(leftovers)" 0

# 잘린 덤프(크기는 0보다 크지만 pg_restore가 끝까지 읽지 못함)
setup
touch "$work/stub/restore_fails"
check_failed "잘린 덤프: 0이 아닌 종료 코드" "$(backup)"
check "잘린 덤프: 올리지 않음" "$(aws_calls)" 0
check "잘린 덤프: 임시 파일을 남기지 않음" "$(leftovers)" 0
check "잘린 덤프: pg_restore의 오류를 그대로 보여 줌" "$(grep -c 'pg_restore: error: unexpected end of file' "$work/output")" 1
check "잘린 덤프: 성공 줄을 출력하지 않음" "$(grep -c '백업 완료' "$work/output" || true)" 0

# 올리기 실패
setup
touch "$work/stub/upload_fails"
check_failed "올리기 실패: 0이 아닌 종료 코드" "$(backup)"
check "올리기 실패: 올린 뒤 확인을 하지 않음" "$(grep -c head-object "$work/stub/calls" || true)" 0
check "올리기 실패: 임시 파일을 남기지 않음" "$(leftovers)" 0
check "올리기 실패: 오류 출력에 버킷 이름이 없음" "$(grep -c "$bucket" "$work/output" || true)" 0
check "올리기 실패: 오류 출력에 ARN이 없음" "$(grep -c 'arn:aws' "$work/output" || true)" 0
check "올리기 실패: 오류 출력에 계정 ID가 없음" "$(grep -c '123456789012' "$work/output" || true)" 0
check "올리기 실패: 오류 코드와 연산 이름은 남김" "$(grep -c 'AccessDenied.*PutObject' "$work/output")" 1

# 올린 크기 불일치
setup
echo 1 > "$work/stub/head_size"
check_failed "크기 불일치: 0이 아닌 종료 코드" "$(backup)"
check "크기 불일치: 성공 줄을 출력하지 않음" "$(grep -c '백업 완료' "$work/output" || true)" 0
check "크기 불일치: 임시 파일을 남기지 않음" "$(leftovers)" 0

# head-object 실패
setup
touch "$work/stub/head_fails"
check_failed "확인 실패: 0이 아닌 종료 코드" "$(backup)"
check "확인 실패: 오류 출력에 버킷 이름이 없음" "$(grep -c "$bucket" "$work/output" || true)" 0
check "확인 실패: 오류 출력에 ARN이 없음" "$(grep -c 'arn:aws' "$work/output" || true)" 0
check "확인 실패: 오류 출력에 계정 ID가 없음" "$(grep -c '123456789012' "$work/output" || true)" 0
check "확인 실패: 오류 코드와 연산 이름은 남김" "$(grep -c 'AccessDenied.*HeadObject' "$work/output")" 1
check "확인 실패: 임시 파일을 남기지 않음" "$(leftovers)" 0

# 버킷 설정 없음
setup
printf 'SMARTFLOW_STATE_DIR=%s\n' "$work/state" > "$work/app/.env"
check_failed "버킷 설정 없음: 0이 아닌 종료 코드" "$(backup)"
check "버킷 설정 없음: 안내 문구" "$(grep -c 'SMARTFLOW_BACKUP_BUCKET' "$work/output")" 1
check "버킷 설정 없음: docker와 aws를 부르지 않음" "$(calls)" ""

# 상태 디렉터리 설정 없음
setup
printf 'SMARTFLOW_BACKUP_BUCKET=%s\n' "$bucket" > "$work/app/.env"
check_failed "상태 디렉터리 설정 없음: 0이 아닌 종료 코드" "$(backup)"
check "상태 디렉터리 설정 없음: docker와 aws를 부르지 않음" "$(calls)" ""

# DB 미실행
setup
rm "$work/stub/db_running"
check_failed "DB 미실행: 0이 아닌 종료 코드" "$(backup)"
check "DB 미실행: 덤프도 올리기도 하지 않음" "$(calls)" "docker compose ps --quiet --status running db;"
check "DB 미실행: 오류 문구" "$(grep -c 'DB' "$work/output")" 1

# 잠금 시간 초과
setup
touch "$work/stub/flock_fails"
check_failed "잠금 시간 초과: 0이 아닌 종료 코드" "$(backup)"
check "잠금 시간 초과: 아무것도 하지 않음" "$(calls)" ""

if [ "$failures" -gt 0 ]; then
  echo "backup-db.sh 테스트 실패: $failures건" >&2
  exit 1
fi
echo "backup-db.sh 테스트 통과"
