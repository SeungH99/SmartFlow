"""1.0 기능 5 구성원 관리 API 검증: GET/POST members/, PATCH members/{user_id}/, POST members/{user_id}/reset-password/.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 모든 요청이 관리자만이고 조직 안에서만 보인다.
임시 비밀번호는 응답에 한 번만 나가고 어디에도 평문으로 저장되지 않는다(멱등 재생은 null).
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import re

import pytest
from django.test import Client

from idempotency.models import IdempotencyRecord
from organizations.models import Membership, Role, User

from test_auth import (  # noqa: F401
    AUTH,
    ORG_A_ID,
    ORG_B_ID,
    PASSWORD,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    login,
    seeded,
)
from test_order_write import PROBLEM_KEYS, send
from test_receipts import new_key, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

BASE_A = f"/api/v1/organizations/{ORG_A_ID}/members/"
BASE_B = f"/api/v1/organizations/{ORG_B_ID}/members/"
ROW_KEYS = {"user_id", "username", "name", "role", "department", "is_active", "is_self", "is_protected"}
TEMP_PASSWORD = re.compile(r"^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$")
NEW_PASSWORD = "Fresh-Pass-5921-xy"
NEW_MEMBER = {"username": "minji.yoon", "name": "윤민지", "role": "SALES", "department": "영업팀"}


def member_url(user_id, org_id=ORG_A_ID, suffix=""):
    return f"/api/v1/organizations/{org_id}/members/{user_id}/{suffix}"


def add(client, token, body=None, key=None, base=BASE_A):
    return send(client, token, "post", base, NEW_MEMBER if body is None else body, key or new_key())


def edit(client, token, user_id, body, key=None, org_id=ORG_A_ID):
    return send(client, token, "patch", member_url(user_id, org_id), body, key or new_key())


def reset(client, token, user_id, key=None, org_id=ORG_A_ID):
    return send(client, token, "post", member_url(user_id, org_id, "reset-password/"), {}, key or new_key())


def uid(username):
    return User.objects.get(username=username).id


def make_member(username, role=Role.SALES, org_id=ORG_A_ID, name="구성원"):
    """공개 데모 계정이 아닌 구성원. 데모 계정은 구성원 쓰기가 막혀 있어(DEMO_ACCOUNT_PROTECTED) 바꾸는 시험은 이 사람을 쓴다."""
    user = User.objects.filter(username=username).first() or User.objects.create_user(username=username, password=PASSWORD, first_name=name)
    Membership.objects.create(org_id=org_id, user=user, role=role)
    return user


def make_admin(username="admin.two", org_id=ORG_A_ID):
    return make_member(username, Role.ADMIN, org_id, name="다른 관리자")


def fresh_client(username):
    client = Client(enforce_csrf_checks=True)
    return client, sign_in(client, username)


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


# ---------- 목록 ----------


def test_list_shows_only_this_organizations_members_with_the_documented_columns(admin):
    browser, _ = admin

    body = browser.get(BASE_A).json()

    assert body["count"] == 4  # admin-a, sales-a, warehouse-a, multi
    assert set(body) == {"count", "next_cursor", "previous_cursor", "results"}
    rows = {row["username"]: row for row in body["results"]}
    assert set(rows) == {"admin-a", "sales-a", "warehouse-a", "multi"}
    assert all(set(row) == ROW_KEYS for row in body["results"])
    assert rows["admin-a"]["is_self"] is True and rows["sales-a"]["is_self"] is False
    assert (rows["multi"]["role"], rows["multi"]["name"]) == ("SALES", "정민서")  # 다른 조직의 WAREHOUSE 소속이 섞이지 않는다
    assert rows["admin-a"]["user_id"] == str(uid("admin-a"))
    assert [row["user_id"] for row in body["results"]] == sorted((row["user_id"] for row in body["results"]), key=int, reverse=True)


def test_list_paginates_with_cursors_newest_first(admin):
    browser, token = admin
    for index in range(3):
        add(browser, token, {**NEW_MEMBER, "username": f"member{index}", "name": f"구성원{index}"})

    first = browser.get(BASE_A, {"page_size": 3}).json()
    assert first["count"] == 7
    assert [row["username"] for row in first["results"]] == ["member2", "member1", "member0"]
    assert first["previous_cursor"] is None and first["next_cursor"]
    second = browser.get(BASE_A, {"page_size": 3, "cursor": first["next_cursor"]}).json()
    assert len(second["results"]) == 3 and second["previous_cursor"]
    third = browser.get(BASE_A, {"page_size": 3, "cursor": second["next_cursor"]}).json()
    assert len(third["results"]) == 1 and third["next_cursor"] is None
    back = browser.get(BASE_A, {"page_size": 3, "cursor": third["previous_cursor"]}).json()
    assert back["results"] == second["results"]
    assert_problem(browser.get(BASE_A, {"cursor": "garbage"}), 400, "INVALID_INPUT")


def test_inactive_members_stay_in_the_list(admin):
    make_member("ex.sales")
    browser, token = admin
    assert edit(browser, token, uid("ex.sales"), {"is_active": False}).status_code == 200
    rows = {row["username"]: row for row in browser.get(BASE_A).json()["results"]}
    assert rows["ex.sales"]["is_active"] is False


# ---------- 추가와 임시 비밀번호 ----------


def test_add_creates_the_user_and_returns_the_temporary_password_once(admin, evidence):
    browser, token = admin

    response = add(browser, token, {**NEW_MEMBER, "name": "  윤민지  ", "username": " minji.yoon "})

    assert response.status_code == 201
    body = response.json()
    assert set(body) == ROW_KEYS | {"temporary_password"}
    assert TEMP_PASSWORD.match(body["temporary_password"])
    assert (body["username"], body["name"], body["role"], body["department"], body["is_active"], body["is_self"]) == (
        "minji.yoon", "윤민지", "SALES", "영업팀", True, False
    )
    user = User.objects.get(username="minji.yoon")
    assert str(user.id) == body["user_id"]
    assert user.must_change_password is True and user.check_password(body["temporary_password"])
    assert user.password != body["temporary_password"]
    membership = Membership.objects.get(org_id=ORG_A_ID, user=user)
    assert (membership.role, membership.department, membership.is_active) == ("SALES", "영업팀", True)
    # 목록에는 맨 위에 보이고 비밀번호는 목록 응답에 없다.
    listed = browser.get(BASE_A).json()["results"]
    assert listed[0]["username"] == "minji.yoon" and "temporary_password" not in listed[0]
    evidence(
        "A15",
        "구성원 추가는 아이디, 이름, 역할, 부서로 사용자와 소속을 만들고 서버가 만든 임시 비밀번호를 응답에 한 번 담으며 비밀번호 변경 대기로 둔다",
        "201, 소속 SALES 영업팀, 임시 비밀번호 xxxx-xxxx-xxxx 형식, 해시만 저장, 변경 대기 켜짐, 목록 맨 위",
        "{}, 소속 {} {}, 임시 비밀번호 {} 형식, {}, 변경 대기 {}, 목록 {}".format(
            response.status_code,
            membership.role,
            membership.department,
            "xxxx-xxxx-xxxx" if TEMP_PASSWORD.match(body["temporary_password"]) else "다른",
            "해시만 저장" if user.password != body["temporary_password"] else "평문 저장",
            "켜짐" if user.must_change_password else "꺼짐",
            "맨 위" if listed[0]["username"] == "minji.yoon" else "맨 위 아님",
        ),
    )


def test_department_is_optional_and_defaults_to_empty(admin):
    browser, token = admin
    body = add(browser, token, {"username": "nodept", "name": "부서 없음", "role": "WAREHOUSE"}).json()
    assert body["department"] == ""
    body = add(browser, token, {"username": "nulldept", "name": "널 부서", "role": "WAREHOUSE", "department": None}).json()
    assert body["department"] == ""


def test_same_key_replays_without_the_password_and_never_stores_it(admin, evidence):
    browser, token = admin
    key = new_key()

    first = add(browser, token, key=key)
    replay = add(browser, token, key=key)

    assert first.status_code == replay.status_code == 201
    password = first.json()["temporary_password"]
    assert TEMP_PASSWORD.match(password)
    assert replay.json() == {**first.json(), "temporary_password": None}
    assert User.objects.filter(username="minji.yoon").count() == 1
    record = IdempotencyRecord.objects.get(key=key)
    assert record.response_body["temporary_password"] is None
    assert password not in str(IdempotencyRecord.objects.values_list("response_body", flat=True).all())
    # 같은 키에 다른 본문은 409 IDEMPOTENCY_KEY_CONFLICT다.
    assert_problem(add(browser, token, {**NEW_MEMBER, "name": "다른 사람"}, key=key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    evidence(
        "A15",
        "같은 요청 키로 구성원 추가를 다시 보내면 사용자는 하나뿐이고 재생 응답은 임시 비밀번호를 다시 내주지 않으며 저장된 응답에도 없다",
        "201 201, 사용자 1, 첫 응답에만 비밀번호, 재생과 저장 본문 null, 다른 본문 409 IDEMPOTENCY_KEY_CONFLICT",
        "{} {}, 사용자 {}, 첫 응답에만 비밀번호, 재생과 저장 본문 {}, 다른 본문 409 IDEMPOTENCY_KEY_CONFLICT".format(
            first.status_code,
            replay.status_code,
            User.objects.filter(username="minji.yoon").count(),
            "null" if replay.json()["temporary_password"] is None and record.response_body["temporary_password"] is None else "비밀번호 있음",
        ),
    )


def test_the_new_member_signs_in_with_the_temporary_password_and_must_change_it(admin, evidence):
    browser, token = admin
    password = add(browser, token).json()["temporary_password"]

    newcomer = Client(enforce_csrf_checks=True)
    signed = login(newcomer, "minji.yoon", password)
    assert signed.status_code == 200
    assert signed.json()["must_change_password"] is True
    assert [org["id"] for org in signed.json()["organizations"]] == [ORG_A_ID]
    assert_problem(newcomer.get(f"/api/v1/organizations/{ORG_A_ID}/orders/"), 403, "PASSWORD_CHANGE_REQUIRED")

    token = csrf(newcomer)
    changed = send(newcomer, token, "post", f"{AUTH}password/", {"current_password": password, "new_password": NEW_PASSWORD})
    assert changed.status_code == 204
    assert newcomer.get(f"/api/v1/organizations/{ORG_A_ID}/orders/").status_code == 200
    # 영업 담당이라 구성원 API는 403 ROLE_REQUIRED다.
    assert_problem(newcomer.get(BASE_A), 403, "ROLE_REQUIRED")
    evidence(
        "A15",
        "추가된 구성원은 임시 비밀번호로 로그인하면 비밀번호를 바꾸기 전까지 막히고 바꾼 뒤 같은 세션으로 업무 API를 쓴다",
        "로그인 200 변경 대기, 주문 목록 403 PASSWORD_CHANGE_REQUIRED, 변경 204, 주문 목록 200",
        "로그인 200 변경 대기, 주문 목록 403 PASSWORD_CHANGE_REQUIRED, 변경 {}, 주문 목록 200".format(changed.status_code),
    )


@pytest.mark.parametrize("other", ["admin-b", "sales-a", "ADMIN-A", "Sales-A"])
def test_existing_username_is_a_stored_409_even_in_another_organization_or_case(admin, other, evidence):
    browser, token = admin
    before = User.objects.count()
    key = new_key()
    body = {**NEW_MEMBER, "username": other}

    first = add(browser, token, body, key=key)

    problem = assert_problem(first, 409, "USERNAME_ALREADY_EXISTS")
    assert set(problem) == PROBLEM_KEYS
    assert User.objects.count() == before
    replay = add(browser, token, body, key=key)
    assert replay.status_code == 409 and replay.json() == first.json()
    if other == "admin-b":
        # 다른 조직의 사용자를 이 조직에 붙이지 않는다.
        assert not Membership.objects.filter(org_id=ORG_A_ID, user__username="admin-b").exists()
        evidence(
            "A15",
            "이미 있는 아이디(다른 조직의 사용자나 대소문자만 다른 아이디)의 추가는 409 USERNAME_ALREADY_EXISTS이고 기존 사용자를 이 조직에 붙이지 않는다",
            "409 USERNAME_ALREADY_EXISTS, 사용자 수 불변, 이 조직 소속 없음, 재생 같은 409",
            f"{first.status_code} {problem['code']}, 사용자 수 {'불변' if User.objects.count() == before else '변함'}, 이 조직 소속 없음, 재생 같은 {replay.status_code}",
        )


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/username", "/name", "/role"]),
        ({**NEW_MEMBER, "username": ""}, ["/username"]),
        ({**NEW_MEMBER, "username": "공백 이름"}, ["/username"]),
        ({**NEW_MEMBER, "username": "a b"}, ["/username"]),
        ({**NEW_MEMBER, "username": "a" * 151}, ["/username"]),
        ({**NEW_MEMBER, "username": None}, ["/username"]),
        ({**NEW_MEMBER, "username": 5}, ["/username"]),
        ({**NEW_MEMBER, "name": " "}, ["/name"]),
        ({**NEW_MEMBER, "name": "가" * 101}, ["/name"]),
        ({**NEW_MEMBER, "name": "줄\n바꿈"}, ["/name"]),
        ({**NEW_MEMBER, "name": "널\x00문자"}, ["/name"]),
        ({**NEW_MEMBER, "role": "OWNER"}, ["/role"]),
        ({**NEW_MEMBER, "role": None}, ["/role"]),
        ({**NEW_MEMBER, "department": "가" * 101}, ["/department"]),
        ({**NEW_MEMBER, "department": 3}, ["/department"]),
        ({**NEW_MEMBER, "is_active": False}, ["/is_active"]),
        ({**NEW_MEMBER, "password": "x"}, ["/password"]),
        ([], [""]),
    ],
)
def test_add_rejects_bad_bodies_with_pointers_and_creates_nothing(admin, body, fields):
    browser, token = admin
    before = (User.objects.count(), Membership.objects.count(), IdempotencyRecord.objects.count())

    problem = assert_problem(add(browser, token, body), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert (User.objects.count(), Membership.objects.count(), IdempotencyRecord.objects.count()) == before


def test_add_needs_a_valid_idempotency_key_header(admin):
    browser, token = admin
    problem = assert_problem(send(browser, token, "post", BASE_A, NEW_MEMBER), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "Idempotency-Key"
    assert not User.objects.filter(username="minji.yoon").exists()


@pytest.mark.django_db(transaction=True)
def test_concurrent_adds_of_one_username_from_two_organizations_create_one_user(browser, seeded):
    first, first_token = fresh_client("admin-a")
    second, second_token = fresh_client("admin-b")
    clients = [thread_client(first), thread_client(second)]

    responses = run_in_threads(
        [
            lambda: add(clients[0], first_token, NEW_MEMBER),
            lambda: add(clients[1], second_token, NEW_MEMBER, base=BASE_B),
        ]
    )

    assert sorted(response.status_code for response in responses) == [201, 409]
    assert User.objects.filter(username="minji.yoon").count() == 1
    assert Membership.objects.filter(user__username="minji.yoon").count() == 1
    loser = next(response for response in responses if response.status_code == 409)
    assert loser.json()["code"] == "USERNAME_ALREADY_EXISTS"


# ---------- 권한과 조직 격리 ----------


@pytest.mark.parametrize("username", ["sales-a", "warehouse-a"])
def test_only_admins_may_use_the_members_api(browser, seeded, username, evidence):
    token = sign_in(browser, username)
    target = uid("multi")
    before = (User.objects.count(), Membership.objects.count())

    responses = [
        browser.get(BASE_A),
        add(browser, token),
        edit(browser, token, target, {"role": "ADMIN"}),
        reset(browser, token, target),
    ]

    for response in responses:
        assert_problem(response, 403, "ROLE_REQUIRED")
    assert (User.objects.count(), Membership.objects.count()) == before
    assert Membership.objects.get(org_id=ORG_A_ID, user_id=target).role == "SALES"
    if username == "sales-a":
        evidence(
            "A15",
            "관리자가 아닌 역할(영업 담당, 창고 담당)은 구성원 목록, 추가, 변경, 비밀번호 재설정이 모두 403 ROLE_REQUIRED이고 아무것도 바뀌지 않는다",
            "403 403 403 403 ROLE_REQUIRED, 사용자와 소속 수 불변, 대상 역할 불변",
            "{} ROLE_REQUIRED, 사용자와 소속 수 불변, 대상 역할 불변".format(" ".join(str(response.status_code) for response in responses)),
        )


def test_other_organizations_admin_gets_information_free_404_and_cannot_reach_foreign_members(browser, seeded, evidence):
    token = sign_in(browser, "admin-b")
    target = uid("sales-a")  # 조직 A의 구성원
    before = Membership.objects.get(org_id=ORG_A_ID, user_id=target)

    responses = [
        browser.get(BASE_A),
        add(browser, token, base=BASE_A),
        edit(browser, token, target, {"role": "ADMIN"}, org_id=ORG_A_ID),
        reset(browser, token, target, org_id=ORG_A_ID),
        # 자기 조직 경로로 남의 조직 구성원 id를 보내도 404다.
        edit(browser, token, target, {"is_active": False}, org_id=ORG_B_ID),
        reset(browser, token, target, org_id=ORG_B_ID),
    ]

    for response in responses:
        assert_problem(response, 404, "NOT_FOUND")
    assert not User.objects.filter(username="minji.yoon").exists()
    after = Membership.objects.get(org_id=ORG_A_ID, user_id=target)
    assert (after.role, after.is_active) == (before.role, before.is_active)
    assert User.objects.get(pk=target).must_change_password is False
    listed = browser.get(BASE_B).json()
    assert {row["username"] for row in listed["results"]} == {"admin-b", "multi"}
    assert all(row["role"] in ("ADMIN", "WAREHOUSE") for row in listed["results"])
    evidence(
        "A15",
        "다른 조직의 관리자는 구성원 목록, 추가, 변경, 재설정이 모두 정보 없는 404이고 자기 조직 경로로 남의 구성원 id를 보내도 404다",
        "404 404 404 404 404 404, 대상 역할과 상태 불변, 자기 조직 목록 2명",
        "{}, 대상 역할과 상태 불변, 자기 조직 목록 {}명".format(" ".join(str(response.status_code) for response in responses), listed["count"]),
    )


def test_unknown_or_malformed_user_ids_are_404(admin):
    browser, token = admin
    for target in ("999999", "abc", "0", "007", "1" * 25, "-1"):
        assert_problem(edit(browser, token, target, {"role": "ADMIN"}), 404, "NOT_FOUND")
        assert_problem(reset(browser, token, target), 404, "NOT_FOUND")


def test_a_user_in_two_organizations_is_changed_only_in_the_requested_one(browser, seeded):
    make_member("dual.user")
    make_member("dual.user", Role.WAREHOUSE, ORG_B_ID)
    token = sign_in(browser, "admin-a")
    multi = uid("dual.user")

    assert edit(browser, token, multi, {"role": "WAREHOUSE", "is_active": False}).status_code == 200

    assert Membership.objects.get(org_id=ORG_A_ID, user_id=multi).is_active is False
    other = Membership.objects.get(org_id=ORG_B_ID, user_id=multi)
    assert (other.role, other.is_active) == ("WAREHOUSE", True)


# ---------- 역할 변경, 비활성, 다음 요청부터 반영 ----------


def test_role_change_takes_effect_on_the_very_next_request_of_a_logged_in_session(admin, evidence):
    make_member("ex.warehouse", Role.WAREHOUSE)
    browser, token = admin
    target, target_token = fresh_client("ex.warehouse")
    receipts = f"/api/v1/organizations/{ORG_A_ID}/receipts/"
    assert target.get(f"/api/v1/organizations/{ORG_A_ID}/stock-balances/").status_code == 200

    response = edit(browser, token, uid("ex.warehouse"), {"role": "SALES"})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == ROW_KEYS and (body["role"], body["is_active"]) == ("SALES", True)
    # 같은 세션의 다음 요청: 입고 등록은 이제 ADMIN, WAREHOUSE만이라 403이다.
    denied = send(target, target_token, "post", receipts, {"product_id": "x", "quantity": 1}, new_key())
    assert_problem(denied, 403, "ROLE_REQUIRED")
    # 주문(영업 담당의 일)은 열린다.
    assert target.get(f"/api/v1/organizations/{ORG_A_ID}/orders/").status_code == 200
    evidence(
        "A15",
        "역할 변경은 그 사람의 다음 요청부터 바로 반영된다(같은 세션)",
        "200 SALES, 같은 세션의 입고 등록 403 ROLE_REQUIRED, 주문 목록 200",
        f"{response.status_code} {body['role']}, 같은 세션의 입고 등록 {denied.status_code} {denied.json()['code']}, 주문 목록 200",
    )


def test_deactivation_blocks_only_that_organization_from_the_next_request_and_keeps_the_session(browser, seeded, evidence):
    make_member("dual.user")
    make_member("dual.user", Role.WAREHOUSE, ORG_B_ID)
    admin_token = sign_in(browser, "admin-a")
    target, _ = fresh_client("dual.user")
    orders_a = f"/api/v1/organizations/{ORG_A_ID}/orders/"
    orders_b = f"/api/v1/organizations/{ORG_B_ID}/orders/"
    assert target.get(orders_a).status_code == 200

    response = edit(browser, admin_token, uid("dual.user"), {"is_active": False})

    assert response.status_code == 200 and response.json()["is_active"] is False
    blocked = assert_problem(target.get(orders_a), 403, "MEMBERSHIP_INACTIVE")
    assert set(blocked) == PROBLEM_KEYS and blocked["title"] == "이 조직에 접근할 수 없습니다"
    # 세션은 살아 있고 다른 조직은 그대로다. 세션 응답이 접근할 수 없게 된 조직을 따로 알린다.
    session = target.get(f"{AUTH}session/")
    assert session.status_code == 200
    assert [org["id"] for org in session.json()["organizations"]] == [ORG_B_ID]
    assert session.json()["inactive_organization_ids"] == [ORG_A_ID]
    assert target.get(orders_b).status_code == 200
    # 구성원 이력(원장 등)은 지우지 않는다: 소속 행이 남는다.
    assert Membership.objects.filter(org_id=ORG_A_ID, user__username="dual.user", is_active=False).exists()
    evidence(
        "A15",
        "비활성은 그 조직의 소속만 끄고 다음 요청부터 403 MEMBERSHIP_INACTIVE이며 세션과 다른 조직의 접근은 그대로다",
        "200 비활성, 같은 세션의 그 조직 403 MEMBERSHIP_INACTIVE, 세션 200, 다른 조직 주문 목록 200, 소속 행 유지",
        f"{response.status_code} 비활성, 같은 세션의 그 조직 {blocked['status']} {blocked['code']}, 세션 {session.status_code}, 다른 조직 주문 목록 200, 소속 행 유지",
    )


def test_reactivation_restores_access_with_the_same_session(browser, seeded):
    make_member("ex.sales")
    admin_token = sign_in(browser, "admin-a")
    target, _ = fresh_client("ex.sales")
    orders = f"/api/v1/organizations/{ORG_A_ID}/orders/"
    edit(browser, admin_token, uid("ex.sales"), {"is_active": False})
    assert_problem(target.get(orders), 403, "MEMBERSHIP_INACTIVE")

    response = edit(browser, admin_token, uid("ex.sales"), {"is_active": True})

    assert response.status_code == 200 and response.json()["is_active"] is True
    assert target.get(orders).status_code == 200


def test_inactive_admin_loses_the_members_api_at_once(browser, seeded):
    first_token = sign_in(browser, "admin-a")
    make_admin("admin.two")
    second, second_token = fresh_client("admin.two")
    assert edit(browser, first_token, uid("admin.two"), {"is_active": False}).status_code == 200
    assert_problem(second.get(BASE_A), 403, "MEMBERSHIP_INACTIVE")
    assert_problem(add(second, second_token), 403, "MEMBERSHIP_INACTIVE")


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, [""]),
        ({"role": "OWNER"}, ["/role"]),
        ({"role": None}, ["/role"]),
        ({"is_active": "false"}, ["/is_active"]),
        ({"is_active": 0}, ["/is_active"]),
        ({"department": "x"}, ["/department"]),
        ({"name": "x"}, ["/name"]),
        ([], [""]),
    ],
)
def test_change_rejects_bad_bodies(admin, body, fields):
    make_member("ex.sales")
    browser, token = admin
    problem = assert_problem(edit(browser, token, uid("ex.sales"), body), 400, "INVALID_INPUT")
    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert Membership.objects.get(org_id=ORG_A_ID, user__username="ex.sales").role == "SALES"


def test_change_replays_with_the_same_key_and_rejects_a_different_body(admin):
    make_member("ex.sales")
    browser, token = admin
    key = new_key()
    first = edit(browser, token, uid("ex.sales"), {"role": "WAREHOUSE"}, key=key)
    Membership.objects.filter(org_id=ORG_A_ID, user__username="ex.sales").update(role="SALES")
    replay = edit(browser, token, uid("ex.sales"), {"role": "WAREHOUSE"}, key=key)
    assert first.status_code == replay.status_code == 200 and first.json() == replay.json()
    # 재생은 다시 쓰지 않는다.
    assert Membership.objects.get(org_id=ORG_A_ID, user__username="ex.sales").role == "SALES"
    assert_problem(edit(browser, token, uid("ex.sales"), {"role": "ADMIN"}, key=key), 409, "IDEMPOTENCY_KEY_CONFLICT")


# ---------- 자기 자신과 마지막 관리자 ----------


def test_self_role_status_and_password_cannot_be_changed(admin, evidence):
    browser, token = admin
    me = uid("admin-a")
    before = User.objects.get(pk=me).password

    responses = [
        edit(browser, token, me, {"role": "SALES"}),
        edit(browser, token, me, {"is_active": False}),
        edit(browser, token, me, {"role": "WAREHOUSE", "is_active": False}),
        reset(browser, token, me),
    ]

    for response in responses:
        problem = assert_problem(response, 403, "CANNOT_CHANGE_SELF")
        assert set(problem) == PROBLEM_KEYS
    membership = Membership.objects.get(org_id=ORG_A_ID, user_id=me)
    assert (membership.role, membership.is_active) == ("ADMIN", True)
    user = User.objects.get(pk=me)
    assert user.password == before and user.must_change_password is False
    # 값이 그대로인 요청은 막지 않는다.
    assert edit(browser, token, me, {"role": "ADMIN", "is_active": True}).status_code == 200
    evidence(
        "A15",
        "자기 자신의 관리자 역할 빼기, 비활성, 비밀번호 재설정은 403 CANNOT_CHANGE_SELF이고 값이 그대로 남는다",
        "403 403 403 403 CANNOT_CHANGE_SELF, 역할 ADMIN 사용 유지, 비밀번호 불변",
        "{} CANNOT_CHANGE_SELF, 역할 {} {} 유지, 비밀번호 {}".format(
            " ".join(str(response.status_code) for response in responses),
            membership.role,
            "사용" if membership.is_active else "비활성",
            "불변" if user.password == before else "변함",
        ),
    )


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("change", [{"role": "SALES"}, {"is_active": False}], ids=["demote", "deactivate"])
def test_two_admins_removing_each_other_at_once_leave_exactly_one_admin(browser, seeded, change, evidence):
    make_admin("admin.one")
    make_admin("admin.two")
    first, first_token = fresh_client("admin.one")
    second, second_token = fresh_client("admin.two")
    clients = [thread_client(first), thread_client(second)]
    first_id, second_id = uid("admin.one"), uid("admin.two")

    responses = run_in_threads(
        [
            lambda: edit(clients[0], first_token, second_id, change),
            lambda: edit(clients[1], second_token, first_id, change),
        ]
    )

    codes = sorted(response.status_code for response in responses)
    assert codes == [200, 403]
    loser = next(response for response in responses if response.status_code == 403)
    assert loser.json()["code"] in ("ROLE_REQUIRED", "MEMBERSHIP_INACTIVE")
    active_admins = Membership.objects.filter(
        org_id=ORG_A_ID, role=Role.ADMIN, is_active=True, user__username__in=["admin.one", "admin.two"]
    ).count()
    assert active_admins == 1
    if "role" in change:
        evidence(
            "A15",
            "두 관리자가 서로의 관리자 역할을 동시에 빼면 하나만 성공하고 조직에는 활성 관리자가 한 명 남는다",
            "200 1건, 403 1건, 활성 관리자 1명",
            f"200 {codes.count(200)}건, 403 {codes.count(403)}건, 활성 관리자 {active_admins}명",
        )


@pytest.mark.django_db(transaction=True)
def test_an_admin_removed_while_adding_cannot_add_afterwards(browser, seeded):
    make_admin("admin.two")
    first, first_token = fresh_client("admin-a")
    second, second_token = fresh_client("admin.two")
    # 첫 관리자가 두 번째 관리자를 내린 뒤, 두 번째 관리자의 이미 열린 세션이 추가를 시도한다.
    assert edit(first, first_token, uid("admin.two"), {"role": "SALES"}).status_code == 200
    assert_problem(add(second, second_token), 403, "ROLE_REQUIRED")
    assert not User.objects.filter(username="minji.yoon").exists()


# ---------- 비밀번호 재설정 ----------


def test_reset_makes_a_new_temporary_password_ends_the_sessions_and_requires_a_change(browser, seeded, evidence):
    make_member("ex.sales")
    admin_token = sign_in(browser, "admin-a")
    target, _ = fresh_client("ex.sales")
    assert target.get(f"/api/v1/organizations/{ORG_A_ID}/orders/").status_code == 200

    response = reset(browser, admin_token, uid("ex.sales"))

    assert response.status_code == 200
    body = response.json()
    assert set(body) == ROW_KEYS | {"temporary_password"}
    password = body["temporary_password"]
    assert TEMP_PASSWORD.match(password) and body["username"] == "ex.sales"
    user = User.objects.get(username="ex.sales")
    assert user.check_password(password) and not user.check_password(PASSWORD) and user.must_change_password is True
    # 이미 로그인해 있던 세션은 끊기고, 새 임시 비밀번호로 들어오면 비밀번호를 바꿔야 한다.
    assert_problem(target.get(f"/api/v1/organizations/{ORG_A_ID}/orders/"), 403, "AUTH_REQUIRED")
    assert login(Client(enforce_csrf_checks=True), "ex.sales", PASSWORD).status_code == 403
    again = Client(enforce_csrf_checks=True)
    assert login(again, "ex.sales", password).json()["must_change_password"] is True
    assert_problem(again.get(f"/api/v1/organizations/{ORG_A_ID}/orders/"), 403, "PASSWORD_CHANGE_REQUIRED")
    evidence(
        "A15",
        "비밀번호 재설정은 새 임시 비밀번호를 한 번 주고 옛 비밀번호와 열려 있던 세션을 끊으며 다시 비밀번호 변경 대기로 둔다",
        "200 새 임시 비밀번호, 옛 비밀번호 로그인 403, 열려 있던 세션 403 AUTH_REQUIRED, 새 비밀번호 로그인 뒤 PASSWORD_CHANGE_REQUIRED",
        "{} 새 임시 비밀번호, 옛 비밀번호 로그인 403, 열려 있던 세션 403 AUTH_REQUIRED, 새 비밀번호 로그인 뒤 PASSWORD_CHANGE_REQUIRED".format(
            response.status_code
        ),
    )


def test_reset_replays_without_a_second_password_and_without_rotating(admin):
    make_member("ex.sales")
    browser, token = admin
    key = new_key()
    first = reset(browser, token, uid("ex.sales"), key=key)
    stored_hash = User.objects.get(username="ex.sales").password

    replay = reset(browser, token, uid("ex.sales"), key=key)

    assert replay.status_code == 200
    assert replay.json() == {**first.json(), "temporary_password": None}
    assert User.objects.get(username="ex.sales").password == stored_hash
    # 새 키는 새 비밀번호다.
    second = reset(browser, token, uid("ex.sales"))
    assert second.json()["temporary_password"] != first.json()["temporary_password"]
    assert all(record.response_body["temporary_password"] is None for record in IdempotencyRecord.objects.all())


def test_reset_works_for_an_inactive_member(admin):
    make_member("ex.sales")
    browser, token = admin
    edit(browser, token, uid("ex.sales"), {"is_active": False})
    assert reset(browser, token, uid("ex.sales")).status_code == 200


# ---------- 여러 조직에 속한 계정, 공개 데모 계정, 아이디 정규화 ----------


def test_reset_is_refused_for_an_account_that_also_belongs_to_another_organization(browser, seeded, evidence):
    # 비밀번호는 계정 하나의 것이다. 한 조직의 관리자가 바꾸면 그 사람의 다른 조직 접근을 넘겨받는다(계정 탈취).
    token = sign_in(browser, "admin-a")
    make_member("dual.user")
    make_member("dual.user", Role.WAREHOUSE, ORG_B_ID)
    before = User.objects.get(username="dual.user").password
    key = new_key()

    response = reset(browser, token, uid("dual.user"), key=key)

    problem = assert_problem(response, 403, "MEMBER_SHARED_ACCOUNT")
    assert set(problem) == PROBLEM_KEYS
    user = User.objects.get(username="dual.user")
    assert user.password == before and user.must_change_password is False
    assert not IdempotencyRecord.objects.filter(key=key).exists()
    # 역할 변경과 비활성은 이 조직의 소속만 바꾸므로 된다.
    assert edit(browser, token, uid("dual.user"), {"role": "WAREHOUSE"}).status_code == 200
    # 다른 조직의 소속이 비활성이어도(소속이 남아 있으면) 같은 계정이다.
    Membership.objects.filter(org_id=ORG_B_ID, user=user).update(is_active=False)
    assert_problem(reset(browser, token, uid("dual.user")), 403, "MEMBER_SHARED_ACCOUNT")
    # 이 조직에만 속한 사람은 그대로 된다.
    make_member("only.here")
    assert reset(browser, token, uid("only.here")).status_code == 200
    evidence(
        "A15",
        "다른 조직에도 속한 계정의 비밀번호 재설정은 403 MEMBER_SHARED_ACCOUNT이고 비밀번호가 바뀌지 않는다(계정 탈취 방지)",
        "403 MEMBER_SHARED_ACCOUNT, 비밀번호 불변, 키 저장 안 함, 이 조직에만 속한 사람은 200",
        f"{response.status_code} {problem['code']}, 비밀번호 {'불변' if user.password == before else '변함'}, 키 저장 안 함, 이 조직에만 속한 사람은 200",
    )


@pytest.mark.parametrize("target", ["sales-a", "warehouse-a", "multi"])
def test_public_demo_accounts_cannot_be_changed_or_reset_by_a_demo_admin(browser, seeded, target, evidence):
    token = sign_in(browser, "admin-a")
    user = User.objects.get(username=target)
    membership = Membership.objects.get(org_id=ORG_A_ID, user=user)
    before = (user.password, user.must_change_password, membership.role, membership.is_active)

    responses = [
        edit(browser, token, user.id, {"role": "ADMIN"}),
        edit(browser, token, user.id, {"is_active": False}),
        reset(browser, token, user.id),
    ]

    for response in responses:
        problem = assert_problem(response, 403, "DEMO_ACCOUNT_PROTECTED")
        assert set(problem) == PROBLEM_KEYS
        assert "공개 데모 계정" in problem["title"]
    user.refresh_from_db()
    membership.refresh_from_db()
    assert (user.password, user.must_change_password, membership.role, membership.is_active) == before
    # 값이 그대로인 요청은 막지 않는다(아무것도 바꾸지 않는다).
    assert edit(browser, token, user.id, {"role": membership.role}).status_code == 200
    if target == "sales-a":
        evidence(
            "A15",
            "공개 데모 계정은 데모 관리자도 역할 변경, 비활성, 비밀번호 재설정을 할 수 없다(403 DEMO_ACCOUNT_PROTECTED)",
            "403 403 403 DEMO_ACCOUNT_PROTECTED, 역할 사용 비밀번호 변경 대기 모두 불변",
            "{} DEMO_ACCOUNT_PROTECTED, 역할 사용 비밀번호 변경 대기 모두 {}".format(
                " ".join(str(response.status_code) for response in responses),
                "불변" if (user.password, user.must_change_password, membership.role, membership.is_active) == before else "변함",
            ),
        )


def test_the_list_marks_demo_accounts_protected_and_new_members_not(browser, seeded):
    token = sign_in(browser, "admin-a")
    add(browser, token)
    rows = {row["username"]: row for row in browser.get(BASE_A).json()["results"]}
    assert {name for name, row in rows.items() if row["is_protected"]} == {"admin-a", "sales-a", "warehouse-a", "multi"}
    assert rows["minji.yoon"]["is_protected"] is False


def test_a_demo_username_in_a_non_demo_organization_is_not_protected(browser, seeded):
    # 보호는 데모 조직의 데모 계정에만 건다. 다른 조직에서 같은 이름의 계정을 따로 만들 수 없으므로(아이디는 유일) 조직 판정만 본다.
    from organizations.demo_accounts import is_demo_member

    assert is_demo_member(uuid_of(ORG_A_ID), "sales-a") is True
    assert is_demo_member(uuid_of(ORG_B_ID), "multi") is True
    assert is_demo_member(uuid_of("c1000000-0000-4000-8000-000000000003"), "sales-a") is False
    assert is_demo_member(uuid_of(ORG_A_ID), "newbie") is False


def uuid_of(value):
    import uuid

    return uuid.UUID(value)


@pytest.mark.parametrize("username", ["ＡＤＭＩＮ-A", "Ａdmin-a", "ｓａｌｅｓ-ａ"])
def test_fullwidth_lookalike_usernames_are_normalized_before_the_uniqueness_check(admin, username, evidence):
    browser, token = admin
    before = User.objects.count()

    response = add(browser, token, {**NEW_MEMBER, "username": username})

    assert_problem(response, 409, "USERNAME_ALREADY_EXISTS")
    assert User.objects.count() == before
    if username.startswith("ＡＤＭＩＮ"):
        evidence(
            "A15",
            "전각 글자로 쓴 아이디(ＡＤＭＩＮ-A)는 NFKC로 맞춘 뒤 중복을 확인해 409 USERNAME_ALREADY_EXISTS다",
            "409 USERNAME_ALREADY_EXISTS, 사용자 수 불변",
            f"{response.status_code} USERNAME_ALREADY_EXISTS, 사용자 수 {'불변' if User.objects.count() == before else '변함'}",
        )


def test_a_fullwidth_username_that_is_free_is_stored_normalized(admin):
    browser, token = admin
    response = add(browser, token, {**NEW_MEMBER, "username": "ＭＩＮＪＩ.Ｙ"})
    assert response.status_code == 201
    assert response.json()["username"] == "MINJI.Y"
    assert User.objects.filter(username="MINJI.Y").exists()


@pytest.mark.parametrize("username", ["민지", "minji윤", "a b", "ｍ인지"])
def test_usernames_are_ascii_only_on_the_server(admin, username):
    browser, token = admin
    problem = assert_problem(add(browser, token, {**NEW_MEMBER, "username": username}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/username"]
    assert "영문, 숫자" in problem["errors"][0]["message"]
