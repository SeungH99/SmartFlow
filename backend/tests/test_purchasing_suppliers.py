"""2.0 I-6 공급처 API 검증: GET/POST suppliers/, PATCH suppliers/{id}/.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 쓰기는 ADMIN과 WAREHOUSE이고 읽기는 모든 역할이다(1-H).
이름은 조직 안에서 유일하고 대소문자를 구별한다. 지우는 기능은 없다(사용 안 함으로 바꾼다).
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import uuid

import pytest

from idempotency.models import IdempotencyRecord
from purchasing.models import Supplier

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

BASE_A = f"/api/v1/organizations/{ORG_A_ID}/suppliers/"
BASE_B = f"/api/v1/organizations/{ORG_B_ID}/suppliers/"
ROW_KEYS = {"id", "name", "contact_name", "contact_memo", "is_active", "created_at"}


def supplier_url(supplier_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/suppliers/{supplier_id}/"


def register(client, token, name="새 공급처", contact_name=None, contact_memo=None, key=None, org_id=ORG_A_ID):
    body = {"name": name}
    if contact_name is not None:
        body["contact_name"] = contact_name
    if contact_memo is not None:
        body["contact_memo"] = contact_memo
    return send(client, token, "post", BASE_A if org_id == ORG_A_ID else BASE_B, body, key or new_key())


def edit(client, token, supplier_id, body, key=None, org_id=ORG_A_ID):
    return send(client, token, "patch", supplier_url(supplier_id, org_id), body, key or new_key())


def make_supplier(name, org_id=ORG_A_ID, **extra):
    return Supplier.objects.create(org_id=org_id, name=name, **extra)


@pytest.fixture
def warehouse(browser, seeded):
    return browser, sign_in(browser, "warehouse-a")


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


# ---------- 등록 ----------


def test_register_creates_the_supplier_and_it_shows_in_the_list(warehouse, evidence):
    client, token = warehouse

    response = register(client, token, name="새벽물산", contact_name="윤태오", contact_memo="주 2회 입고")

    assert response.status_code == 201
    body = response.json()
    assert set(body) == ROW_KEYS
    assert body["name"] == "새벽물산"
    assert body["contact_name"] == "윤태오"
    assert body["contact_memo"] == "주 2회 입고"
    assert body["is_active"] is True
    assert ISO_Z.match(body["created_at"])
    assert [row["id"] for row in client.get(BASE_A).json()["results"]] == [body["id"]]
    assert Supplier.objects.get(id=body["id"]).org_id == uuid.UUID(ORG_A_ID)
    evidence(
        "I6",
        "창고 담당이 공급처를 등록하면 목록에 바로 나온다",
        "201, 공급처 1곳",
        f"{response.status_code}, 공급처 {Supplier.objects.count()}곳",
    )


def test_optional_fields_default_to_empty_strings(warehouse):
    client, token = warehouse

    body = register(client, token, name="  메모 없는 공급처  ").json()

    assert (body["name"], body["contact_name"], body["contact_memo"]) == ("메모 없는 공급처", "", "")


def test_same_name_is_a_stored_conflict_even_when_only_edge_spaces_differ(warehouse, evidence):
    client, token = warehouse
    assert register(client, token, name="다온패브릭").status_code == 201
    key = new_key()

    first = register(client, token, name=" 다온패브릭 ", key=key)
    replay = register(client, token, name=" 다온패브릭 ", key=key)

    problem = assert_problem(first, 409, "SUPPLIER_NAME_ALREADY_EXISTS")
    assert set(problem) == PROBLEM_KEYS
    assert replay.status_code == 409 and replay.json() == problem
    assert Supplier.objects.filter(name="다온패브릭").count() == 1
    evidence(
        "I6b",
        "같은 이름의 공급처는 저장되는 409(SUPPLIER_NAME_ALREADY_EXISTS)이고 같은 키로 다시 보내면 같은 응답을 되돌려준다",
        "409, 같은 응답 재생, 공급처 1곳",
        f"{first.status_code}, 같은 응답 재생{'' if replay.json() == problem else ' 아님'}, 공급처 {Supplier.objects.filter(name='다온패브릭').count()}곳",
    )


def test_names_that_differ_only_in_case_are_different_suppliers(warehouse):
    client, token = warehouse
    assert register(client, token, name="ABC물산").status_code == 201
    assert register(client, token, name="abc물산").status_code == 201


def test_same_name_in_another_organization_is_allowed(browser, seeded):
    token = sign_in(browser, "admin-a")
    assert register(browser, token, name="공통 공급처").status_code == 201
    token_b = sign_in(browser, "admin-b")
    assert register(browser, token_b, name="공통 공급처", org_id=ORG_B_ID).status_code == 201
    assert Supplier.objects.filter(name="공통 공급처").count() == 2


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/name"]),
        ({"name": ""}, ["/name"]),
        ({"name": "   "}, ["/name"]),
        ({"name": None}, ["/name"]),
        ({"name": 5}, ["/name"]),
        ({"name": "가" * 201}, ["/name"]),
        ({"name": "줄\n바꿈"}, ["/name"]),
        ({"name": "널\x00문자"}, ["/name"]),
        ({"name": "정상", "contact_name": "가" * 101}, ["/contact_name"]),
        ({"name": "정상", "contact_memo": "가" * 501}, ["/contact_memo"]),
        ({"name": "정상", "is_active": False}, ["/is_active"]),
        ({"name": "정상", "other": 1}, ["/other"]),
    ],
)
def test_register_rejects_malformed_bodies_with_json_pointer_errors_and_stores_nothing(warehouse, body, fields):
    client, token = warehouse

    problem = assert_problem(send(client, token, "post", BASE_A, body, new_key()), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == fields
    assert Supplier.objects.count() == 0 and IdempotencyRecord.objects.count() == 0


@pytest.mark.parametrize("body", [[], "text", 3, None])
def test_register_rejects_a_body_that_is_not_a_json_object(warehouse, body):
    client, token = warehouse
    problem = assert_problem(send(client, token, "post", BASE_A, body, new_key()), 400, "INVALID_INPUT")
    assert problem["errors"] == [{"field": "", "message": "JSON 객체를 입력하세요."}]


def test_register_requires_an_idempotency_key(warehouse):
    client, token = warehouse
    problem = assert_problem(send(client, token, "post", BASE_A, {"name": "키 없음"}), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "Idempotency-Key"
    assert Supplier.objects.count() == 0


def test_same_key_replays_the_stored_201_and_a_different_body_is_a_key_conflict(warehouse):
    client, token = warehouse
    key = new_key()

    first = register(client, token, name="멱등 공급처", key=key)
    replay = register(client, token, name="멱등 공급처", key=key)
    other = register(client, token, name="다른 이름", key=key)

    assert first.status_code == replay.status_code == 201
    assert replay.json() == first.json()
    assert_problem(other, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert Supplier.objects.filter(name="멱등 공급처").count() == 1
    assert not Supplier.objects.filter(name="다른 이름").exists()


@pytest.mark.django_db(transaction=True)
def test_concurrent_registrations_of_the_same_name_create_exactly_one(browser, seeded, evidence):
    token = sign_in(browser, "warehouse-a")
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: register(c, token, name="동시 공급처") for c in clients])

    assert sorted(response.status_code for response in responses) == [201, 409]
    loser = next(response for response in responses if response.status_code == 409)
    assert loser.json()["code"] == "SUPPLIER_NAME_ALREADY_EXISTS"
    assert Supplier.objects.filter(org_id=ORG_A_ID, name="동시 공급처").count() == 1
    evidence(
        "I6c",
        "같은 공급처 이름을 동시에 두 번 등록하면 하나만 만들어지고 다른 하나는 409다",
        "201 · 409, 공급처 1곳",
        f"{' · '.join(str(code) for code in sorted(r.status_code for r in responses))}, 공급처 {Supplier.objects.filter(name='동시 공급처').count()}곳",
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_rename_to_a_taken_name_and_register_create_at_most_one(browser, seeded):
    token = sign_in(browser, "admin-a")
    existing = make_supplier("바꿀 공급처")
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads(
        [
            lambda: register(clients[0], token, name="겹치는 이름"),
            lambda: edit(clients[1], token, existing.id, {"name": "겹치는 이름"}),
        ]
    )

    assert sorted(response.status_code for response in responses) == [200, 409] or sorted(
        response.status_code for response in responses
    ) == [201, 409]
    assert Supplier.objects.filter(org_id=ORG_A_ID, name="겹치는 이름").count() == 1


# ---------- 수정 ----------


def test_edit_changes_name_contact_and_memo_and_returns_the_row(warehouse):
    client, token = warehouse
    target = make_supplier("옛 이름")

    response = edit(client, token, target.id, {"name": "새 이름", "contact_name": "담당", "contact_memo": "메모"})

    assert response.status_code == 200
    assert set(response.json()) == ROW_KEYS
    target.refresh_from_db()
    assert (target.name, target.contact_name, target.contact_memo) == ("새 이름", "담당", "메모")


def test_edit_switches_the_active_flag_both_ways(warehouse):
    client, token = warehouse
    target = make_supplier("끌 공급처")

    assert edit(client, token, target.id, {"is_active": False}).json()["is_active"] is False
    assert edit(client, token, target.id, {"is_active": True}).json()["is_active"] is True


def test_edit_to_the_name_of_another_supplier_is_a_stored_conflict_but_keeping_its_own_name_is_fine(warehouse):
    client, token = warehouse
    make_supplier("이미 있음")
    target = make_supplier("내 이름")

    assert_problem(edit(client, token, target.id, {"name": "이미 있음"}), 409, "SUPPLIER_NAME_ALREADY_EXISTS")
    assert edit(client, token, target.id, {"name": "내 이름", "contact_name": "그대로 이름"}).status_code == 200


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, [""]),
        ({"name": ""}, ["/name"]),
        ({"is_active": "false"}, ["/is_active"]),
        ({"is_active": 0}, ["/is_active"]),
        ({"unknown": 1}, ["/unknown"]),
    ],
)
def test_edit_rejects_malformed_bodies(warehouse, body, fields):
    client, token = warehouse
    target = make_supplier("수정 대상")

    problem = assert_problem(edit(client, token, target.id, body), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == fields


def test_edit_of_a_missing_or_malformed_id_is_a_404_and_stores_no_key(warehouse):
    client, token = warehouse

    assert_problem(edit(client, token, uuid.uuid4(), {"name": "x"}), 404, "NOT_FOUND")
    assert_problem(edit(client, token, "not-a-uuid", {"name": "x"}), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == 0


def test_there_is_no_delete(warehouse):
    client, token = warehouse
    target = make_supplier("지울 수 없음")
    response = send(client, token, "delete", supplier_url(target.id), {"version": 1}, new_key())
    assert response.status_code == 405
    assert Supplier.objects.filter(id=target.id).exists()


# ---------- 목록 ----------


def test_list_is_newest_first_with_a_name_search_status_filter_and_keyset_pages(warehouse):
    client, _ = warehouse
    names = [f"공급처 {index:02d}" for index in range(5)]
    for name in names:
        make_supplier(name)
    Supplier.objects.filter(name="공급처 01").update(is_active=False)

    page = client.get(BASE_A, {"page_size": 2}).json()
    assert [row["name"] for row in page["results"]] == ["공급처 04", "공급처 03"]
    assert page["next_cursor"]
    second = client.get(BASE_A, {"page_size": 2, "cursor": page["next_cursor"]}).json()
    assert [row["name"] for row in second["results"]] == ["공급처 02", "공급처 01"]

    assert [row["name"] for row in client.get(BASE_A, {"q": "공급처 03"}).json()["results"]] == ["공급처 03"]
    assert [row["name"] for row in client.get(BASE_A, {"status": "INACTIVE"}).json()["results"]] == ["공급처 01"]
    assert len(client.get(BASE_A, {"status": "ACTIVE"}).json()["results"]) == 4


@pytest.mark.parametrize("params, field", [({"status": "ALL"}, "/status"), ({"q": "a" * 201}, "/q")])
def test_list_rejects_bad_query_params(warehouse, params, field):
    client, _ = warehouse
    problem = assert_problem(client.get(BASE_A, params), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == field


# ---------- 권한과 조직 격리 ----------


def test_admin_may_write_and_sales_may_read_but_not_write(browser, seeded):
    token = sign_in(browser, "admin-a")
    created = register(browser, token, name="관리자가 만든 공급처")
    assert created.status_code == 201
    assert edit(browser, token, created.json()["id"], {"is_active": False}).status_code == 200

    sales_token = sign_in(browser, "sales-a")
    target = make_supplier("영업이 못 고침")
    before = list(Supplier.objects.order_by("id").values()), IdempotencyRecord.objects.count()

    assert browser.get(BASE_A).status_code == 200
    assert_problem(register(browser, sales_token), 403, "ROLE_REQUIRED")
    assert_problem(edit(browser, sales_token, target.id, {"name": "바꿈"}), 403, "ROLE_REQUIRED")

    assert (list(Supplier.objects.order_by("id").values()), IdempotencyRecord.objects.count()) == before


def test_signed_out_requests_get_403_auth_required(browser, seeded):
    assert_problem(browser.get(BASE_A), 403, "AUTH_REQUIRED")


def test_other_organizations_members_get_information_free_404_and_see_only_their_own_suppliers(browser, seeded, evidence):
    make_supplier("A 조직 공급처")
    make_supplier("B 조직 공급처", org_id=ORG_B_ID)
    token = sign_in(browser, "admin-b")
    own = browser.get(BASE_B).json()["results"]
    foreign_list = browser.get(BASE_A)
    foreign_write = register(browser, token, name="침입", org_id=ORG_A_ID)
    foreign_edit = edit(browser, token, Supplier.objects.get(name="A 조직 공급처").id, {"name": "침입"}, org_id=ORG_A_ID)

    assert [row["name"] for row in own] == ["B 조직 공급처"]
    assert_problem(foreign_list, 404, "NOT_FOUND")
    assert_problem(foreign_write, 404, "NOT_FOUND")
    assert_problem(foreign_edit, 404, "NOT_FOUND")
    # 다른 조직 경로로 보낸 쓰기가 자기 조직의 공급처를 고치지도 못한다.
    own_edit_of_foreign = edit(
        browser, token, Supplier.objects.get(name="A 조직 공급처").id, {"name": "침입"}, org_id=ORG_B_ID
    )
    assert_problem(own_edit_of_foreign, 404, "NOT_FOUND")
    assert Supplier.objects.filter(name="A 조직 공급처").count() == 1
    evidence(
        "I6d",
        "다른 조직의 공급처 목록과 쓰기는 정보를 주지 않는 404이고 자기 조직 경로로 남의 공급처를 고칠 수도 없다",
        "404 · 404 · 404 · 404",
        f"{foreign_list.status_code} · {foreign_write.status_code} · {foreign_edit.status_code} · {own_edit_of_foreign.status_code}",
    )


def test_every_supplier_has_a_creation_time_and_is_active_by_default(warehouse):
    client, token = warehouse
    body = register(client, token, name="기본값").json()
    assert body["is_active"] is True and ISO_Z.match(body["created_at"])


def test_malformed_json_is_400(warehouse):
    client, token = warehouse
    assert_problem(send(client, token, "post", BASE_A, Raw("{"), new_key()), 400, "INVALID_INPUT")
