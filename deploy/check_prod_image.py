"""운영 백엔드 컨테이너가 운영 조건을 지키는지 확인한다.

컨테이너 안에서 실행한다. 스크립트는 운영 이미지에 들어 있지 않으므로 표준 입력으로 넘긴다.

    docker compose -f compose.yaml -f compose.prod.yaml exec -T backend python - < deploy/check_prod_image.py
"""

import importlib.util
import os
from pathlib import Path

failures = []
if os.getuid() == 0:
    failures.append("root로 실행 중입니다.")
if b"gunicorn" not in Path("/proc/1/cmdline").read_bytes():
    failures.append("컨테이너의 첫 프로세스가 gunicorn이 아닙니다.")
if importlib.util.find_spec("pytest") is not None:
    failures.append("pytest가 설치돼 있습니다.")
if Path("tests").exists():
    failures.append("테스트 코드가 들어 있습니다.")

if failures:
    raise SystemExit("\n".join(failures))
print("운영 이미지 확인 통과: root 아님, gunicorn 실행, pytest와 테스트 코드 없음")
