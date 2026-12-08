"""목록 뷰가 쓰는 쿼리 파라미터 해석 도구.

형식 오류는 InvalidInput(field="/<쿼리 이름>")으로 낸다(페이지네이션과 같은 규칙).
"""

import uuid

from catalog.models import normalize_sku
from config.api_exceptions import InvalidInput


def parse_uuid(value):
    """하이픈 있는 표준 UUID 문자열만 받는다. 아니면 None."""
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        return None
    return parsed if str(parsed) == value.lower() else None


def read_sku_prefix(query_params):
    """sku 접두 검색어를 정규화(공백 제거, 대문자)해 돌려준다. 없거나 비면 None."""
    return normalize_sku(query_params.get("sku", "")) or None


def read_uuid_filters(query_params, names):
    """UUID 형식이어야 하는 쿼리 파라미터들을 한꺼번에 검사한다.

    보낸 것만 {이름: UUID}로 돌려주고, 형식이 틀린 것이 하나라도 있으면 모두 모아 400을 낸다.
    """
    values, errors = {}, []
    for name in names:
        raw = query_params.get(name)
        if raw is None:
            continue
        parsed = parse_uuid(raw)
        if parsed is None:
            errors.append({"field": f"/{name}", "message": "UUID 형식으로 입력하세요."})
        else:
            values[name] = parsed
    if errors:
        raise InvalidInput(errors)
    return values
