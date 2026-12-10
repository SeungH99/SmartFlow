"""1.0 기능 5 첫 비밀번호 변경 검증(계획 5-A, Eng Review A1/D7).

임시 비밀번호가 발급된 사용자(User.must_change_password)는 비밀번호를 바꾸기 전까지 비밀번호 변경, 로그아웃, 세션 조회,
CSRF 발급, 로그인, 상태 확인 외의 모든 API가 403 PASSWORD_CHANGE_REQUIRED다. 서버가 막으므로 화면을 거치지 않는 호출도 막힌다.
"""

import pytest

from organizations.models import Membership, Role, User

from test_auth import (  # noqa: F401
    AUTH,
    ORG_A_ID,
    PASSWORD,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    login,
    seeded,
)
from test_order_write import PROBLEM_KEYS, send

pytestmark = pytest.mark.django_db

PASSWORD_URL = f"{AUTH}password/"
ORDERS_URL = f"/api/v1/organizations/{ORG_A_ID}/orders/"
NEW_PASSWORD = "Fresh-Pass-5921-xy"


@pytest.fixture(autouse=True)
def ordinary_user(seeded):
    """공개 데모 계정이 아닌 영업 담당. 데모 계정은 비밀번호를 바꿀 수 없어(DEMO_ACCOUNT_PROTECTED) 이 시험은 이 사람을 쓴다."""
    user = User.objects.create_user(username="newbie.sales", password=PASSWORD, first_name="신입")
    Membership.objects.create(org_id=ORG_A_ID, user=user, role=Role.SALES)
    return user


def flag(username="newbie.sales", value=True):
    User.objects.filter(username=username).update(must_change_password=value)


def change(client, token, current, new):
    return send(client, token, "post", PASSWORD_URL, {"current_password": current, "new_password": new})


@pytest.fixture
def flagged(browser, seeded):
    """임시 비밀번호가 발급된 상태로 로그인한 영업 담당(newbie.sales)."""
    flag()
    assert login(browser, "newbie.sales").status_code == 200
    return browser, csrf(browser)


def test_new_columns_default_to_off_and_empty(seeded):
    user = User.objects.get(username="admin-a")
    assert user.must_change_password is False
    assert user.membership_set.get(org_id=ORG_A_ID).department == ""


def test_session_and_login_report_the_flag(browser, seeded, evidence):
    token = csrf(browser)
    plain = login(browser, "admin-a", token=token)
    assert plain.json()["must_change_password"] is False
    assert browser.get(f"{AUTH}session/").json()["must_change_password"] is False

    flag("newbie.sales")
    other = type(browser)(enforce_csrf_checks=True)
    forced = login(other, "newbie.sales")
    assert forced.status_code == 200
    assert forced.json()["must_change_password"] is True
    assert other.get(f"{AUTH}session/").json()["must_change_password"] is True
    evidence(
        "A15",
        "임시 비밀번호가 발급된 사용자의 로그인과 세션 조회는 must_change_password true를 알린다",
        "일반 사용자 false, 임시 비밀번호 사용자 true(로그인과 세션)",
        "일반 사용자 {}, 임시 비밀번호 사용자 {}(로그인과 세션)".format(
            str(plain.json()["must_change_password"]).lower(), str(other.get(f"{AUTH}session/").json()["must_change_password"]).lower()
        ),
    )


