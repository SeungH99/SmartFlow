"""새 비밀번호 검증과 임시 비밀번호 만들기(1.0 기능 5)."""

import secrets

from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError

MAX_PASSWORD_LENGTH = 128

# Django 검증기의 오류 코드를 한국어 문구로 바꾼다. 모르는 코드는 일반 문구다.
VALIDATOR_MESSAGES = {
    "password_too_short": "비밀번호는 10자 이상이어야 합니다.",
    "password_too_common": "너무 자주 쓰는 비밀번호입니다. 다른 비밀번호를 입력하세요.",
    "password_entirely_numeric": "숫자만으로는 만들 수 없습니다. 문자를 섞어 입력하세요.",
    "password_too_similar": "아이디나 이름과 너무 비슷합니다. 다른 비밀번호를 입력하세요.",
}

# 헷갈리기 쉬운 문자(0 O 1 l I)를 뺀 알파벳. 4자씩 세 묶음(예: k7Qd-3mXv-9Rtc)이라 약 69비트다.
TEMPORARY_ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def new_password_error(user, current_password, new_password):
    """새 비밀번호가 쓸 수 없으면 사람이 읽을 문구 하나, 쓸 수 있으면 None."""
    if len(new_password) > MAX_PASSWORD_LENGTH:
        return f"비밀번호는 {MAX_PASSWORD_LENGTH}자 이하여야 합니다."
    if new_password == current_password:
        return "현재 비밀번호와 다른 비밀번호를 입력하세요."
    try:
        validate_password(new_password, user)
    except ValidationError as error:
        for item in error.error_list:
            return VALIDATOR_MESSAGES.get(item.code, "사용할 수 없는 비밀번호입니다.")
    return None


def make_temporary_password():
    return "-".join("".join(secrets.choice(TEMPORARY_ALPHABET) for _ in range(4)) for _ in range(3))
