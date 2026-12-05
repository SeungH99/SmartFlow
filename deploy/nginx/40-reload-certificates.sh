#!/bin/sh
# nginx 이미지의 /docker-entrypoint.d에서 실행된다. certbot이 갱신한 인증서를 nginx가 읽도록
# 12시간마다 설정을 다시 읽는다.
(while sleep 12h; do nginx -s reload; done) &