def test_flagged_user_is_blocked_everywhere_except_the_allowed_requests(flagged, evidence):
    browser, token = flagged

    blocked = browser.get(ORDERS_URL)
    problem = assert_problem(blocked, 403, "PASSWORD_CHANGE_REQUIRED")
    assert set(problem) == PROBLEM_KEYS
    # 조직 안의 다른 읽기, 쓰기, 없는 경로, 다른 조직 경로도 같다.
    assert_problem(browser.get(f"/api/v1/organizations/{ORG_A_ID}/stock-balances/"), 403, "PASSWORD_CHANGE_REQUIRED")
    assert_problem(browser.get("/api/v1/organizations/b1000000-0000-4000-8000-000000000002/orders/"), 403, "PASSWORD_CHANGE_REQUIRED")
    assert_problem(browser.get("/api/v1/organizations/nope/"), 403, "PASSWORD_CHANGE_REQUIRED")
    assert_problem(send(browser, token, "post", ORDERS_URL, {"lines": []}, "11111111-1111-4111-8111-111111111111"), 403, "PASSWORD_CHANGE_REQUIRED")

    # 허용 목록: 세션 조회, CSRF, 상태 확인.
    assert browser.get(f"{AUTH}session/").status_code == 200
    assert browser.get(f"{AUTH}csrf/").status_code == 200
    assert browser.get("/api/v1/health/live/").status_code == 200
    evidence(
        "A15",
        "임시 비밀번호 사용자는 허용 목록(세션 조회, CSRF, 상태 확인, 비밀번호 변경, 로그아웃) 밖의 API가 모두 403 PASSWORD_CHANGE_REQUIRED다",
        "읽기와 쓰기, 다른 조직, 없는 경로 403 PASSWORD_CHANGE_REQUIRED, 허용 목록 200",
        "읽기와 쓰기, 다른 조직, 없는 경로 {} {}, 허용 목록 200".format(blocked.status_code, blocked.json()["code"]),
    )


def test_flagged_user_can_log_out(flagged):
    browser, token = flagged
    response = send(browser, token, "post", f"{AUTH}logout/", None)
    assert response.status_code == 204
    assert browser.get(f"{AUTH}session/").status_code == 403


def test_a_user_without_the_flag_is_unaffected(browser, seeded):
    assert login(browser, "newbie.sales").status_code == 200
    assert browser.get(ORDERS_URL).status_code == 200


def test_change_clears_the_flag_keeps_the_session_and_opens_the_api(flagged, evidence):
    browser, token = flagged
    assert_problem(browser.get(ORDERS_URL), 403, "PASSWORD_CHANGE_REQUIRED")

    response = change(browser, token, PASSWORD, NEW_PASSWORD)

    assert response.status_code == 204
    user = User.objects.get(username="newbie.sales")
    assert user.must_change_password is False
    assert user.check_password(NEW_PASSWORD) and not user.check_password(PASSWORD)
    # 같은 세션이 살아 있고 막혔던 API가 열린다.
    assert browser.get(f"{AUTH}session/").json()["must_change_password"] is False
    assert browser.get(ORDERS_URL).status_code == 200
    # 새 비밀번호로 새로 로그인할 수 있고 옛 비밀번호는 안 된다.
    fresh = type(browser)(enforce_csrf_checks=True)
    assert login(fresh, "newbie.sales", PASSWORD).status_code == 403
    assert login(fresh, "newbie.sales", NEW_PASSWORD).status_code == 200
    evidence(
        "A15",
        "비밀번호를 바꾸면 플래그가 꺼지고 같은 세션으로 막혔던 API가 열리며 옛 비밀번호는 쓸 수 없다",
        "204, 플래그 꺼짐, 같은 세션 주문 목록 200, 옛 비밀번호 로그인 403, 새 비밀번호 로그인 200",
        "{}, 플래그 {}, 같은 세션 주문 목록 {}, 옛 비밀번호 로그인 {}, 새 비밀번호 로그인 200".format(
            response.status_code,
            "꺼짐" if not user.must_change_password else "켜짐",
            browser.get(ORDERS_URL).status_code,
            login(type(browser)(enforce_csrf_checks=True), "newbie.sales", PASSWORD).status_code,
        ),
    )


def test_wrong_current_password_is_a_400_with_its_own_code_and_changes_nothing(flagged):
    browser, token = flagged
    before = User.objects.get(username="newbie.sales").password

    problem = assert_problem(change(browser, token, "not-the-password", NEW_PASSWORD), 400, "INVALID_CURRENT_PASSWORD")

    assert set(problem) == PROBLEM_KEYS
    user = User.objects.get(username="newbie.sales")
    assert user.password == before and user.must_change_password is True


