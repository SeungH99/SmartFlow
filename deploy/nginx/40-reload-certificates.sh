#!/bin/sh
# nginx 이미지의 /docker-entrypoint.d에서 실행된다. certbot이 갱신한 인증서와 나중에 생긴 KH 인증서를 nginx가 읽도록
# 12시간마다 KH 설정을 다시 만들고(30-kh-server.sh) 설정을 다시 읽는다.
# 주기는 SMARTFLOW_CERT_RELOAD_INTERVAL로 바꾼다(sleep 인자. 시험에서만 쓴다).
interval=${SMARTFLOW_CERT_RELOAD_INTERVAL:-12h}
(
  while sleep "$interval"; do
    sh /docker-entrypoint.d/30-kh-server.sh || echo "KH 설정을 다시 만들지 못했다. 이전 설정으로 다시 읽는다." >&2
    nginx -s reload
  done
) &
