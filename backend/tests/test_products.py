"""1.0 기능 2 상품 API 검증: GET/POST products/, PATCH/DELETE products/{id}/, 사용 안 함 상품의 확정 거절.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 쓰기는 ADMIN만이고 읽기는 모든 역할이다.
등록은 잔고 행(실재고 0, 예약 0)을 함께 만들고, 이력(입고, 주문 품목, 재고 이동)이 생기면 SKU가 잠긴다.
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import threading
import uuid

import pytest
from django.db import connection, connections

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from inventory.models import StockBalance, StockMovement
from order_helpers import make_order
from organizations.models import Membership
from sales.models import OrderStatus, SalesOrder

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_cancel import cancel, confirmed
from test_order_confirm import confirm, receive_direct, snapshot
from test_order_write import MUG, PROBLEM_KEYS, TWL, Raw, create, send, update
from test_receipts import ISO_Z, new_key, other_connection, post, run_in_threads, sign_in, thread_client, wait_until_a_session_waits_on_a_lock

pytestmark = pytest.mark.django_db

BASE_A = f"/api/v1/organizations/{ORG_A_ID}/products/"
BASE_B = f"/api/v1/organizations/{ORG_B_ID}/products/"
ROW_KEYS = {"id", "sku", "name", "is_active", "has_history", "created_at", "default_price", "default_cost", "safety_stock"}
BSK = "BSK-RTN-M"
RUG = "RUG-120-NV"


def product_url(product_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/products/{product_id}/"


def register(client, token, sku="NEW-100-AB", name="새 상품", key=None, org_id=ORG_A_ID):
    base = BASE_A if org_id == ORG_A_ID else BASE_B
    return send(client, token, "post", base, {"sku": sku, "name": name}, key or new_key())


def edit(client, token, product_id, body, key=None, org_id=ORG_A_ID):
    return send(client, token, "patch", product_url(product_id, org_id), body, key or new_key())


def remove(client, token, product_id, key=None, org_id=ORG_A_ID):
    return send(client, token, "delete", product_url(product_id, org_id), Raw(""), key or new_key())


def product_of(sku, org_id=ORG_A_ID):
    return Product.objects.get(org_id=org_id, sku=sku)


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


# ---------- 등록 ----------


def test_register_creates_the_product_and_a_zero_balance_row(admin, evidence):
    browser, token = admin

    response = register(browser, token, sku="  twl-1 00-ab ", name="  극세사 수건 신상  ")

    assert response.status_code == 201
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == ROW_KEYS
    assert body["sku"] == "TWL-100-AB" and body["name"] == "극세사 수건 신상"
    assert body["is_active"] is True and body["has_history"] is False
    assert ISO_Z.match(body["created_at"])
    product = Product.objects.get(id=body["id"])
    assert (str(product.org_id), product.sku, product.is_active) == (ORG_A_ID, "TWL-100-AB", True)
    balance = StockBalance.objects.get(org_id=ORG_A_ID, product=product)
    assert (balance.on_hand, balance.reserved) == (0, 0)
    assert StockMovement.objects.count() == 0
    listed = browser.get(f"/api/v1/organizations/{ORG_A_ID}/stock-balances/", {"sku": "TWL-100"}).json()
    assert [row["product"]["sku"] for row in listed["results"]] == ["TWL-100-AB"]
    evidence(
        "A1",
        "상품 등록은 SKU를 대문자로 정규화하고 잔고 행(실재고 0, 예약 0)을 함께 만들며 재고 목록에 바로 나온다",
        "201 TWL-100-AB, 잔고 0/0, 재고 목록 1행",
        f"{response.status_code} {body['sku']}, 잔고 {balance.on_hand}/{balance.reserved}, 재고 목록 {listed['count']}행",
    )


def test_register_same_sku_is_a_stored_conflict_even_when_only_case_or_spaces_differ(admin, evidence):
    browser, token = admin
    before = (Product.objects.count(), StockBalance.objects.count())
    key = new_key()

    first = register(browser, token, sku="tWl-4080 -gy", key=key)

    problem = assert_problem(first, 409, "SKU_ALREADY_EXISTS")
    assert set(problem) == PROBLEM_KEYS
    assert (Product.objects.count(), StockBalance.objects.count()) == before
    replay = register(browser, token, sku="tWl-4080 -gy", key=key)
    assert replay.status_code == 409 and replay.json() == first.json()
    assert IdempotencyRecord.objects.filter(key=key).count() == 1
    evidence(
        "A1",
        "같은 SKU(대소문자나 공백만 달라도)의 등록은 409 SKU_ALREADY_EXISTS이고 상품과 잔고 행이 늘지 않는다",
        "409 SKU_ALREADY_EXISTS, 행 수 불변",
        f"{first.status_code} {problem['code']}, 행 수 {'불변' if (Product.objects.count(), StockBalance.objects.count()) == before else '변함'}",
    )


def test_same_sku_in_another_organization_is_allowed(browser, seeded):
    token = sign_in(browser, "admin-a")
    response = register(browser, token, sku="CUP-200-WH")
    assert response.status_code == 201
    assert Product.objects.filter(sku="CUP-200-WH").count() == 2


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/sku", "/name"]),
        ({"sku": "", "name": "상품"}, ["/sku"]),
        ({"sku": " \t ", "name": "상품"}, ["/sku"]),
        ({"sku": "A" * 65, "name": "상품"}, ["/sku"]),
        ({"sku": 5, "name": "상품"}, ["/sku"]),
        ({"sku": "A-1", "name": ""}, ["/name"]),
        ({"sku": "A-1", "name": "   "}, ["/name"]),
        ({"sku": "A-1", "name": "가" * 201}, ["/name"]),
        ({"sku": "A-1", "name": None}, ["/name"]),
        ({"sku": "A-1", "name": "줄\n바꿈"}, ["/name"]),
        ({"sku": "A\x00-1", "name": "상품"}, ["/sku"]),
        ({"sku": "A​-1", "name": "상품"}, ["/sku"]),
        ({"sku": "A-1", "name": "상품", "is_active": False}, ["/is_active"]),
        ({"sku": "A-1", "name": "상품", "x": 1}, ["/x"]),
        ({"sku": "", "name": ""}, ["/sku", "/name"]),
    ],
)
def test_register_with_a_bad_body_is_400_and_changes_nothing(admin, body, fields):
    browser, token = admin
    before = snapshot(), Product.objects.count()

    problem = assert_problem(send(browser, token, "post", BASE_A, body, new_key()), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert (snapshot(), Product.objects.count()) == before


def test_register_body_that_is_not_an_object_is_400(admin):
    browser, token = admin
    for raw in ("[]", '"x"', "null", "{"):
        assert_problem(send(browser, token, "post", BASE_A, Raw(raw), new_key()), 400, "INVALID_INPUT")


def test_register_needs_the_idempotency_key(admin):
    browser, token = admin
    problem = assert_problem(send(browser, token, "post", BASE_A, {"sku": "A-1", "name": "상품"}), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "Idempotency-Key"


def test_register_replay_returns_the_stored_201_and_a_different_body_is_a_key_conflict(admin, evidence):
    browser, token = admin
    key = new_key()

    first = register(browser, token, sku="REP-1", key=key)
    replay = register(browser, token, sku="REP-1", key=key)

    assert first.status_code == replay.status_code == 201 and first.json() == replay.json()
    assert Product.objects.filter(sku="REP-1").count() == 1
    assert StockBalance.objects.filter(product__sku="REP-1").count() == 1
    other = register(browser, token, sku="REP-2", key=key)
    assert_problem(other, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert not Product.objects.filter(sku="REP-2").exists()
    evidence(
        "A4",
        "같은 키로 상품 등록을 다시 보내면 같은 201 본문이고 상품과 잔고 행은 하나뿐이며, 본문이 다르면 409 IDEMPOTENCY_KEY_CONFLICT다",
        "201 201 같은 본문, 상품 1, 잔고 1, 다른 본문 409",
        f"{first.status_code} {replay.status_code} {'같은 본문' if first.json() == replay.json() else '다른 본문'}, "
        f"상품 {Product.objects.filter(sku='REP-1').count()}, 잔고 {StockBalance.objects.filter(product__sku='REP-1').count()}, "
        f"다른 본문 {other.status_code}",
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_registrations_of_the_same_sku_create_exactly_one(browser, seeded):
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: register(c, token, sku="RACE-1") for c in clients])

    assert sorted(response.status_code for response in responses) == [201, 409]
    assert Product.objects.filter(org_id=ORG_A_ID, sku="RACE-1").count() == 1
    assert StockBalance.objects.filter(product__sku="RACE-1").count() == 1


# ---------- 권한과 조직 격리 ----------


@pytest.mark.parametrize("username", ["sales-a", "warehouse-a"])
def test_only_admin_may_write_and_other_roles_get_403_with_nothing_changed(browser, seeded, username):
    token = sign_in(browser, username)
    target = product_of(MUG)
    before = snapshot(), Product.objects.count(), list(Product.objects.order_by("id").values())

    assert_problem(register(browser, token), 403, "ROLE_REQUIRED")
    assert_problem(edit(browser, token, target.id, {"name": "바꿈"}), 403, "ROLE_REQUIRED")
    assert_problem(remove(browser, token, target.id), 403, "ROLE_REQUIRED")

    assert (snapshot(), Product.objects.count(), list(Product.objects.order_by("id").values())) == before


@pytest.mark.parametrize("username", ["admin-a", "sales-a", "warehouse-a"])
def test_every_role_reads_the_list(browser, seeded, username):
    sign_in(browser, username)
    data = browser.get(BASE_A).json()
    assert data["count"] == 6 and set(data["results"][0]) == ROW_KEYS


def test_anonymous_and_missing_csrf_are_rejected(browser, seeded):
    assert_problem(browser.get(BASE_A), 403, "AUTH_REQUIRED")
    token = sign_in(browser, "admin-a")
    response = browser.post(
        BASE_A, {"sku": "A-1", "name": "상품"}, content_type="application/json", headers={"Idempotency-Key": new_key()}
    )
    assert_problem(response, 403, "CSRF_FAILED")
    assert not Product.objects.filter(sku="A-1").exists()
    assert token


def test_other_organizations_admin_gets_information_free_404_everywhere(browser, seeded, evidence):
    token = sign_in(browser, "admin-b")
    target = product_of(MUG)  # 조직 a의 상품
    before = snapshot(), list(Product.objects.order_by("id").values())

    responses = [
        browser.get(BASE_A),
        register(browser, token, org_id=ORG_A_ID),
        edit(browser, token, target.id, {"name": "바꿈"}),
        remove(browser, token, target.id),
        # 자기 조직 경로에서 다른 조직의 상품 id를 대는 것도 같다.
        edit(browser, token, target.id, {"name": "바꿈"}, org_id=ORG_B_ID),
        remove(browser, token, target.id, org_id=ORG_B_ID),
    ]

    for response in responses:
        assert_problem(response, 404, "NOT_FOUND")
        assert str(ORG_A_ID) not in response.content.decode() and "새봄유통" not in response.content.decode()
    assert (snapshot(), list(Product.objects.order_by("id").values())) == before
    evidence(
        "A5",
        "다른 조직 계정의 상품 조회, 등록, 수정, 삭제는 두 조직 경로 모두 정보 없는 404이고 두 조직의 데이터는 그대로다",
        "404 NOT_FOUND x6, 데이터 불변",
        f"{responses[0].status_code} {responses[0].json()['code']} x{len(responses)}, 데이터 불변",
    )


def test_malformed_product_id_is_404(admin):
    browser, token = admin
    assert_problem(edit(browser, token, "not-a-uuid", {"name": "바꿈"}), 404, "NOT_FOUND")
    assert_problem(remove(browser, token, "not-a-uuid"), 404, "NOT_FOUND")


# ---------- 목록 ----------


def test_list_rows_search_status_filter_and_has_history(admin):
    browser, token = admin
    receive_direct(TWL, 4)
    Product.objects.filter(org_id=ORG_A_ID, sku=BSK).update(is_active=False)

    rows = browser.get(BASE_A).json()["results"]
    by_sku = {row["sku"]: row for row in rows}
    assert len(rows) == 6
    assert by_sku[TWL]["has_history"] is True and by_sku[MUG]["has_history"] is False
    assert by_sku[BSK]["is_active"] is False and by_sku[MUG]["is_active"] is True

    assert [row["sku"] for row in browser.get(BASE_A, {"status": "INACTIVE"}).json()["results"]] == [BSK]
    active = browser.get(BASE_A, {"status": "ACTIVE"}).json()
    assert active["count"] == 5 and BSK not in [row["sku"] for row in active["results"]]
    # 검색은 SKU 앞부분(대소문자 무시) 또는 상품명 부분 일치다.
    assert [row["sku"] for row in browser.get(BASE_A, {"q": "mug"}).json()["results"]] == [MUG]
    assert [row["sku"] for row in browser.get(BASE_A, {"q": "머그"}).json()["results"]] == [MUG]
    assert [row["sku"] for row in browser.get(BASE_A, {"q": "베개"}).json()["results"]] == ["PLW-5070-BG"]
    assert browser.get(BASE_A, {"q": "RTN"}).json()["count"] == 0
    assert browser.get(BASE_A, {"q": "%"}).json()["count"] == 0


@pytest.mark.parametrize("query", [{"status": "ALL"}, {"status": ""}, {"ordering": "oldest"}, {"q": "a\x00b"}, {"q": "가" * 201}])
def test_list_rejects_bad_filters(admin, query):
    browser, _ = admin
    assert_problem(browser.get(BASE_A, query), 400, "INVALID_INPUT")


def test_newest_ordering_puts_the_latest_registration_first_and_pages_with_cursors(admin):
    browser, token = admin
    for index in range(3):
        assert register(browser, token, sku=f"NEW-{index}").status_code == 201

    first = browser.get(BASE_A, {"ordering": "newest", "page_size": 2}).json()
    assert [row["sku"] for row in first["results"]] == ["NEW-2", "NEW-1"]
    second = browser.get(BASE_A, {"ordering": "newest", "page_size": 2, "cursor": first["next_cursor"]}).json()
    assert second["results"][0]["sku"] == "NEW-0"
    # 다른 정렬의 cursor는 쓸 수 없다.
    assert_problem(browser.get(BASE_A, {"page_size": 2, "cursor": first["next_cursor"]}), 400, "INVALID_INPUT")
    # 기본 정렬은 SKU 오름차순이다.
    assert browser.get(BASE_A).json()["results"][0]["sku"] == "BSK-RTN-M"


def test_inactive_products_leave_the_stock_balance_list_but_not_the_product_list(admin, evidence):
    browser, token = admin
    stock = f"/api/v1/organizations/{ORG_A_ID}/stock-balances/"
    assert browser.get(stock).json()["count"] == 6

    response = edit(browser, token, product_of(BSK).id, {"is_active": False})

    assert response.status_code == 200 and response.json()["is_active"] is False
    listed = browser.get(stock).json()
    assert listed["count"] == 5 and BSK not in [row["product"]["sku"] for row in listed["results"]]
    assert browser.get(stock, {"q": "라탄"}).json()["count"] == 0
    assert browser.get(BASE_A).json()["count"] == 6
    evidence(
        "A1",
        "사용 안 함 상품은 재고 잔고 목록(SKU 선택 모달이 읽는다)에서 빠지고 상품 목록에는 남는다",
        "재고 목록 5행(BSK 없음), 상품 목록 6행",
        f"재고 목록 {listed['count']}행({'BSK 있음' if BSK in [r['product']['sku'] for r in listed['results']] else 'BSK 없음'}), "
        f"상품 목록 {browser.get(BASE_A).json()['count']}행",
    )
    again = edit(browser, token, product_of(BSK).id, {"is_active": True})
    assert again.json()["is_active"] is True and browser.get(stock).json()["count"] == 6


# ---------- 수정 ----------


def test_name_can_always_be_changed_even_with_history(admin):
    browser, token = admin
    receive_direct(TWL, 3)
    target = product_of(TWL)

    response = edit(browser, token, target.id, {"name": "  새 이름  "})

    assert response.status_code == 200
    assert response.json()["name"] == "새 이름" and response.json()["has_history"] is True
    target.refresh_from_db()
    assert target.name == "새 이름" and target.sku == TWL


def test_sku_can_change_while_there_is_no_history_and_is_normalized(admin):
    browser, token = admin
    target = product_of(MUG)

    response = edit(browser, token, target.id, {"sku": " mug-350 -cr2 "})

    assert response.status_code == 200 and response.json()["sku"] == "MUG-350-CR2"
    target.refresh_from_db()
    assert target.sku == "MUG-350-CR2"


@pytest.mark.parametrize("kind", ["receipt", "draft", "confirmed"])
def test_sku_is_locked_once_any_receipt_order_line_or_movement_exists(admin, kind, evidence):
    browser, token = admin
    if kind == "receipt":
        receive_direct(MUG, 2)
    elif kind == "draft":
        make_order(ORG_A_ID, [(MUG, 1)])
    else:
        confirmed((MUG, 1))
    target = product_of(MUG)
    before = snapshot(), Product.objects.count()
    key = new_key()

    response = edit(browser, token, target.id, {"sku": "OTHER-1", "name": "함께 보낸 이름"}, key)

    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert problem["errors"] == [{"field": "/sku", "message": "입고·주문 이력이 있어 SKU를 바꿀 수 없습니다."}]
    target.refresh_from_db()
    assert target.sku == MUG and target.name != "함께 보낸 이름"
    assert (snapshot(), Product.objects.count()) == before
    # 거절된 400은 저장되지 않아 같은 키를 다시 쓸 수 있다.
    assert edit(browser, token, target.id, {"name": "이름만"}, key).status_code == 200
    if kind == "receipt":
        evidence(
            "A1",
            "이력(입고, 주문 품목, 재고 이동)이 있는 상품의 SKU 수정은 400(/sku)이고 상품은 바뀌지 않는다",
            "400 INVALID_INPUT /sku, SKU 불변",
            f"{response.status_code} {problem['code']} {problem['errors'][0]['field']}, SKU {'불변' if target.sku == MUG else '변함'}",
        )


def test_sending_the_same_sku_when_locked_is_not_an_error(admin):
    browser, token = admin
    receive_direct(MUG, 2)
    response = edit(browser, token, product_of(MUG).id, {"sku": "mug-350-cr", "name": "이름 변경"})
    assert response.status_code == 200 and response.json()["name"] == "이름 변경"


def test_changing_to_a_sku_another_product_uses_is_a_stored_conflict(admin):
    browser, token = admin
    target = product_of(MUG)
    key = new_key()

    first = edit(browser, token, target.id, {"sku": "twl-4080-gy"}, key)

    assert_problem(first, 409, "SKU_ALREADY_EXISTS")
    target.refresh_from_db()
    assert target.sku == MUG
    replay = edit(browser, token, target.id, {"sku": "twl-4080-gy"}, key)
    assert replay.status_code == 409 and replay.json() == first.json()


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, [""]),
        ({"sku": ""}, ["/sku"]),
        ({"name": "   "}, ["/name"]),
        ({"name": 3}, ["/name"]),
        ({"is_active": "false"}, ["/is_active"]),
        ({"is_active": 0}, ["/is_active"]),
        ({"id": "x"}, ["/id"]),
        ({"name": "상품", "created_at": "2020-01-01T00:00:00Z"}, ["/created_at"]),
    ],
)
def test_update_with_a_bad_body_is_400(admin, body, fields):
    browser, token = admin
    before = list(Product.objects.order_by("id").values())
    problem = assert_problem(edit(browser, token, product_of(MUG).id, body), 400, "INVALID_INPUT")
    assert sorted(error["field"] for error in problem["errors"]) == fields
    assert list(Product.objects.order_by("id").values()) == before


def test_update_of_an_unknown_product_is_404_and_stores_no_key(admin):
    browser, token = admin
    key = new_key()
    assert_problem(edit(browser, token, "00000000-0000-4000-8000-000000000000", {"name": "x"}, key), 404, "NOT_FOUND")
    assert not IdempotencyRecord.objects.filter(key=key).exists()


def test_update_replay_returns_the_stored_response_and_a_different_body_conflicts(admin):
    browser, token = admin
    target = product_of(MUG)
    key = new_key()
    first = edit(browser, token, target.id, {"name": "첫 이름"}, key)
    Product.objects.filter(id=target.id).update(name="다른 곳에서 바꿈")

    replay = edit(browser, token, target.id, {"name": "첫 이름"}, key)

    assert replay.status_code == 200 and replay.json() == first.json()
    assert Product.objects.get(id=target.id).name == "다른 곳에서 바꿈"
    assert_problem(edit(browser, token, target.id, {"name": "둘째 이름"}, key), 409, "IDEMPOTENCY_KEY_CONFLICT")


# ---------- 사용 안 함 ----------


def test_deactivate_is_blocked_while_a_reservation_remains_and_works_after_cancel(admin, evidence):
    browser, token = admin
    order = confirmed((TWL, 3))
    target = product_of(TWL)
    before = snapshot()
    key = new_key()

    blocked = edit(browser, token, target.id, {"is_active": False}, key)

    problem = assert_problem(blocked, 409, "PRODUCT_HAS_RESERVATION")
    assert problem["reserved_quantity"] == 3
    target.refresh_from_db()
    assert target.is_active is True
    assert snapshot()[:4] == before[:4] and snapshot()[4] == before[4] + 1
    replay = edit(browser, token, target.id, {"is_active": False}, key)
    assert replay.status_code == 409 and replay.json() == blocked.json()
    evidence(
        "A2b",
        "예약이 남은 상품은 사용 안 함으로 바꿀 수 없다(409 PRODUCT_HAS_RESERVATION, 예약 수량을 알려 준다)",
        "409 PRODUCT_HAS_RESERVATION reserved_quantity 3, 상품은 사용 중",
        f"{blocked.status_code} {problem['code']} reserved_quantity {problem['reserved_quantity']}, "
        f"상품은 {'사용 중' if target.is_active else '사용 안 함'}",
    )

    assert cancel(browser, token, order.id, 2).status_code == 200
    done = edit(browser, token, target.id, {"is_active": False})
    assert done.status_code == 200 and done.json()["is_active"] is False
    # 같은 값으로 다시 보내도 오류가 아니다.
    assert edit(browser, token, target.id, {"is_active": False}).status_code == 200


def test_shipped_orders_leave_no_reservation_so_the_product_can_be_deactivated(admin):
    browser, token = admin
    make_order(ORG_A_ID, [(TWL, 2)], status="SHIPPED")
    assert StockBalance.objects.get(product__sku=TWL, org_id=ORG_A_ID).reserved == 0
    assert edit(browser, token, product_of(TWL).id, {"is_active": False}).status_code == 200


# ---------- 삭제 ----------


def test_delete_removes_a_product_without_history_and_its_balance_row(admin, evidence):
    browser, token = admin
    target = product_of(MUG)
    other_count = Product.objects.count() - 1
    key = new_key()

    response = remove(browser, token, target.id, key)

    assert response.status_code == 200 and response.json() == {"id": str(target.id), "sku": MUG}
    assert not Product.objects.filter(id=target.id).exists()
    assert not StockBalance.objects.filter(product_id=target.id).exists()
    assert Product.objects.count() == other_count
    # 지운 뒤의 같은 키 재시도는 저장된 200이고, 다른 키는 404다.
    replay = remove(browser, token, target.id, key)
    assert replay.status_code == 200 and replay.json() == response.json()
    assert_problem(remove(browser, token, target.id), 404, "NOT_FOUND")
    evidence(
        "A1",
        "이력이 없는 상품의 삭제는 상품과 잔고 행을 지우고, 같은 키 재시도는 같은 200이다",
        "200 {id, sku}, 상품 0행 잔고 0행, 같은 키 200",
        f"{response.status_code} {{id, sku}}, 상품 {Product.objects.filter(id=target.id).count()}행 "
        f"잔고 {StockBalance.objects.filter(product_id=target.id).count()}행, 같은 키 {replay.status_code}",
    )


@pytest.mark.parametrize("kind", ["receipt", "draft", "confirmed", "shipped"])
def test_delete_is_blocked_by_any_history_and_changes_nothing(admin, kind):
    browser, token = admin
    if kind == "receipt":
        receive_direct(MUG, 2)
    elif kind == "draft":
        make_order(ORG_A_ID, [(MUG, 1)])
    elif kind == "confirmed":
        confirmed((MUG, 1))
    else:
        make_order(ORG_A_ID, [(MUG, 1)], status="SHIPPED")
    target = product_of(MUG)
    before = snapshot(), list(Product.objects.order_by("id").values())
    key = new_key()

    response = remove(browser, token, target.id, key)

    problem = assert_problem(response, 409, "PRODUCT_HAS_HISTORY")
    assert set(problem) == PROBLEM_KEYS
    assert Product.objects.filter(id=target.id).exists()
    assert list(Product.objects.order_by("id").values()) == before[1]
    assert snapshot()[:4] == before[0][:4]
    replay = remove(browser, token, target.id, key)
    assert replay.status_code == 409 and replay.json() == response.json()


def test_delete_with_a_nonzero_balance_but_no_history_is_blocked(admin):
    browser, token = admin
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=MUG).update(on_hand=5)
    assert_problem(remove(browser, token, product_of(MUG).id), 409, "PRODUCT_HAS_HISTORY")
    assert Product.objects.filter(org_id=ORG_A_ID, sku=MUG).exists()


# ---------- 사용 안 함 상품과 확정 ----------


def inactive_draft(browser, token):
    """MUG를 사용 안 함으로 바꾼 뒤에도 저장된 초안 주문(품목 TWL, MUG)을 돌려준다."""
    receive_direct(TWL, 10)
    receive_direct(MUG, 10)
    order = make_order(ORG_A_ID, [(TWL, 2), (MUG, 3)])
    assert edit(browser, token, product_of(MUG).id, {"is_active": False}).status_code == 200
    return order


def test_a_draft_with_an_inactive_product_can_be_saved_but_not_confirmed(admin, evidence):
    browser, token = admin
    order = inactive_draft(browser, token)
    before = snapshot()
    key = new_key()

    response = confirm(browser, token, order.id, 1, key)

    problem = assert_problem(response, 409, "PRODUCT_INACTIVE")
    assert problem["products"] == [{"id": str(product_of(MUG).id), "sku": MUG}]
    assert problem["status"] == 409 and set(problem) == PROBLEM_KEYS | {"products"}
    order = SalesOrder.objects.get(id=order.id)
    assert (order.status, order.version) == (OrderStatus.DRAFT, 1)
    after = snapshot()
    # 주문, 품목, 잔고, 원장은 그대로이고 저장된 409(키 행)만 늘었다.
    assert after[:4] == before[:4] and after[4] == before[4] + 1
    replay = confirm(browser, token, order.id, 1, key)
    assert replay.status_code == 409 and replay.json() == response.json()
    evidence(
        "A3",
        "사용 안 함 상품이 든 초안의 확정은 409 PRODUCT_INACTIVE와 해당 SKU 목록이고 주문, 잔고, 원장은 변하지 않는다",
        "409 PRODUCT_INACTIVE [MUG-350-CR], DRAFT v1 유지, 잔고와 원장 불변",
        f"{response.status_code} {problem['code']} [{', '.join(item['sku'] for item in problem['products'])}], "
        f"{order.status} v{order.version} 유지, 잔고와 원장 {'불변' if after[:4] == before[:4] else '변함'}",
    )


def test_inactive_check_comes_before_the_stock_check_and_lists_every_inactive_sku_in_sku_order(admin):
    browser, token = admin
    order = make_order(ORG_A_ID, [(TWL, 50), (MUG, 50), (BSK, 1)])
    for sku in (TWL, MUG):
        Product.objects.filter(org_id=ORG_A_ID, sku=sku).update(is_active=False)

    problem = assert_problem(confirm(browser, token, order.id, 1), 409, "PRODUCT_INACTIVE")

    assert [item["sku"] for item in problem["products"]] == [MUG, TWL]


def test_state_conflict_is_decided_before_the_inactive_check(admin):
    browser, token = admin
    order = inactive_draft(browser, token)
    problem = assert_problem(confirm(browser, token, order.id, 7), 409, "ORDER_STATE_CONFLICT")
    assert problem["current_version"] == 1


def test_reactivating_the_product_lets_the_same_draft_confirm(admin):
    browser, token = admin
    order = inactive_draft(browser, token)
    assert_problem(confirm(browser, token, order.id, 1), 409, "PRODUCT_INACTIVE")

    assert edit(browser, token, product_of(MUG).id, {"is_active": True}).status_code == 200

    response = confirm(browser, token, order.id, 1)
    assert response.status_code == 200 and response.json()["status"] == "CONFIRMED"
    assert StockBalance.objects.get(org_id=ORG_A_ID, product__sku=MUG).reserved == 3


def test_a_draft_with_an_inactive_product_can_be_created_and_edited(browser, seeded):
    token = sign_in(browser, "sales-a")
    Product.objects.filter(org_id=ORG_A_ID, sku=MUG).update(is_active=False)

    created = create(browser, token, [(TWL, 1), (MUG, 2)])
    assert created.status_code == 201
    saved = update(browser, token, created.json()["id"], [(MUG, 4)], version=1)
    assert saved.status_code == 200 and saved.json()["lines"][0]["quantity"] == 4


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("round_", range(3))
def test_deactivate_and_confirm_racing_leave_exactly_one_winner_without_a_deadlock(browser, seeded, round_, evidence):
    token = sign_in(browser, "admin-a")
    receive_direct(TWL, 5)
    order = make_order(ORG_A_ID, [(TWL, 2)])
    target = product_of(TWL)
    clients = [thread_client(browser) for _ in range(2)]

    confirm_response, deactivate_response = run_in_threads(
        [
            lambda: confirm(clients[0], token, order.id, 1),
            lambda: edit(clients[1], token, target.id, {"is_active": False}),
        ]
    )

    target.refresh_from_db()
    balance = StockBalance.objects.get(org_id=ORG_A_ID, product_id=target.id)
    if confirm_response.status_code == 200:
        # 확정이 먼저: 예약이 생겼으므로 사용 안 함은 막힌다.
        assert_problem(deactivate_response, 409, "PRODUCT_HAS_RESERVATION")
        assert target.is_active is True and balance.reserved == 2
        winner = "확정"
    else:
        # 사용 안 함이 먼저: 확정이 막힌다.
        assert_problem(confirm_response, 409, "PRODUCT_INACTIVE")
        assert deactivate_response.status_code == 200
        assert target.is_active is False and balance.reserved == 0
        winner = "사용 안 함"
    assert SalesOrder.objects.get(id=order.id).status in (OrderStatus.CONFIRMED, OrderStatus.DRAFT)
    # 어느 쪽이든 "사용 안 함인데 예약이 남은 상품"은 생기지 않는다.
    assert not (target.is_active is False and balance.reserved > 0)
    if round_ == 0:
        evidence(
            "A2b",
            "상품 사용 안 함 전환과 같은 상품이 든 주문 확정이 동시에 오면 정확히 한쪽만 200이고 다른 쪽은 409이며 사용 안 함인데 예약이 남은 상품은 생기지 않는다",
            "200 1건, 409 1건, 사용 안 함이면서 예약 남음 0건",
            f"200 {[confirm_response.status_code, deactivate_response.status_code].count(200)}건, "
            f"409 {[confirm_response.status_code, deactivate_response.status_code].count(409)}건, "
            f"사용 안 함이면서 예약 남음 {int(not target.is_active and balance.reserved > 0)}건",
        )


def test_every_product_has_a_creation_time_and_is_active_by_default(browser, seeded):
    sign_in(browser, "admin-a")
    rows = browser.get(BASE_A).json()["results"]
    assert all(ISO_Z.match(row["created_at"]) and row["is_active"] for row in rows)
    with connection.cursor() as cursor:
        # 열 기본값이 DB에 있어야 마이그레이션 때 기존 행과 ORM 밖의 INSERT가 모두 채워진다.
        cursor.execute(
            "SELECT column_name, column_default FROM information_schema.columns "
            "WHERE table_name = 'catalog_product' AND column_name IN ('is_active', 'created_at')"
        )
        assert all(default is not None for _, default in cursor.fetchall())


# ---------- 재고 잔고 목록의 사용 안 함 상품(주문 상세의 참고 수량) ----------

STOCK_A = f"/api/v1/organizations/{ORG_A_ID}/stock-balances/"


def test_stock_balances_can_include_inactive_products_on_request_and_say_which_are_inactive(admin):
    browser, _ = admin
    Product.objects.filter(org_id=ORG_A_ID, sku=BSK).update(is_active=False)

    default = browser.get(STOCK_A).json()
    assert default["count"] == 5 and all(row["is_active"] is True for row in default["results"])
    included = browser.get(STOCK_A, {"include_inactive": "1", "sku": "BSK"}).json()
    assert [(row["product"]["sku"], row["is_active"]) for row in included["results"]] == [(BSK, False)]
    assert browser.get(STOCK_A, {"include_inactive": "true"}).json()["count"] == 6
    assert browser.get(STOCK_A, {"sku": "BSK"}).json()["count"] == 0


@pytest.mark.parametrize("value", ["0", "yes", ""])
def test_include_inactive_accepts_only_1_or_true(admin, value):
    browser, _ = admin
    problem = assert_problem(browser.get(STOCK_A, {"include_inactive": value}), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "/include_inactive"


# ---------- 삭제와 FK 삽입의 경합(리뷰 3) ----------


def run_in_thread(job):
    outcome = []
    thread = threading.Thread(target=lambda: (outcome.append(job()), connections.close_all()))
    thread.start()
    return thread, outcome


def finish(thread, holder, outcome):
    holder.commit()
    holder.close()
    thread.join(timeout=15)
    assert not thread.is_alive()
    return outcome[0]


@pytest.mark.django_db(transaction=True)
def test_delete_waits_for_an_uncommitted_receipt_insert_and_then_refuses_instead_of_failing_on_the_foreign_key(browser, seeded, evidence):
    token = sign_in(browser, "admin-a")
    target = product_of(MUG)
    user = Membership.objects.get(org_id=ORG_A_ID, user__username="admin-a").user
    holder = other_connection()
    # 다른 요청이 이 상품의 입고를 넣었지만 아직 커밋하지 않았다(FK 검사가 상품 행에 KEY SHARE를 쥔다).
    holder.execute(
        "INSERT INTO inventory_receipt (id, org_id, receipt_no, product_id, quantity, received_by_user_id) VALUES (%s, %s, 'RC-HOLD-1', %s, 1, %s)",
        [uuid.uuid4(), ORG_A_ID, target.id, user.id],
    )
    client = thread_client(browser)
    thread, outcome = run_in_thread(lambda: remove(client, token, target.id))
    try:
        wait_until_a_session_waits_on_a_lock()
    finally:
        response = finish(thread, holder, outcome)

    problem = assert_problem(response, 409, "PRODUCT_HAS_HISTORY")
    assert Product.objects.filter(id=target.id).exists()
    evidence(
        "A2b",
        "커밋 전의 입고(FK 삽입)가 있는 상품의 삭제는 삽입이 끝나길 기다린 뒤 이력을 다시 보고 409 PRODUCT_HAS_HISTORY로 거절한다(500이 아니다)",
        "409 PRODUCT_HAS_HISTORY, 상품 남음",
        f"{response.status_code} {problem['code']}, 상품 {'남음' if Product.objects.filter(id=target.id).exists() else '없어짐'}",
    )


@pytest.mark.django_db(transaction=True)
def test_receipt_after_a_delete_in_flight_is_a_plain_404_not_a_500(browser, seeded):
    token = sign_in(browser, "admin-a")
    target = product_of(MUG)
    holder = other_connection()
    # 삭제 요청이 상품과 잔고를 지웠지만 아직 커밋하지 않았다.
    holder.execute("DELETE FROM inventory_stockbalance WHERE product_id = %s", [target.id])
    holder.execute("DELETE FROM catalog_product WHERE id = %s", [target.id])
    client = thread_client(browser)
    url = f"/api/v1/organizations/{ORG_A_ID}/receipts/"
    thread, outcome = run_in_thread(lambda: post(client, token, url, {"product_id": str(target.id), "quantity": 3}, new_key()))
    try:
        wait_until_a_session_waits_on_a_lock()
    finally:
        response = finish(thread, holder, outcome)

    assert_problem(response, 404, "NOT_FOUND")
    assert not Product.objects.filter(id=target.id).exists()


@pytest.mark.django_db(transaction=True)
def test_draft_after_a_delete_in_flight_is_a_plain_404_not_a_500(browser, seeded):
    token = sign_in(browser, "admin-a")
    target = product_of(MUG)
    holder = other_connection()
    holder.execute("DELETE FROM inventory_stockbalance WHERE product_id = %s", [target.id])
    holder.execute("DELETE FROM catalog_product WHERE id = %s", [target.id])
    client = thread_client(browser)
    thread, outcome = run_in_thread(lambda: send(client, token, "post", f"/api/v1/organizations/{ORG_A_ID}/orders/", {"lines": [{"product_id": str(target.id), "quantity": 1}]}, new_key()))
    try:
        wait_until_a_session_waits_on_a_lock()
    finally:
        response = finish(thread, holder, outcome)

    assert_problem(response, 404, "NOT_FOUND")


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("round_", range(3))
def test_delete_racing_a_receipt_or_a_draft_ends_in_200_or_409_never_500(browser, seeded, round_):
    token = sign_in(browser, "admin-a")
    target = product_of(MUG)
    clients = [thread_client(browser) for _ in range(3)]
    url = f"/api/v1/organizations/{ORG_A_ID}/"

    deleted, received, drafted = run_in_threads(
        [
            lambda: remove(clients[0], token, target.id),
            lambda: post(clients[1], token, url + "receipts/", {"product_id": str(target.id), "quantity": 2}, new_key()),
            lambda: send(clients[2], token, "post", url + "orders/", {"lines": [{"product_id": str(target.id), "quantity": 1}]}, new_key()),
        ]
    )

    assert deleted.status_code in (200, 409) and received.status_code in (201, 404) and drafted.status_code in (201, 404)
    gone = not Product.objects.filter(id=target.id).exists()
    # 지워졌으면 입고와 초안은 모두 404였고, 남았으면 삭제는 409이고 이력이 있다.
    if gone:
        assert deleted.status_code == 200
    else:
        assert deleted.status_code == 409
        assert_problem(deleted, 409, "PRODUCT_HAS_HISTORY")
    assert (received.status_code == 201) or (drafted.status_code == 201) or gone
