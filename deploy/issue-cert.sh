#!/usr/bin/env bash
# EC2에서 첫 Let's Encrypt 인증서를 받는다.
#   deploy/issue-cert.sh [--webroot] <호스트> [알림 메일]
# 기본 방식(standalone)은 게이트웨이를 띄우기 전에 한 번만 실행한다. 80 포트를 잠시 직접 쓰므로 게이트웨이가 떠 있으면 실패한다.
# --webroot는 게이트웨이가 떠 있는 상태에서 받는다. 게이트웨이가 80 포트의 /.well-known/acme-challenge/를 상태 디렉터리의
# acme 폴더에서 내주므로 certbot이 그 폴더에 확인 파일을 쓴다. 발급되면 게이트웨이 컨테이너에서 KH 설정을 다시 만들고
# nginx -t 뒤에 reload한다(KnowledgeHub 호스트의 인증서를 나중에 받을 때 쓴다). 게이트웨이를 못 찾거나 reload가 실패하면
# 직접 실행할 명령을 출력하고 1로 끝난다. 인증서는 이미 발급된 뒤다.
# 이후 갱신은 certbot 서비스가 한다.
# 메일을 주지 않으면 만료 알림 없이 등록한다(만료는 매일 점검 워크플로가 확인한다).
set -euo pipefail

mode=standalone
if [ "${1:-}" = "--webroot" ]; then
  mode=webroot
  shift
fi
host=${1:?사용법: deploy/issue-cert.sh [--webroot] <호스트> [알림 메일]}
email=${2:-}
state_dir=${SMARTFLOW_STATE_DIR:?SMARTFLOW_STATE_DIR를 설정하세요}
certbot_image=certbot/certbot:v5.10.0

mkdir -p "$state_dir/letsencrypt" "$state_dir/acme"
if [ -n "$email" ]; then
  account=(--email "$email" --no-eff-email)
else
  account=(--register-unsafely-without-email)
fi

if [ "$mode" = standalone ]; then
  docker run --rm --publish 80:80 \
    --volume "$state_dir/letsencrypt:/etc/letsencrypt" \
    "$certbot_image" certonly --standalone --non-interactive --agree-tos \
    "${account[@]}" --domain "$host"
  exit 0
fi

docker run --rm \
  --volume "$state_dir/letsencrypt:/etc/letsencrypt" \
  --volume "$state_dir/acme:/var/www/certbot" \
  "$certbot_image" certonly --webroot --webroot-path /var/www/certbot --non-interactive --agree-tos \
  "${account[@]}" --domain "$host"

# 게이트웨이가 새 인증서를 읽게 한다. compose 프로젝트는 저장소 디렉터리의 .env로 정해진다.
cd "$(dirname "$0")/.."
gateway=$(docker compose ps --quiet --status running gateway 2> /dev/null || true)
if [ -n "$gateway" ] &&
  docker exec "$gateway" sh /docker-entrypoint.d/30-kh-server.sh &&
  docker exec "$gateway" nginx -t &&
  docker exec "$gateway" nginx -s reload; then
  echo "인증서를 받았고 게이트웨이가 설정을 다시 읽었다: $host"
  exit 0
fi

echo "인증서는 받았지만 게이트웨이가 설정을 다시 읽지 못했다. 게이트웨이에서 직접 실행한다:" >&2
echo "  sudo docker exec \$(sudo docker ps -qf name=gateway) sh -c 'sh /docker-entrypoint.d/30-kh-server.sh && nginx -t && nginx -s reload'" >&2
exit 1
