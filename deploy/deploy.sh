#!/usr/bin/env bash
# EC2에서 한 커밋을 배포한다. GitHub Actions가 SSM으로 실행한다(.github/workflows/deploy.yml).
#   deploy/deploy.sh <커밋 SHA>
# 순서: DB 스냅샷 → 코드와 이미지 받기 → 공용 네트워크 확인 → migrate와 기동 → smoke → LAST_GOOD 기록.
# 기동이나 smoke가 실패하면 LAST_GOOD 커밋으로 되돌리고 0이 아닌 코드로 끝난다.
# DB는 되돌리지 않는다. 그래서 마이그레이션은 직전 배포의 코드와 호환돼야 한다.
# 설정은 저장소 디렉터리의 .env에서 읽는다(deploy/README.md).
set -euo pipefail

# 스크립트 전체를 함수로 감싼다. 실행 중에 git checkout이 이 파일을 바꿔도 이미 읽은 내용으로 끝까지 간다.
main() {
  local sha=${1:?사용법: deploy/deploy.sh <커밋 SHA>}
  local app_dir
  app_dir=$(cd "$(dirname "$0")/.." && pwd)
  cd "$app_dir"

  # .env를 셸로 실행하지 않고 필요한 두 값만 읽는다. 나머지는 docker compose가 직접 읽는다.
  local state_dir host
  state_dir=$(setting SMARTFLOW_STATE_DIR)
  host=$(setting SMARTFLOW_HOST)
  [ -n "$state_dir" ] || { echo ".env에 SMARTFLOW_STATE_DIR를 설정하세요" >&2; return 1; }
  [ -n "$host" ] || { echo ".env에 SMARTFLOW_HOST를 설정하세요" >&2; return 1; }

  # 상태 디렉터리의 deploy.lock을 쥐고 끝까지 간다(프로세스가 끝나면 풀린다). 공개 데모 초기화(demo-reset.yml)가
  # 같은 파일을 flock으로 잠가서, 배포 중에는 초기화가 기다리고 초기화 중에는 배포가 기다린다.
  mkdir -p "$state_dir"
  exec 9> "$state_dir/deploy.lock"
  flock -w 600 9 || { echo "다른 작업(데모 초기화 등)이 deploy.lock을 10분 넘게 쥐고 있다. 배포를 시작하지 않는다." >&2; return 1; }

  local last_good_file=$state_dir/LAST_GOOD
  local last_good=""
  if [ -f "$last_good_file" ]; then last_good=$(cat "$last_good_file"); fi

  snapshot "$sha" "$state_dir"

  if release "$sha" && after_release && deploy/smoke.sh "$host"; then
    echo "$sha" > "$last_good_file"
    echo "배포 완료: $sha"
    # 실행 중인 컨테이너가 쓰지 않는 이전 이미지를 지운다. 디스크가 DB와 같은 볼륨이다.
    # 되돌릴 때는 이미지를 다시 받는다. 정리가 실패해도 배포는 성공이다.
    docker image prune --all --force > /dev/null || echo "이전 이미지 정리에 실패했다." >&2
    return 0
  fi

  echo "배포 실패: $sha" >&2
  if [ -z "$last_good" ] || [ "$last_good" = "$sha" ]; then
    echo "되돌릴 LAST_GOOD이 없다. 스택을 그대로 둔다." >&2
    return 1
  fi
  echo "LAST_GOOD으로 되돌린다: $last_good" >&2
  if release "$last_good" && deploy/smoke.sh "$host"; then
    echo "되돌리기 완료: $last_good" >&2
  else
    echo "되돌리기도 실패했다. 직접 확인이 필요하다." >&2
  fi
  return 1
}

# .env에서 이름=값 한 줄의 값을 읽는다.
setting() {
  sed -n "s/^$1=//p" .env | tail -n 1
}

# 배포 전 DB 스냅샷. DB가 아직 없는 첫 배포에서는 건너뛴다. 최근 5개만 남긴다.
snapshot() {
  local sha=$1 state_dir=$2
  if [ -z "$(docker compose ps --quiet --status running db)" ]; then
    echo "DB가 실행 중이 아니다. 스냅샷을 건너뛴다."
    return 0
  fi
  mkdir -p "$state_dir/snapshots"
  local file
  file=$state_dir/snapshots/$(date -u +%Y%m%dT%H%M%SZ)-before-$sha.dump
  # 임시 이름으로 받고 성공했을 때만 이름을 바꾼다. 실패한 덤프가 스냅샷 자리를 차지하지 않는다.
  if ! docker compose exec -T db sh -c 'pg_dump --format=custom -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$file.partial"; then
    rm -f "$file.partial"
    echo "DB 스냅샷에 실패했다. 배포를 시작하지 않는다." >&2
    return 1
  fi
  mv "$file.partial" "$file"
  echo "DB 스냅샷: $file"
  # shellcheck disable=SC2012
  ls -1t "$state_dir/snapshots"/*.dump | tail -n +6 | xargs -r rm --
}

# 한 커밋의 코드와 이미지로 스택을 올린다. migrate 서비스가 backend보다 먼저 실행된다.
release() {
  local sha=$1
  # if 조건 안에서 불린 함수는 set -e가 적용되지 않는다. 한 단계가 실패하면 멈추도록 &&로 잇는다.
  git fetch --quiet origin &&
    git checkout --quiet --detach "$sha" &&
    SMARTFLOW_TAG=$sha docker compose pull --quiet backend frontend &&
    ensure_edge_network &&
    SMARTFLOW_TAG=$sha docker compose up --detach --no-build --wait --wait-timeout 180
}

# gateway가 KnowledgeHub(KH)와 만나는 공용 외부 네트워크(compose.prod.yaml의 edge). 없으면 up이 실패하므로 만든다.
# 이름은 compose와 같은 우선순위(환경 변수, .env, 기본값)로 정한다. 지우거나 바꾸지 않고 없을 때만 만든다.
ensure_edge_network() {
  local name=${SMARTFLOW_EDGE_NETWORK:-}
  if [ -z "$name" ]; then name=$(setting SMARTFLOW_EDGE_NETWORK); fi
  name=${name:-portfolio-edge}
  docker network inspect "$name" > /dev/null 2>&1 && return 0
  # KH의 deploy.sh도 같은 이름을 같은 방식으로 만든다. 동시에 실행되면 create가 "already exists"로 실패하므로,
  # 실패했더라도 네트워크가 있으면 성공으로 본다. 없는데 만들지도 못했으면 실패한다(create의 오류 출력은 그대로 보인다).
  docker network create "$name" > /dev/null || docker network inspect "$name" > /dev/null 2>&1
}

# 새 커밋을 올린 뒤에만 실행한다(LAST_GOOD으로 되돌릴 때는 부르지 않는다. 옛 이미지에는 이 명령이 없을 수 있다).
# migrate가 끝나고 옛 backend가 내려가기 전에 옛 코드가 출고한 주문은 출고 건이 없다. up이 끝나면 옛 backend가 없으므로
# 여기서 출고 건 백필(inventory 0009와 같은 코드, 멱등)을 한 번 더 돌린다(2.0 계획 E2-11).
after_release() {
  docker compose exec -T backend python manage.py backfill_shipments
}

main "$@"
