#!/usr/bin/env bash
# ERP DB를 pg_dump(custom 형식)로 받아 S3에 올린다. GitHub Actions가 SSM으로 실행한다(.github/workflows/db-backup.yml).
#   deploy/backup-db.sh
# 순서: deploy.lock 잠금 → DB 실행 확인 → 덤프(임시 파일) → 크기 확인 → pg_restore로 덤프 전체 읽기 확인 → 업로드 → head-object로 올린 크기 확인.
# 전체 읽기 확인은 디스크가 차서 끝이 잘린 덤프를 거른다. 덤프 전체가 읽히는지만 보고 DB에 복원해 보지는 않는다.
# custom 형식은 목차가 앞에 있어서 pg_restore --list는 뒤가 잘린 덤프도 통과시킨다. 그래서 --file=/dev/null로 끝까지 읽는다.
# 객체 키는 erp/db/<UTC 시각>.dump다. 덤프나 업로드가 실패하면 0이 아닌 코드로 끝나고, 실패한 덤프는 올리지 않는다.
# 배포 전 스냅샷(deploy.sh)과 달리 DB가 실행 중이 아니면 건너뛰지 않고 실패한다. 백업이 조용히 빠지면 안 된다.
# 보관 기간(7일)은 이 스크립트가 아니라 버킷의 수명 주기 규칙이 지킨다. 이 스크립트는 지우지 않는다.
# 설정은 저장소 디렉터리의 .env에서 읽는다(deploy/README.md "DB 백업").
# 출력은 워크플로 로그에 남는다. 저장소가 공개라서 버킷 이름은 출력하지 않고 키와 크기만 적는다.
set -euo pipefail

# 임시 파일 경로. EXIT 트랩은 main이 끝난 뒤에 실행되므로 함수의 지역 변수가 아니라 전역으로 둔다.
tmp_file=""

cleanup() {
  if [ -n "$tmp_file" ]; then rm -f "$tmp_file" "$tmp_file.err"; fi
}

# 스크립트 전체를 함수로 감싼다. 실행 중에 git checkout이 이 파일을 바꿔도 이미 읽은 내용으로 끝까지 간다.
main() {
  local app_dir
  app_dir=$(cd "$(dirname "$0")/.." && pwd)
  cd "$app_dir"

  # .env를 셸로 실행하지 않고 필요한 값만 읽는다. 나머지는 docker compose가 직접 읽는다.
  [ -f .env ] || { echo "$app_dir/.env가 없다" >&2; return 1; }
  local state_dir bucket region
  state_dir=$(setting SMARTFLOW_STATE_DIR)
  bucket=$(setting SMARTFLOW_BACKUP_BUCKET)
  region=$(setting SMARTFLOW_BACKUP_REGION)
  [ -n "$state_dir" ] || { echo ".env에 SMARTFLOW_STATE_DIR를 설정하세요" >&2; return 1; }
  [ -n "$bucket" ] || { echo ".env에 SMARTFLOW_BACKUP_BUCKET을 설정하세요(스택 출력 BackupBucketName, deploy/README.md \"DB 백업\")" >&2; return 1; }
  if [ -n "$region" ]; then export AWS_DEFAULT_REGION=$region; fi

  # deploy.sh와 같은 deploy.lock을 쥐고 끝까지 간다(프로세스가 끝나면 풀린다). 배포와 데모 초기화가 도는 동안에는 기다린다.
  mkdir -p "$state_dir"
  exec 9> "$state_dir/deploy.lock"
  flock -w 600 9 || { echo "다른 작업(배포, 데모 초기화 등)이 deploy.lock을 10분 넘게 쥐고 있다. 백업을 시작하지 않는다." >&2; return 1; }

  if [ -z "$(docker compose ps --quiet --status running db)" ]; then
    echo "DB 컨테이너가 실행 중이 아니다. 백업을 하지 않는다." >&2
    return 1
  fi

  # 상태 디렉터리 아래에 임시 파일을 만든다(루트 볼륨, 0600). 성공하든 실패하든 끝날 때 지운다.
  tmp_file=$(mktemp "$state_dir/backup-db.XXXXXX")
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM

  if ! docker compose exec -T db sh -c 'pg_dump --format=custom -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$tmp_file"; then
    echo "pg_dump에 실패했다. 올리지 않는다." >&2
    return 1
  fi
  local size
  size=$(wc -c < "$tmp_file" | tr -d ' ')
  if [ "$size" -le 0 ]; then
    echo "덤프가 비어 있다. 올리지 않는다." >&2
    return 1
  fi
  # 아카이브 전체를 읽어 SQL로 바꾼 결과를 버린다(DB에는 쓰지 않는다). 끝이 잘린 덤프는 여기서 실패한다. pg_restore의 표준 오류는 그대로 보여 준다.
  if ! docker compose exec -T db pg_restore --file=/dev/null < "$tmp_file" > /dev/null; then
    echo "덤프를 끝까지 읽지 못했다. 올리지 않는다." >&2
    return 1
  fi

  local key
  key=erp/db/$(date -u +%Y%m%dT%H%M%SZ).dump
  aws_masked s3 cp "$tmp_file" "s3://$bucket/$key" --only-show-errors > /dev/null ||
    { echo "S3 업로드에 실패했다: $key" >&2; return 1; }

  # 올린 객체의 크기가 로컬 파일과 같은지 확인한다.
  local remote_size
  remote_size=$(aws_masked s3api head-object --bucket "$bucket" --key "$key" --query ContentLength --output text) ||
    { echo "업로드한 객체를 확인하지 못했다: $key" >&2; return 1; }
  if [ "$remote_size" != "$size" ]; then
    echo "업로드한 객체의 크기가 다르다: $key (로컬 $size, S3 $remote_size)" >&2
    return 1
  fi

  echo "백업 완료: $key ($size 바이트)"
}

# .env에서 이름=값 한 줄의 값을 읽는다.
setting() {
  sed -n "s/^$1=//p" .env | tail -n 1
}

# aws를 실행해 표준 출력만 돌려준다. 실패하면 표준 오류를 보여 주되 버킷 이름, ARN, 계정 ID는 가린다(워크플로 로그가 공개다).
# AccessDenied 메시지에는 호출한 역할의 ARN(계정 ID와 인스턴스 ID 포함)이 들어간다. 오류 코드와 연산 이름은 원인을 알 수 있게 남긴다.
aws_masked() {
  local code=0
  aws "$@" 2> "$tmp_file.err" || code=$?
  if [ "$code" -ne 0 ]; then
    local message
    message=$(cat "$tmp_file.err")
    message=${message//"$bucket"/<버킷>}
    printf '%s\n' "$message" | sed -E "s/arn:aws[^[:space:]\"']*/<ARN>/g; s/[0-9]{12}/<계정>/g" >&2
  fi
  return "$code"
}

main "$@"
