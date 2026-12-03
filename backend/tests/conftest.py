import pytest


@pytest.fixture
def evidence(record_property):
    """README 증거 표에 한 줄을 남긴다. 측정값이 기대값과 다르면 남기지 않고 실패한다.

    값은 실행할 때마다 같아야 한다(상태 코드, 오류 코드, 건수). 소요 시간이나 ID는 넣지 않는다.
    """

    def record(evidence_id, claim, expected, actual):
        assert actual == expected
        record_property("evidence_id", evidence_id)
        record_property("evidence_claim", claim)
        record_property("evidence_expected", expected)
        record_property("evidence_actual", actual)

    return record
