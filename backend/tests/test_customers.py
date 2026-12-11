"""1.0 기능 4 거래처 API 검증: GET/POST customers/, PATCH customers/{id}/.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 쓰기는 ADMIN과 SALES이고 읽기는 모든 역할이다.
이름은 조직 안에서 유일하고 대소문자를 구별한다. 지우는 기능은 없다(사용 안 함으로 바꾼다).
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import uuid

import pytest

from customers.models import Customer
from idempotency.models import IdempotencyRecord

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_write import PROBLEM_KEYS, Raw, send
from test_receipts import ISO_Z, new_key, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

BASE_A = f"/api/v1/organizations/{ORG_A_ID}/customers/"
BASE_B = f"/api/v1/organizations/{ORG_B_ID}/customers/"
ROW_KEYS = {"id", "name", "contact_name", "contact_memo", "is_active", "created_at"}


def customer_url(customer_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/customers/{customer_id}/"


def register(client, token, name="새 거래처", contact_name=None, contact_memo=None, key=None, org_id=ORG_A_ID):
    body = {"name": name}
    if contact_name is not None:
        body["contact_name"] = contact_name
    if contact_memo is not None:
        body["contact_memo"] = contact_memo
    return send(client, token, "post", BASE_A if org_id == ORG_A_ID else BASE_B, body, key or new_key())


def edit(client, token, customer_id, body, key=None, org_id=ORG_A_ID):
    return send(client, token, "patch", customer_url(customer_id, org_id), body, key or new_key())


def customer_of(name, org_id=ORG_A_ID):
    return Customer.objects.get(org_id=org_id, name=name)


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


# ---------- 등록 ----------


def test_register_creates_the_customer_and_it_shows_in_the_list(admin, evidence):
    browser, token = admin

    response = register(browser, token, name="  새봄 거래처  ", contact_name=" 김담당 ", contact_memo="전화 먼저")

    assert response.status_code == 201
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == ROW_KEYS
    assert (body["name"], body["contact_name"], body["contact_memo"], body["is_active"]) == ("새봄 거래처", "김담당", "전화 먼저", True)
    assert ISO_Z.match(body["created_at"])
    customer = Customer.objects.get(id=body["id"])
    assert (str(customer.org_id), customer.name, customer.is_active) == (ORG_A_ID, "새봄 거래처", True)
    listed = browser.get(BASE_A, {"q": "새봄 거래"}).json()
    assert [row["name"] for row in listed["results"]] == ["새봄 거래처"]
    evidence(
        "A14",
        "거래처 등록은 앞뒤 공백을 자른 이름으로 저장하고 목록에 바로 나온다",
        "201 새봄 거래처, 사용, 목록 1행",
        f"{response.status_code} {body['name']}, {'사용' if body['is_active'] else '사용 안 함'}, 목록 {listed['count']}행",
    )


def test_optional_fields_default_to_empty_strings(admin):
    browser, token = admin

    body = register(browser, token, name="담당자 없는 거래처").json()
    assert (body["contact_name"], body["contact_memo"]) == ("", "")
    body = send(browser, token, "post", BASE_A, {"name": "널 거래처", "contact_name": None, "contact_memo": None}, new_key()).json()
    assert (body["contact_name"], body["contact_memo"]) == ("", "")


def test_same_name_is_a_stored_conflict_even_when_only_edge_spaces_differ(admin, evidence):
    browser, token = admin
    register(browser, token, name="Acme Trading")
    before = Customer.objects.count()
    key = new_key()

    first = register(browser, token, name="  Acme Trading ", key=key)

    problem = assert_problem(first, 409, "CUSTOMER_NAME_ALREADY_EXISTS")
    assert set(problem) == PROBLEM_KEYS
    assert Customer.objects.count() == before
    replay = register(browser, token, name="  Acme Trading ", key=key)
    assert replay.status_code == 409 and replay.json() == first.json()
    assert IdempotencyRecord.objects.filter(key=key).count() == 1
    evidence(
        "A14",
        "같은 이름(앞뒤 공백만 달라도)의 거래처 등록은 409 CUSTOMER_NAME_ALREADY_EXISTS이고 행이 늘지 않는다",
        "409 CUSTOMER_NAME_ALREADY_EXISTS, 행 수 불변",
        f"{first.status_code} {problem['code']}, 행 수 {'불변' if Customer.objects.count() == before else '변함'}",
    )


def test_names_that_differ_only_in_case_are_different_customers(admin, evidence):
    browser, token = admin
    register(browser, token, name="Acme Trading")

    other = register(browser, token, name="acme TRADING")

    assert other.status_code == 201
    names = set(Customer.objects.filter(org_id=ORG_A_ID, name__iexact="acme trading").values_list("name", flat=True))
    assert names == {"Acme Trading", "acme TRADING"}
    evidence(
        "A14",
        "대소문자만 다른 이름은 다른 거래처로 저장된다(대소문자 구별, 2026-12-11 사용자 결정)",
        "201, 2행",
        f"{other.status_code}, {len(names)}행",
    )


def test_same_name_in_another_organization_is_allowed(browser, seeded):
    token = sign_in(browser, "admin-a")
    response = register(browser, token, name="미소유통(가상)")
    assert response.status_code == 201
    assert Customer.objects.filter(name="미소유통(가상)").count() == 2


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/name"]),
        ({"name": ""}, ["/name"]),
        ({"name": " \t "}, ["/name"]),
        ({"name": None}, ["/name"]),
        ({"name": 5}, ["/name"]),
        ({"name": "가" * 201}, ["/name"]),
        ({"name": "줄\n바꿈"}, ["/name"]),
        ({"name": "널\x00문자"}, ["/name"]),
        ({"name": "거래처", "contact_name": "가" * 101}, ["/contact_name"]),
        ({"name": "거래처", "contact_name": 7}, ["/contact_name"]),
        ({"name": "거래처", "contact_memo": "가" * 501}, ["/contact_memo"]),
        ({"name": "거래처", "contact_memo": "한 줄\n두 줄"}, ["/contact_memo"]),
        ({"name": "거래처", "is_active": False}, ["/is_active"]),
        ({"name": "거래처", "org": ORG_B_ID}, ["/org"]),
        ({"name": "", "contact_name": "가" * 101}, ["/name", "/contact_name"]),
    ],
)
def test_register_rejects_malformed_bodies_with_json_pointer_errors_and_stores_nothing(admin, body, fields):
    browser, token = admin
    before = Customer.objects.count(), IdempotencyRecord.objects.count()

    problem = assert_problem(send(browser, token, "post", BASE_A, body, new_key()), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert (Customer.objects.count(), IdempotencyRecord.objects.count()) == before


@pytest.mark.parametrize("body", [Raw("{"), Raw("[]"), Raw('"x"'), Raw("null")])
def test_register_rejects_a_body_that_is_not_a_json_object(admin, body):
    browser, token = admin
    assert_problem(send(browser, token, "post", BASE_A, body, new_key()), 400, "INVALID_INPUT")


def test_register_requires_an_idempotency_key(admin):
    browser, token = admin
    response = send(browser, token, "post", BASE_A, {"name": "키 없음"})
    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "Idempotency-Key"


def test_same_key_replays_the_stored_201_and_a_different_body_is_a_key_conflict(admin, evidence):
    browser, token = admin
    key = new_key()

    first = register(browser, token, name="멱등 거래처", key=key)
    replay = register(browser, token, name="멱등 거래처", key=key)
    other = register(browser, token, name="다른 이름", key=key)

    assert first.status_code == replay.status_code == 201 and replay.json() == first.json()
    assert Customer.objects.filter(name="멱등 거래처").count() == 1
    assert_problem(other, 409, "IDEMPOTENCY_KEY_CONFLICT")
    evidence(
        "A14",
        "같은 키로 거래처 등록을 다시 보내면 같은 201 본문이고 행은 하나뿐이며, 본문이 다르면 409 IDEMPOTENCY_KEY_CONFLICT다",
        "201 201 같은 본문, 거래처 1, 다른 본문 409",
        f"{first.status_code} {replay.status_code} {'같은 본문' if first.json() == replay.json() else '다른 본문'}, "
        f"거래처 {Customer.objects.filter(name='멱등 거래처').count()}, 다른 본문 {other.status_code}",
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_registrations_of_the_same_name_create_exactly_one(browser, seeded):
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: register(c, token, name="동시 거래처") for c in clients])

    assert sorted(response.status_code for response in responses) == [201, 409]
    assert Customer.objects.filter(org_id=ORG_A_ID, name="동시 거래처").count() == 1


# ---------- 수정 ----------


def test_edit_changes_name_contact_and_memo_and_returns_the_row(admin):
    browser, token = admin
    target = customer_of("해든유통(가상)")

    response = edit(browser, token, target.id, {"name": "해든유통 본점", "contact_name": "", "contact_memo": "메모 바꿈"})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == ROW_KEYS and body["id"] == str(target.id)
    assert (body["name"], body["contact_name"], body["contact_memo"]) == ("해든유통 본점", "", "메모 바꿈")
    target.refresh_from_db()
    assert (target.name, target.contact_name, target.contact_memo, target.is_active) == ("해든유통 본점", "", "메모 바꿈", True)


def test_edit_switches_the_active_flag_both_ways(admin):
    browser, token = admin
    target = customer_of("모아마트 본점(가상)")

    off = edit(browser, token, target.id, {"is_active": False})
    assert off.status_code == 200 and off.json()["is_active"] is False
    assert [row["name"] for row in browser.get(BASE_A, {"status": "INACTIVE"}).json()["results"]].count("모아마트 본점(가상)") == 1
    on = edit(browser, token, target.id, {"is_active": True})
    assert on.status_code == 200 and on.json()["is_active"] is True


def test_edit_to_the_name_of_another_customer_is_a_stored_conflict_but_keeping_its_own_name_is_fine(admin):
    browser, token = admin
    target = customer_of("청솔리빙(가상)")
    key = new_key()

    taken = edit(browser, token, target.id, {"name": "하늘정원(가상)"}, key=key)

    assert_problem(taken, 409, "CUSTOMER_NAME_ALREADY_EXISTS")
    assert edit(browser, token, target.id, {"name": "하늘정원(가상)"}, key=key).json() == taken.json()
    target.refresh_from_db()
    assert target.name == "청솔리빙(가상)"
    # 자기 이름을 그대로 보내는 것(앞뒤 공백만 다름)은 허용한다.
    assert edit(browser, token, target.id, {"name": "청솔리빙(가상) "}).status_code == 200
    # 다른 거래처 이름과 대소문자만 다른 이름으로 바꾸는 것도 허용한다.
    register(browser, token, name="Blue Home")
    renamed = edit(browser, token, target.id, {"name": "BLUE HOME"})
    assert renamed.status_code == 200 and renamed.json()["name"] == "BLUE HOME"


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, [""]),
        ({"name": ""}, ["/name"]),
        ({"name": None}, ["/name"]),
        ({"is_active": "yes"}, ["/is_active"]),
        ({"is_active": 1}, ["/is_active"]),
        ({"contact_memo": "가" * 501}, ["/contact_memo"]),
        ({"id": str(uuid.uuid4())}, ["/id"]),
        ({"org": ORG_B_ID}, ["/org"]),
    ],
)
def test_edit_rejects_malformed_bodies(admin, body, fields):
    browser, token = admin
    target = customer_of("보라상회(가상)")
    problem = assert_problem(edit(browser, token, target.id, body), 400, "INVALID_INPUT")
    assert sorted(error["field"] for error in problem["errors"]) == fields


def test_edit_of_a_missing_or_malformed_id_is_a_404_and_stores_no_key(admin):
    browser, token = admin
    before = IdempotencyRecord.objects.count()
    assert_problem(edit(browser, token, uuid.uuid4(), {"name": "없음"}), 404, "NOT_FOUND")
    assert_problem(edit(browser, token, "not-a-uuid", {"name": "없음"}), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == before


def test_there_is_no_delete(admin):
    browser, token = admin
    target = customer_of("해든유통(가상)")
    response = send(browser, token, "delete", customer_url(target.id), Raw(""), new_key())
    assert_problem(response, 405, "METHOD_NOT_ALLOWED")
    assert Customer.objects.filter(id=target.id).exists()


# ---------- 목록 ----------


def test_list_is_newest_first_with_a_name_search_status_filter_and_keyset_pages(admin):
    browser, token = admin
    created = [register(browser, token, name=f"목록 {number:02d}").json() for number in range(5)]

    page = browser.get(BASE_A, {"page_size": 3}).json()
    assert set(page) == {"count", "next_cursor", "previous_cursor", "results"}
    assert page["count"] == Customer.objects.filter(org_id=ORG_A_ID).count()
    assert [row["name"] for row in page["results"]] == ["목록 04", "목록 03", "목록 02"]
    assert page["previous_cursor"] is None and page["next_cursor"]
    second = browser.get(BASE_A, {"page_size": 3, "cursor": page["next_cursor"]}).json()
    assert [row["name"] for row in second["results"]][:2] == ["목록 01", "목록 00"]
    assert second["previous_cursor"]

    found = browser.get(BASE_A, {"q": "  목록 0 "}).json()
    assert found["count"] == 5
    assert browser.get(BASE_A, {"q": "목록 9"}).json()["results"] == []
    found = browser.get(BASE_A, {"q": "록 03"}).json()
    assert [row["name"] for row in found["results"]] == ["목록 03"]
    assert [row["name"] for row in browser.get(BASE_A, {"q": "해든"}).json()["results"]] == ["해든유통(가상)"]
    assert [row["name"] for row in browser.get(BASE_A, {"q": "HAEDEN"}).json()["results"]] == []

    edit(browser, token, created[0]["id"], {"is_active": False})
    inactive = browser.get(BASE_A, {"status": "INACTIVE", "q": "목록"}).json()
    assert [row["name"] for row in inactive["results"]] == ["목록 00"]
    active = browser.get(BASE_A, {"status": "ACTIVE", "q": "목록"}).json()
    assert [row["name"] for row in active["results"]] == ["목록 04", "목록 03", "목록 02", "목록 01"]


def test_list_treats_like_wildcards_in_the_search_as_plain_text(admin):
    browser, token = admin
    register(browser, token, name="100% 거래처")
    register(browser, token, name="언더_바 거래처")
    assert [row["name"] for row in browser.get(BASE_A, {"q": "%"}).json()["results"]] == ["100% 거래처"]
    assert [row["name"] for row in browser.get(BASE_A, {"q": "_"}).json()["results"]] == ["언더_바 거래처"]


@pytest.mark.parametrize(
    "params, field",
    [({"status": "ALL"}, "/status"), ({"status": ""}, "/status"), ({"q": "가" * 201}, "/q"), ({"q": "\x00"}, "/q"), ({"page_size": 0}, "/page_size"), ({"page": 2}, "/page"), ({"cursor": "abc"}, "/cursor")],
)
def test_list_rejects_bad_query_params(admin, params, field):
    browser, _ = admin
    problem = assert_problem(browser.get(BASE_A, params), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == field


# ---------- 권한과 조직 격리 ----------


def test_sales_may_write_too(browser, seeded):
    token = sign_in(browser, "sales-a")
    created = register(browser, token, name="영업이 만든 거래처")
    assert created.status_code == 201
    assert edit(browser, token, created.json()["id"], {"is_active": False}).status_code == 200


def test_warehouse_may_read_but_not_write(browser, seeded):
    token = sign_in(browser, "warehouse-a")
    target = customer_of("해든유통(가상)")
    before = list(Customer.objects.order_by("id").values()), IdempotencyRecord.objects.count()

    assert browser.get(BASE_A).status_code == 200
    assert_problem(register(browser, token), 403, "ROLE_REQUIRED")
    assert_problem(edit(browser, token, target.id, {"name": "바꿈"}), 403, "ROLE_REQUIRED")

    assert (list(Customer.objects.order_by("id").values()), IdempotencyRecord.objects.count()) == before


def test_signed_out_requests_get_403_auth_required(browser, seeded):
    assert_problem(browser.get(BASE_A), 403, "AUTH_REQUIRED")


def test_other_organizations_members_get_information_free_404_and_see_only_their_own_customers(browser, seeded, evidence):
    token = sign_in(browser, "admin-b")
    target = customer_of("해든유통(가상)")
    before = list(Customer.objects.order_by("id").values())

    list_a = browser.get(BASE_A)
    create_a = register(browser, token, name="침입", org_id=ORG_A_ID)
    edit_a = edit(browser, token, target.id, {"name": "침입"}, org_id=ORG_A_ID)
    own = browser.get(BASE_B).json()
    # 같은 id를 자기 조직 경로로 보내도 404다.
    edit_own_path = edit(browser, token, target.id, {"name": "침입"}, org_id=ORG_B_ID)

    for response in (list_a, create_a, edit_a):
        assert_problem(response, 404, "NOT_FOUND")
    assert_problem(edit_own_path, 404, "NOT_FOUND")
    assert {row["name"] for row in own["results"]} == {"미소유통(가상)", "다온마트(가상)"}
    assert list(Customer.objects.order_by("id").values()) == before
    evidence(
        "A14",
        "다른 조직의 거래처 목록, 등록, 수정은 모두 정보 없는 404이고 자기 조직 경로로 남의 거래처 id를 보내도 404다",
        "404 404 404 404, 자기 조직 목록 2행, 행 불변",
        f"{list_a.status_code} {create_a.status_code} {edit_a.status_code} {edit_own_path.status_code}, "
        f"자기 조직 목록 {own['count']}행, 행 {'불변' if list(Customer.objects.order_by('id').values()) == before else '변함'}",
    )


def test_a_multi_org_user_has_the_role_of_each_organization(browser, seeded):
    token = sign_in(browser, "multi")
    assert register(browser, token, name="멀티 영업", org_id=ORG_A_ID).status_code == 201
    assert_problem(register(browser, token, name="멀티 창고", org_id=ORG_B_ID), 403, "ROLE_REQUIRED")
    assert browser.get(BASE_B).status_code == 200


def test_every_customer_has_a_creation_time_and_is_active_by_default(browser, seeded):
    sign_in(browser, "admin-a")
    rows = browser.get(BASE_A).json()["results"]
    assert rows and all(ISO_Z.match(row["created_at"]) for row in rows)
    assert {row["name"]: row["is_active"] for row in rows}["우리집 인테리어(가상)"] is False


def test_name_pre_check_agrees_with_the_case_sensitive_unique_constraint(admin):
    browser, token = admin
    register(browser, token, name="Straße Handel")
    # 대소문자만 다른 이름은 사전 확인과 제약 모두 통과하고(201), 글자가 같은 이름만 409다.
    for name, expected in (("straße handel", 201), ("STRAßE HANDEL", 201), ("Straße Handel", 409)):
        response = register(browser, token, name=name)
        assert response.status_code == expected, name
    # 사전 확인도 같은 기준이다(서비스를 직접 불러 확인).
    from customers import services

    services.ensure_name_free(ORG_A_ID, "STRASSE HANDEL")
    with pytest.raises(Exception) as caught:
        services.ensure_name_free(ORG_A_ID, "STRAßE HANDEL")
    assert getattr(caught.value, "code", None) == "CUSTOMER_NAME_ALREADY_EXISTS"
