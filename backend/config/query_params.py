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


def is_storable_text(text):
    """NUL이 없고 UTF-8로 쓸 수 있는 문자열이면 True. NUL은 PostgreSQL이 문자열로 받지 못하고, 짝 없는 서로게이트는 UTF-8로 쓸 수 없다."""
    if "\x00" in text:
        return False
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


# 상품 이름의 최대 길이(Product.name max_length=200). 이보다 긴 검색어는 어떤 이름에도 들어 있지 않다.
MAX_SEARCH_LENGTH = 200


def read_sku_prefix(query_params):
    """sku 접두 검색어를 정규화(공백 제거, 대문자)해 돌려준다. 없거나 비면 None.

    200자를 넘거나 NUL을 담으면 400(/sku)이다. NUL은 PostgreSQL이 문자열로 받지 못해 그대로 쿼리에 넣으면 500이 난다.
    """
    prefix = normalize_sku(query_params.get("sku", ""))
    if len(prefix) > MAX_SEARCH_LENGTH:
        raise InvalidInput([{"field": "/sku", "message": f"{MAX_SEARCH_LENGTH}자 이하로 입력하세요."}])
    if "\x00" in prefix:
        raise InvalidInput([{"field": "/sku", "message": "사용할 수 없는 문자가 있습니다."}])
    return prefix or None


def read_search_text(query_params, name="q"):
    """자유 검색어(`q`)를 앞뒤 공백만 잘라 돌려준다. 없거나 비면 None.

    내부 공백은 그대로 둔다(상품 이름 검색은 "머그 350"처럼 공백이 있다). 200자를 넘거나 NUL을 담으면 400이다
    (NUL은 PostgreSQL이 문자열로 받지 못해 그대로 쿼리에 넣으면 500이 난다).
    """
    text = query_params.get(name, "").strip()
    if not text:
        return None
    if len(text) > MAX_SEARCH_LENGTH:
        raise InvalidInput([{"field": f"/{name}", "message": f"{MAX_SEARCH_LENGTH}자 이하로 입력하세요."}])
    if "\x00" in text:
        raise InvalidInput([{"field": f"/{name}", "message": "사용할 수 없는 문자가 있습니다."}])
    return text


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
