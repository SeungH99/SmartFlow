"""A9 성능 측정 도구. 운영 이미지(prod)에는 들어가지 않는다(Dockerfile의 prod 단계가 복사하지 않는다).

실행은 백엔드 컨테이너의 /app에서 `python -m perf.<이름>`이다. 사용법은 README "성능 측정 (A9)" 절을 본다.
"""
