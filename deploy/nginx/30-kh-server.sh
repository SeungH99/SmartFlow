#!/bin/sh
# nginx 이미지의 /docker-entrypoint.d에서 실행된다. 이미지의 20-envsubst-on-templates.sh 뒤, 40-reload-certificates.sh 앞이다.
# KnowledgeHub(KH) 호스트의 서버 설정을 /etc/nginx/conf.d/kh.conf에 쓴다.
#   - SMARTFLOW_KH_HOST가 비어 있으면 kh.conf를 지우고 끝낸다(KH 없이 ERP만 있는 배포).
#   - 값이 있으면 80 블록은 항상 쓴다. KH 인증서(fullchain.pem과 privkey.pem)가 둘 다 있을 때만 443 블록을 쓴다.
#     인증서가 없으면 이유를 stderr에 남기고 443 블록 없이 진행한다.
# 템플릿은 /etc/nginx/templates 밖(/etc/nginx/kh-templates)에 둔다. 그 안에 두면 이미지의 치환 단계가
# 무조건 설정으로 바꿔서 조건을 걸 수 없다.
# 실행 중인 컨테이너에서 다시 실행해도 된다. 인증서를 받은 뒤 이 스크립트를 다시 돌리고 nginx -s reload 하면 443 블록이 켜진다.
#   docker exec <gateway> sh /docker-entrypoint.d/30-kh-server.sh && docker exec <gateway> nginx -t && docker exec <gateway> nginx -s reload
set -eu

name=30-kh-server.sh
template_dir=/etc/nginx/kh-templates
conf=/etc/nginx/conf.d/kh.conf
host=${SMARTFLOW_KH_HOST:-}

if [ -z "$host" ]; then
  rm -f "$conf"
  echo "$name: SMARTFLOW_KH_HOST가 비어 있어 KH 서버 블록을 쓰지 않는다."
  exit 0
fi

# 호스트 이름은 설정 파일과 인증서 경로에 들어간다. 호스트 이름에 쓸 수 있는 글자만 받는다.
case "$host" in
  *[!A-Za-z0-9.-]* | .* | *..*)
    echo "$name: SMARTFLOW_KH_HOST가 호스트 이름이 아니다: $host" >&2
    exit 1
    ;;
esac
if [ "$host" = "${SMARTFLOW_HOST:-}" ]; then
  echo "$name: SMARTFLOW_KH_HOST가 SMARTFLOW_HOST와 같다: $host" >&2
  exit 1
fi

export SMARTFLOW_KH_HOST="$host"
export SMARTFLOW_HSTS_SECONDS="${SMARTFLOW_HSTS_SECONDS:-0}"
variables='${SMARTFLOW_KH_HOST} ${SMARTFLOW_HSTS_SECONDS}'

live=/etc/letsencrypt/live/$host
tmp=$conf.new
envsubst "$variables" < "$template_dir/kh-http.conf.template" > "$tmp"
if [ -r "$live/fullchain.pem" ] && [ -r "$live/privkey.pem" ]; then
  echo >> "$tmp"
  envsubst "$variables" < "$template_dir/kh-https.conf.template" >> "$tmp"
  tls=있음
else
  echo "$name: KH 인증서가 없어 443 서버 블록 없이 진행한다: $live/{fullchain,privkey}.pem" >&2
  tls=없음
fi
mv "$tmp" "$conf"
echo "$name: KH 서버 블록을 썼다: $host (443 블록: $tls)"
