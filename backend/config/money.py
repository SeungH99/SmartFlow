"""금액 규칙(1.0 기능 7). 단가는 정수 원이고 금액은 수량 × 단가다. 부가세는 다루지 않는다."""

# 단가의 입력 상한(원). 정해진 상한이 없어 정했다: 품목 수량 상한(1,000,000)과 품목 수 상한(20)을 곱해도
# 합계가 2 x 10^15로 JSON 숫자의 안전한 정수 범위(2^53, 약 9 x 10^15) 안에 든다.
MAX_UNIT_AMOUNT = 100_000_000


def check_unit_amount(value, label, field, errors):
    """단가 값(JSON 정수, 0 이상 MAX_UNIT_AMOUNT 이하)을 검사한다. 맞으면 값을, 아니면 errors에 더하고 None을 돌려준다.

    불리언, 소수(5.0 포함), 문자열은 거절한다. None(없음)은 호출하는 쪽이 먼저 걸러야 한다.
    """
    if type(value) is not int:
        errors.append({"field": field, "message": f"{label}는 원 단위 정수로 입력하세요."})
    elif not 0 <= value <= MAX_UNIT_AMOUNT:
        errors.append({"field": field, "message": f"{label}는 0 이상 {MAX_UNIT_AMOUNT:,} 이하로 입력하세요."})
    else:
        return value
    return None


def line_amount(quantity, unit_price):
    """품목 금액(수량 × 단가). 단가가 없으면 None이다. 정수 원이고 파이썬 정수라 넘치지 않는다."""
    if unit_price is None:
        return None
    return quantity * unit_price
