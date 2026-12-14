#!/bin/sh
# 백엔드 전체 테스트를 병렬 묶음과 직렬 묶음 둘로 나눠 돌리고, 묶음마다 junit 결과를 남긴다.
#
#   sh scripts/run_tests.sh [junit을 둘 디렉터리, 기본 /tmp]
#
# - 병렬 묶음: serial 마커가 없는 테스트를 pytest-xdist 워커 여럿이 나눠 돌린다(-m "not serial").
#   워커마다 테스트 DB를 따로 만든다(test_<이름>_gw0, gw1, ...).
# - 직렬 묶음: serial 마커가 붙은 테스트(시간 문턱을 단언하는 테스트)를 워커 없이 혼자 돌린다.
# 워커 수는 PYTEST_WORKERS로 바꾼다(기본 4). GitHub의 ubuntu-latest 러너가 4 vCPU이고 PostgreSQL도 같은
# 기계에서 돌아서, 4보다 늘려도 CPU만 더 다투고 빨라지지 않는다. 로컬에서는 코어가 더 많아도 같은 값으로
# 같은 조건을 재현한다.
#
# 한 묶음이 실패해도 다른 묶음은 끝까지 돌려 실패를 한 번에 보여 주고, 하나라도 실패하면 1로 끝난다.
# junit 두 파일은 scripts/render_evidence.py가 합쳐서 README 증거 표를 만든다.
set -u

dir=${1:-/tmp}
workers=${PYTEST_WORKERS:-4}
status=0

echo "== 병렬 묶음: pytest -n $workers -m 'not serial' =="
pytest -p no:cacheprovider -n "$workers" -m "not serial" --junitxml="$dir/evidence-parallel.xml" || status=1

echo "== 직렬 묶음: pytest -m serial =="
pytest -p no:cacheprovider -m serial --junitxml="$dir/evidence-serial.xml" || status=1

exit "$status"