@pytest.mark.parametrize(
    "new_password, fragment",
    [
        ("short1!", "10자"),
        ("48271650938416", "숫자만"),
        ("password1234", "자주 쓰는"),
        (PASSWORD, "현재 비밀번호와"),
        ("x" * 129, "128자"),
    ],
)
def test_new_password_must_pass_the_django_validators(flagged, new_password, fragment):
    browser, token = flagged

    problem = assert_problem(change(browser, token, PASSWORD, new_password), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == ["/new_password"]
    assert fragment in problem["errors"][0]["message"]
    user = User.objects.get(username="newbie.sales")
    assert user.check_password(PASSWORD) and user.must_change_password is True


def test_new_password_similar_to_the_username_is_rejected(flagged):
    browser, token = flagged
    problem = assert_problem(change(browser, token, PASSWORD, "Newbie.sales1234"), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "/new_password"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"current_password": PASSWORD},
        {"new_password": NEW_PASSWORD},
        {"current_password": 5, "new_password": NEW_PASSWORD},
        {"current_password": PASSWORD, "new_password": None},
        {"current_password": PASSWORD, "new_password": NEW_PASSWORD, "extra": 1},
        [],
    ],
)
def test_body_must_be_exactly_the_two_strings(flagged, body):
    browser, token = flagged
    problem = assert_problem(send(browser, token, "post", PASSWORD_URL, body), 400, "INVALID_INPUT")
    assert problem["errors"]
    assert User.objects.get(username="newbie.sales").must_change_password is True


def test_change_needs_csrf_and_a_session(flagged, browser):
    flagged_browser, _ = flagged
    # CSRF 토큰 없이 보내면 403 CSRF_FAILED다.
    response = flagged_browser.post(
        PASSWORD_URL,
        {"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        content_type="application/json",
        headers={"Origin": "http://testserver"},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    assert User.objects.get(username="newbie.sales").check_password(PASSWORD)

    anonymous = type(flagged_browser)(enforce_csrf_checks=True)
    assert_problem(change(anonymous, csrf(anonymous), PASSWORD, NEW_PASSWORD), 403, "AUTH_REQUIRED")


def test_a_user_who_was_never_flagged_can_change_the_password_too(browser, seeded):
    assert login(browser, "newbie.sales").status_code == 200
    token = csrf(browser)
    assert change(browser, token, PASSWORD, NEW_PASSWORD).status_code == 204
    assert browser.get(ORDERS_URL).status_code == 200


@pytest.mark.parametrize("username", ["admin-a", "sales-a", "warehouse-a", "admin-b", "multi", "no-org"])
def test_public_demo_accounts_cannot_change_their_shared_password(browser, seeded, username, evidence):
    # 데모 비밀번호는 모두가 같이 쓴다. 방문자가 바꾸면 다음 초기화까지 모두가 못 들어간다.
    assert login(browser, username).status_code == 200
    token = csrf(browser)
    before = User.objects.get(username=username).password

    response = change(browser, token, PASSWORD, NEW_PASSWORD)

    problem = assert_problem(response, 403, "DEMO_ACCOUNT_PROTECTED")
    assert set(problem) == PROBLEM_KEYS
    assert User.objects.get(username=username).password == before
    # 틀린 현재 비밀번호나 나쁜 본문도 같은 403이다(본문을 읽기 전에 막는다).
    assert_problem(change(browser, token, "wrong", "x"), 403, "DEMO_ACCOUNT_PROTECTED")
    assert login(type(browser)(enforce_csrf_checks=True), username, PASSWORD).status_code == 200
    if username == "admin-a":
        evidence(
            "A15",
            "공개 데모 계정은 비밀번호 변경 API가 403 DEMO_ACCOUNT_PROTECTED이고 비밀번호가 그대로라 공개 로그인이 유지된다",
            "403 DEMO_ACCOUNT_PROTECTED, 비밀번호 불변, 같은 비밀번호로 로그인 200",
            f"{response.status_code} {problem['code']}, 비밀번호 불변, 같은 비밀번호로 로그인 200",
        )
