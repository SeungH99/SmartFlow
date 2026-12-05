#!/usr/bin/env bash
# 로컬과 CI에서 운영 구성을 띄울 때 쓰는 자체 서명 인증서를 만든다. 실제 배포에는 쓰지 않는다.
#   deploy/dev-cert.sh <호스트> [상태 디렉터리]
# Let's Encrypt와 같은 경로(<상태 디렉터리>/letsencrypt/live/<호스트>/)에 쓴다.
set -euo pipefail

host=${1:?사용법: deploy/dev-cert.sh <호스트> [상태 디렉터리]}
state_dir=${2:-${SMARTFLOW_STATE_DIR:-deploy/.state}}
live_dir=$state_dir/letsencrypt/live/$host

mkdir -p "$live_dir" "$state_dir/acme"
# MSYS_NO_PATHCONV: Git Bash가 -subj 값을 Windows 경로로 바꾸지 않게 한다.
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 7 \
  -subj "/CN=$host" -addext "subjectAltName=DNS:$host" \
  -keyout "$live_dir/privkey.pem" -out "$live_dir/fullchain.pem" 2>/dev/null
echo "자체 서명 인증서: $live_dir/fullchain.pem"
