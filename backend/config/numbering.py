"""조직별, UTC 연도별 번호 채번(2.0 계획 E2-18). 주문(SO), 입고(RC), 출고 건(SH)이 같은 코드를 쓴다.

번호는 {접두}-{UTC 연도 4자리}-{6자리 순번}이고 순번은 조직별, 해마다 1부터다. 최댓값은 문자열 정렬이 아니라 숫자로 바꿔 SQL에서
구하고, 형식이 맞지 않는 값은 대상이 아니다.

호출하는 쪽은 Organization 행을 FOR NO KEY UPDATE로 먼저 잠가야 한다(같은 조직의 동시 채번을 직렬화한다). 잠금 순서에서
조직 행은 주문 행보다 앞이다(2.0 계획 E2-6).
"""

import datetime

from django.db.models import IntegerField, Max
from django.db.models.functions import Cast, Substr

from config.api_exceptions import StorageIntegrityError

NUMBER_DIGITS = 6
MAX_SEQUENCE = 999999


def next_sequence_nos(model, number_field, prefix, organization_id, now, count=1, label=None):
    """번호 count개를 연속으로 만들어 목록으로 돌려준다. MAX는 한 번만 읽고 나머지는 로컬에서 하나씩 올린다.

    now가 속한 UTC 연도의 번호만 센다. 순번이 6자리를 넘으면 StorageIntegrityError(500)이고 아무것도 쓰지 않는다.
    label은 그 오류 메시지의 앞 이름이다(기본은 number_field).
    """
    year = now.astimezone(datetime.timezone.utc).year
    stem = f"{prefix}-{year:04d}-"
    highest = (
        model.objects.filter(
            org_id=organization_id, **{f"{number_field}__regex": rf"^{stem}[0-9]{{{NUMBER_DIGITS}}}$"}
        )
        .annotate(sequence=Cast(Substr(number_field, len(stem) + 1), IntegerField()))
        .aggregate(highest=Max("sequence"))["highest"]
    )
    first = (highest or 0) + 1
    if first + count - 1 > MAX_SEQUENCE:
        raise StorageIntegrityError(f"{label or number_field}_sequence_exhausted org={organization_id} year={year}")
    return [f"{stem}{sequence:0{NUMBER_DIGITS}d}" for sequence in range(first, first + count)]


def next_sequence_no(model, number_field, prefix, organization_id, now, label=None):
    """번호 한 개. next_sequence_nos(count=1)과 같다."""
    return next_sequence_nos(model, number_field, prefix, organization_id, now, label=label)[0]
