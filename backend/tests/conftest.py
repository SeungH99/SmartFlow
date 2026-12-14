import pytest


def run_group(item):
    """pytest-django가 테스트를 돌리는 순서를 가르는 묶음: 0은 트랜잭션 롤백 테스트, 1은 transaction=True 테스트, 2는 DB를 안 쓰는 테스트.

    pytest-django는 이 순서로 테스트를 다시 늘어놓는다(plugin.py의 get_order_number와 같은 규칙).
    README 증거 표의 같은 ID 안의 순서가 이 실행 순서를 따라 왔으므로, 병렬 실행이 junit 순서를 섞어도 표가 같도록
    증거에 이 묶음을 함께 남겨 render_evidence.py가 정렬 기준으로 쓴다.
    """
    marker = item.get_closest_marker("django_db")
    fixtures = getattr(item, "fixturenames", [])
    transactional = bool(marker and (marker.kwargs.get("transaction") or marker.kwargs.get("reset_sequences")))
    transactional = transactional or "transactional_db" in fixtures or "live_server" in fixtures
    if transactional:
        return 1
    return 0 if marker or "db" in fixtures else 2


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(items):
    # 위 규칙이 pytest-django의 실제 순서와 어긋나면(플러그인을 올리다 규칙이 바뀐 경우) 증거 표의 순서가 달라지므로 바로 멈춘다.
    groups = [run_group(item) for item in items]
    assert groups == sorted(groups), "tests/conftest.py의 run_group이 pytest-django의 실행 순서와 다릅니다."


@pytest.fixture
def evidence(record_property, request):
    """README 증거 표에 한 줄을 남긴다. 측정값이 기대값과 다르면 남기지 않고 실패한다.

    값은 실행할 때마다 같아야 한다(상태 코드, 오류 코드, 건수). 소요 시간이나 ID는 넣지 않는다.
    """

    def record(evidence_id, claim, expected, actual):
        assert actual == expected
        record_property("evidence_id", evidence_id)
        record_property("evidence_claim", claim)
        record_property("evidence_expected", expected)
        record_property("evidence_actual", actual)
        record_property("evidence_run_group", str(run_group(request.node)))

    return record
