#!/bin/sh
# nc -lk -p 9000 -e sh /sse-handler.sh 로 실행되는 느린 응답 대역. 요청 헤더를 읽고 첫 조각을 보낸 뒤
# 2초 뒤 둘째 조각을 보낸다. 연결을 닫아 본문 끝을 알린다.
cr=$(printf '\r')
while IFS= read -r line; do
  [ -z "$line" ] || [ "$line" = "$cr" ] && break
done
printf 'HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\n'
printf 'data: one\n\n'
sleep 2
printf 'data: two\n\n'
