#!/bin/sh
# nginx 이미지의 /docker-entrypoint.d에서 실행된다. 이미지의 20-envsubst-on-templates.sh 뒤, 40-reload-certificates.sh 앞이다.
# KnowledgeHub(KH) 호스트의 서버 설정을 /etc/nginx/conf.d/kh.conf에 쓴다.
#   - SMARTFLOW_KH_HOST가 비어 있으면 kh.conf를 지우고 끝낸다(KH 없이 ERP만 있는 배포).
#   - 값이 있으면 80 블록은 항상 쓴다. KH 인증서(fullchain.pem과 privkey.pem)가 둘 다 있을 때만 443 블록을 쓴다.
#     인증서가 없으면 이유를 stderr에 남기고 443 블록 없이 진행한다.
# 템플릿은 /etc/nginx/templates 밖(/etc/nginx/kh-templates)에 둔다. 그 안에 두면 이미지의 치환 단계가
# 무조건 설정으로 바꿔서 조건을 걸 수 없다.
# KH 쪽 문제로 gateway가 뜨지 못하면 안 된다. 그래서 이 스크립트는 KH 설정이 잘못된 경우(호스트 이름 오류, 못 쓰는 인증서)에
# 오류를 stderr에 남기고 ERP만 받는 설정으로 0으로 끝난다.
#   - 호스트 이름이 잘못됐거나 SMARTFLOW_HOST와 같으면 kh.conf를 지우고 끝낸다(값이 비었을 때와 같다).
#   - 443 블록을 포함한 설정이 nginx -t를 통과하지 못하면(손상된 인증서, 키와 짝이 안 맞음) 80 블록만 다시 쓴다.
#   - 80 블록만으로도 nginx -t가 실패하면 KH 탓이 아니므로 설정을 그대로 두고 끝낸다(nginx가 자기 오류로 멈춘다).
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
# 잘못된 값이어도 gateway는 ERP만 받고 뜬다(.env 오타 하나로 ERP가 내려가면 안 된다).
case "$host" in
  *[!A-Za-z0-9.-]* | .* | *..*)
    rm -f "$conf"
    echo "$name: SMARTFLOW_KH_HOST가 호스트 이름이 아니다. KH 서버 블록 없이 ERP만 받는다: $host" >&2
    exit 0
    ;;
esac
if [ "$host" = "${SMARTFLOW_HOST:-}" ]; then
  rm -f "$conf"
  echo "$name: SMARTFLOW_KH_HOST가 SMARTFLOW_HOST와 같다. KH 서버 블록 없이 ERP만 받는다: $host" >&2
  exit 0
fi

export SMARTFLOW_KH_HOST="$host"
export SMARTFLOW_HSTS_SECONDS="${SMARTFLOW_HSTS_SECONDS:-0}"
variables='${SMARTFLOW_KH_HOST} ${SMARTFLOW_HSTS_SECONDS}'

# 임시 파일 이름은 실행마다 다르다. 12시간 주기와 docker exec가 겹쳐도 같은 파일에 함께 쓰지 않는다.
# 이름이 .conf로 끝나지 않아 nginx의 include(conf.d/*.conf)에 걸리지 않는다.
http_part=$(mktemp "$conf.XXXXXX")
full_part=$(mktemp "$conf.XXXXXX")
backup=$(mktemp "$conf.XXXXXX")
trap 'rm -f "$http_part" "$full_part" "$backup"' EXIT

live=/etc/letsencrypt/live/$host
envsubst "$variables" < "$template_dir/kh-http.conf.template" > "$http_part"
chmod 644 "$http_part" "$full_part" "$backup"

tls=없음
if [ -r "$live/fullchain.pem" ] && [ -r "$live/privkey.pem" ]; then
  cp "$http_part" "$full_part"
  echo >> "$full_part"
  envsubst "$variables" < "$template_dir/kh-https.conf.template" >> "$full_part"
  mv "$full_part" "$conf"
  if nginx_error=$(nginx -t -q 2>&1); then
    tls=있음
  else
    # 인증서나 키가 읽히지 않거나 서로 짝이 아니다. 80 블록만 둔다. 80 블록만으로도 실패하면 KH 탓이 아니므로 되돌린다.
    cp "$conf" "$backup"
    mv "$http_part" "$conf"
    if nginx -t -q > /dev/null 2>&1; then
      echo "$name: KH 인증서를 쓸 수 없어 443 서버 블록 없이 진행한다: $live" >&2
      printf '%s\n' "$nginx_error" >&2
    else
      mv "$backup" "$conf"
      echo "$name: nginx 설정 확인이 KH 설정과 관계없이 실패한다. KH 설정은 그대로 둔다:" >&2
      printf '%s\n' "$nginx_error" >&2
      tls=있음
    fi
  fi
else
  echo "$name: KH 인증서가 없어 443 서버 블록 없이 진행한다: $live/{fullchain,privkey}.pem" >&2
  mv "$http_part" "$conf"
fi
echo "$name: KH 서버 블록을 썼다: $host (443 블록: $tls)"
