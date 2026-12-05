#!/usr/bin/env bash
# EC2에서 첫 Let's Encrypt 인증서를 받는다. 게이트웨이를 띄우기 전에 한 번만 실행한다.
#   deploy/issue-cert.sh <호스트> [알림 메일]
# 80 포트를 잠시 직접 쓰므로 게이트웨이가 떠 있으면 실패한다. 이후 갱신은 certbot 서비스가 한다.
# 메일을 주지 않으면 만료 알림 없이 등록한다(만료는 매일 점검 워크플로가 확인한다).
set -euo pipefail

host=${1:?사용법: deploy/issue-cert.sh <호스트> [알림 메일]}
email=${2:-}
state_dir=${SMARTFLOW_STATE_DIR:?SMARTFLOW_STATE_DIR를 설정하세요}

mkdir -p "$state_dir/letsencrypt" "$state_dir/acme"
if [ -n "$email" ]; then
  account=(--email "$email" --no-eff-email)
else
  account=(--register-unsafely-without-email)
fi

docker run --rm --publish 80:80 \
  --volume "$state_dir/letsencrypt:/etc/letsencrypt" \
  certbot/certbot:v5.10.0 certonly --standalone --non-interactive --agree-tos \
  "${account[@]}" --domain "$host"
