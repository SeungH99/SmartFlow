"""T3 Task 4 주문 확정 API 검증: POST orders/{id}/confirm/ (모든 품목의 재고 예약).

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 재고는 원장과 맞게 ORM으로 입고해 두고, 각 테스트는 끝에
"상품별 원장 변화량 합계 == 잔고"와 "CONFIRMED 주문은 품목마다 RESERVE 정확히 1행, DRAFT는 0행"을 확인한다.
동시성과 잠금 시간 초과 테스트는 transaction=True와 별도 DB 연결(스레드, psycopg)을 쓴다.
"""

import json
import re
import uuid

import pytest
from django.db import connection
from django.db.models import F
from django.test import Client
from django.test.utils import CaptureQueriesContext

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from inventory import services as inventory_services
from inventory.models import MovementType, Receipt, StockBalance, StockMovement
from order_helpers import assert_books_balance, direct_receipt_no, make_order  # noqa: F401
from organizations.models import Membership, Role
from sales.models import OrderLine, OrderReturn, OrderReturnLine, SalesOrder, Shipment, ShipmentLine

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_write import (  # noqa: F401
    BSK,
    CONFLICT_KEYS,
    MUG,
    PLW,
    PROBLEM_KEYS,
    TWL,
    Raw,
    counts,
    line_view,
    lines_of,
    patch_url,
    pid,
    sales,
    send,
    update,
)
from test_receipts import (
    ISO_Z,
    new_key,
    other_connection,
    run_in_threads,
    sign_in,
    thread_client,
)

pytestmark = pytest.mark.django_db

MOVEMENTS_A = f"/api/v1/organizations/{ORG_A_ID}/stock-movements/"


# ---------- 보조 함수 ----------


def confirm_url(order_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/orders/{order_id}/confirm/"


def confirm(client, token, order_id, version=1, key=None, org_id=ORG_A_ID):
    return send(client, token, "post", confirm_url(order_id, org_id), {"version": version}, key or new_key())


def receive_direct(sku, quantity, org_id=ORG_A_ID):
    """입고를 원장과 함께 ORM으로 만든다(입고 API를 거치지 않는다). 잔고와 원장이 맞게 유지된다."""
    product = Product.objects.get(org_id=org_id, sku=sku)
    user = Membership.objects.filter(org_id=org_id, is_active=True).first().user
    # 열을 이름 짓는 INSERT다(ORM이 아니라). 마이그레이션 시험이 발주 연결 열(inventory 0013) 전의 스키마로 내려가 있어도 쓸 수 있고, 이전 main 코드의 INSERT와 같은 모양이다.
    receipt_id = uuid.uuid4()
    with connection.cursor() as cursor:
        cursor.execute(
            "INSERT INTO inventory_receipt (id, org_id, receipt_no, product_id, quantity, received_by_user_id) VALUES (%s, %s, %s, %s, %s, %s)",
            [receipt_id, org_id, direct_receipt_no(org_id), product.id, quantity, user.id],
        )
    StockMovement.objects.create(
        org_id=org_id,
        product=product,
        type=MovementType.RECEIPT,
        on_hand_delta=quantity,
        reserved_delta=0,
        actor_user=user,
        receipt_id=receipt_id,
    )
    StockBalance.objects.filter(org_id=org_id, product=product).update(on_hand=F("on_hand") + quantity)


def stock_of(sku, org_id=ORG_A_ID):
    """(on_hand, reserved)."""
    balance = StockBalance.objects.get(org_id=org_id, product__sku=sku)
    return balance.on_hand, balance.reserved


def draft(*pairs, version=1):
    """ORM으로 만든 DRAFT 주문. pairs는 (sku, 수량)이고 순서가 position이다."""
    return make_order(ORG_A_ID, list(pairs), version=version)


def snapshot():
    """주문, 품목, 잔고, 원장 행 전체와 키 행 수. 변화가 없음을 통째로 비교한다."""
    return (
        list(SalesOrder.objects.order_by("id").values()),
        list(OrderLine.objects.order_by("id").values()),
        list(StockBalance.objects.order_by("org_id", "product_id").values()),
        list(StockMovement.objects.order_by("id").values()),
        IdempotencyRecord.objects.count(),
        list(Shipment.objects.order_by("id").values()),
        list(ShipmentLine.objects.order_by("id").values()),
        list(OrderReturn.objects.order_by("id").values()),
        list(OrderReturnLine.objects.order_by("id").values()),
    )


def conflict_of(problem):
    return {key: problem[key] for key in CONFLICT_KEYS}


# ---------- 정상 확정 ----------


def test_confirm_reserves_one_line_and_writes_one_reserve_movement(sales, evidence):
    browser, token = sales
    receive_direct(TWL, 1)
    order = draft((TWL, 1))
    assert stock_of(TWL) == (1, 0)

    response = confirm(browser, token, order.id)

    assert response.status_code == 200
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == {
        "id", "order_no", "status", "version", "customer", "external_order_no", "lines", "order_total", "created_at", "updated_at",
        "confirmed_at", "shipped_at", "cancelled_at", "cancelled_by", "cancel_note", "closed_at", "closed_by", "close_note", "shipments", "returns", "movements_url",
    }  # fmt: skip
    assert body["id"] == str(order.id) and body["status"] == "CONFIRMED" and body["version"] == 2
    assert body["confirmed_at"] == body["updated_at"] and ISO_Z.match(body["confirmed_at"])
    assert body["shipped_at"] is None and body["created_at"] != body["confirmed_at"]
    assert [(line["product"]["sku"], line["quantity"]) for line in body["lines"]] == [(TWL, 1)]

    assert stock_of(TWL) == (1, 1)
    balance = StockBalance.objects.get(org_id=ORG_A_ID, product__sku=TWL)
    order.refresh_from_db()
    movement = StockMovement.objects.get(type=MovementType.RESERVE)
    assert (order.status, order.version) == ("CONFIRMED", 2)
    assert order.confirmed_at == order.updated_at == movement.occurred_at == balance.updated_at
    assert (movement.on_hand_delta, movement.reserved_delta) == (0, 1)
    assert movement.order_line_id == OrderLine.objects.get(order=order).id
    assert movement.actor_user.username == "sales-a"
    assert browser.get(patch_url(order.id)).json() == body

    listed = browser.get(f"{MOVEMENTS_A}?order_id={order.id}").json()
    assert listed["count"] == 1
    row = listed["results"][0]
    assert (row["type"], row["on_hand_delta"], row["reserved_delta"]) == ("RESERVE", 0, 1)
    assert row["actor"]["user_id"] == str(movement.actor_user_id)
    assert row["source"]["type"] == "SALES_ORDER" and row["source"]["order_id"] == str(order.id)
    assert row["occurred_at"] == body["confirmed_at"]
    assert_books_balance()
    evidence(
        "A1",
        "확정이 품목을 예약해 reserved를 올리고 RESERVE 원장 1행을 만든다",
        "200 CONFIRMED v2, on_hand/reserved 1/0 -> 1/1, RESERVE 1행",
        f"{response.status_code} {body['status']} v{body['version']}, on_hand/reserved 1/0 -> "
        f"{stock_of(TWL)[0]}/{stock_of(TWL)[1]}, RESERVE {StockMovement.objects.filter(type='RESERVE').count()}행",
    )


def test_three_lines_write_three_reserve_rows_and_keep_on_hand(sales):
    browser, token = sales
    for sku, quantity in ((TWL, 10), (MUG, 10), (PLW, 10)):
        receive_direct(sku, quantity)
    order = draft((TWL, 3), (PLW, 5), (MUG, 2))

    response = confirm(browser, token, order.id)

    assert response.status_code == 200
    assert [stock_of(sku) for sku in (TWL, PLW, MUG)] == [(10, 3), (10, 5), (10, 2)]
    reserves = StockMovement.objects.filter(type=MovementType.RESERVE)
    assert reserves.count() == 3
    assert {m.occurred_at for m in reserves} == {SalesOrder.objects.get().confirmed_at}
    assert all(m.on_hand_delta == 0 for m in reserves)
    assert sorted(m.reserved_delta for m in reserves) == [2, 3, 5]
    assert browser.get(f"{MOVEMENTS_A}?order_id={order.id}").json()["count"] == 3
    assert_books_balance()


@pytest.mark.parametrize("quantity, status", [(6, 200), (7, 409)])
def test_reservation_boundary_uses_on_hand_minus_existing_reserved(sales, quantity, status):
    browser, token = sales
    receive_direct(TWL, 10)
    make_order(ORG_A_ID, [(TWL, 4)], status="CONFIRMED")
    assert stock_of(TWL) == (10, 4)
    order = draft((TWL, quantity))

    response = confirm(browser, token, order.id)

    assert response.status_code == status
    if status == 200:
        assert stock_of(TWL) == (10, 10)
    else:
        problem = assert_problem(response, 409, "INSUFFICIENT_STOCK")
        assert problem["shortages"] == [{"sku": TWL, "requested_quantity": 7, "available": 6}]
        assert stock_of(TWL) == (10, 4)
    assert_books_balance()


# ---------- 재고 부족 409 ----------


def test_one_short_line_is_409_with_exact_shortages_and_nothing_changes(sales):
    browser, token = sales
    receive_direct(TWL, 1)
    order = draft((TWL, 2))
    before = snapshot()
    key = new_key()

    response = confirm(browser, token, order.id, 1, key)

    problem = assert_problem(response, 409, "INSUFFICIENT_STOCK")
    assert set(problem) == PROBLEM_KEYS | {"shortages"}
    assert problem["shortages"] == [{"sku": TWL, "requested_quantity": 2, "available": 1}]
    assert set(problem["shortages"][0]) == {"sku", "requested_quantity", "available"}
    # 주문, 품목, 잔고, 원장은 그대로이고 키 행만 응답과 함께 저장된다.
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 1
    record = IdempotencyRecord.objects.get()
    assert (record.response_status, record.response_body) == (409, problem)
    assert (SalesOrder.objects.get().status, SalesOrder.objects.get().version) == ("DRAFT", 1)
    assert_books_balance()


def test_only_the_last_of_three_lines_is_short_and_earlier_lines_stay_untouched(sales, evidence):
    browser, token = sales
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    receive_direct(PLW, 1)
    order = draft((TWL, 2), (MUG, 3), (PLW, 4))
    before = snapshot()

    response = confirm(browser, token, order.id)

    problem = assert_problem(response, 409, "INSUFFICIENT_STOCK")
    assert problem["shortages"] == [{"sku": PLW, "requested_quantity": 4, "available": 1}]
    after = snapshot()
    assert after[:4] == before[:4]
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(5, 0), (5, 0), (1, 0)]
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 0
    assert_books_balance()
    evidence(
        "A3",
        "다품목 중 한 품목만 부족해도 주문은 DRAFT, 잔고와 원장은 변하지 않는다",
        "409 INSUFFICIENT_STOCK, DRAFT v1, reserved 0/0/0, RESERVE 0행",
        f"{response.status_code} {problem['code']}, {SalesOrder.objects.get().status} v{SalesOrder.objects.get().version}, "
        f"reserved {'/'.join(str(stock_of(sku)[1]) for sku in (TWL, MUG, PLW))}, "
        f"RESERVE {StockMovement.objects.filter(type='RESERVE').count()}행",
    )


def test_all_lines_short_are_listed_in_sku_order(sales):
    browser, token = sales
    # 입력 순서(TWL, MUG, PLW)와 SKU 순서(MUG, PLW, TWL)가 다르다.
    for sku in (TWL, MUG, PLW):
        receive_direct(sku, 1)
    order = draft((TWL, 4), (MUG, 2), (PLW, 3))
    before = snapshot()

    problem = assert_problem(confirm(browser, token, order.id), 409, "INSUFFICIENT_STOCK")

    assert problem["shortages"] == [
        {"sku": MUG, "requested_quantity": 2, "available": 1},
        {"sku": PLW, "requested_quantity": 3, "available": 1},
        {"sku": TWL, "requested_quantity": 4, "available": 1},
    ]
    assert snapshot()[:4] == before[:4]
    assert_books_balance()


def test_stored_shortage_replays_the_original_body_even_after_restocking_and_a_new_key_succeeds(sales):
    browser, token = sales
    receive_direct(TWL, 1)
    order = draft((TWL, 2))
    key = new_key()
    first = confirm(browser, token, order.id, 1, key)
    assert_problem(first, 409, "INSUFFICIENT_STOCK")

    receive_direct(TWL, 5)
    replay = confirm(browser, token, order.id, 1, key)

    assert replay.status_code == 409
    assert replay.json() == first.json()
    assert replay.json()["request_id"] == first.json()["request_id"]
    assert replay.json()["shortages"][0]["available"] == 1
    assert SalesOrder.objects.get().status == "DRAFT" and IdempotencyRecord.objects.count() == 1

    # 새 키로 다시 확정하면 새 요청이다.
    retry = confirm(browser, token, order.id, 1)
    assert retry.status_code == 200 and retry.json()["status"] == "CONFIRMED"
    assert stock_of(TWL) == (6, 2)
    assert_books_balance()


# ---------- 상태와 버전 409 ----------


def test_wrong_version_is_409_with_four_keys_and_reserves_nothing(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    order = draft((TWL, 1))
    before = snapshot()

    problem = assert_problem(confirm(browser, token, order.id, 5), 409, "ORDER_STATE_CONFLICT")

    assert set(problem) == PROBLEM_KEYS | CONFLICT_KEYS
    assert conflict_of(problem) == {
        "expected_status": "DRAFT",
        "current_status": "DRAFT",
        "provided_version": 5,
        "current_version": 1,
    }
    assert snapshot()[:4] == before[:4]
    assert_books_balance()


def test_confirming_with_the_stale_version_after_an_edit_is_409_and_the_new_version_succeeds(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    created = send(browser, token, "post", "/api/v1/organizations/%s/orders/" % ORG_A_ID,
                   {"lines": lines_of((TWL, 1))}, new_key()).json()  # fmt: skip
    assert update(browser, token, created["id"], [(TWL, 4), (MUG, 2)], 1).status_code == 200
    before = snapshot()

    stale = confirm(browser, token, created["id"], 1)

    problem = assert_problem(stale, 409, "ORDER_STATE_CONFLICT")
    assert (problem["provided_version"], problem["current_version"]) == (1, 2)
    assert snapshot()[:4] == before[:4]
    assert [stock_of(TWL), stock_of(MUG)] == [(5, 0), (5, 0)]

    # 최신 버전(수량을 확인한 뒤)으로 확정하면 고친 수량이 예약된다.
    fresh = confirm(browser, token, created["id"], 2)
    assert fresh.status_code == 200 and fresh.json()["version"] == 3
    assert [stock_of(TWL), stock_of(MUG)] == [(5, 4), (5, 2)]
    assert_books_balance()


@pytest.mark.parametrize("status", ["CONFIRMED", "SHIPPED"])
def test_non_draft_orders_cannot_be_confirmed_again(sales, status):
    browser, token = sales
    receive_direct(TWL, 5)
    order = make_order(ORG_A_ID, [(TWL, 2)], status=status)
    before = snapshot()

    problem = assert_problem(confirm(browser, token, order.id, 1), 409, "ORDER_STATE_CONFLICT")

    assert conflict_of(problem) == {
        "expected_status": "DRAFT",
        "current_status": status,
        "provided_version": 1,
        "current_version": 1,
    }
    assert snapshot()[:4] == before[:4]
    assert_books_balance()


def test_successful_confirm_replays_the_same_200_without_new_reserve_rows(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    order = draft((TWL, 1), (MUG, 2))
    key = new_key()
    first = confirm(browser, token, order.id, 1, key)
    rows = StockMovement.objects.filter(type=MovementType.RESERVE).count()
    assert first.status_code == 200 and rows == 2

    second = confirm(browser, token, order.id, 1, key)

    assert second.status_code == 200 and second.json() == first.json()
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == rows
    assert SalesOrder.objects.get().version == 2 and stock_of(TWL) == (5, 1)
    assert IdempotencyRecord.objects.count() == 1

    # 같은 키로 version을 바꿔 보내면 다른 요청이다.
    assert_problem(confirm(browser, token, order.id, 2, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_books_balance()


def test_confirm_after_edit_then_edit_after_confirm_is_a_state_conflict(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    order = draft((TWL, 1))
    assert confirm(browser, token, order.id).status_code == 200
    lines_before = line_view(order)

    problem = assert_problem(update(browser, token, order.id, [(MUG, 1)], 2), 409, "ORDER_STATE_CONFLICT")

    assert conflict_of(problem) == {
        "expected_status": "DRAFT",
        "current_status": "CONFIRMED",
        "provided_version": 2,
        "current_version": 2,
    }
    assert line_view(order) == lines_before
    assert_books_balance()


# ---------- 입력, 권한, 조직 범위 ----------


def test_other_missing_and_malformed_orders_are_404_and_store_no_key(browser, seeded):
    other = Client(enforce_csrf_checks=True)
    other_token = sign_in(other, "admin-b")
    foreign = make_order(ORG_B_ID, [("CUP-200-WH", 1)])
    token = sign_in(browser, "sales-a")
    receive_direct(TWL, 5)
    before = snapshot()

    for order_id in (foreign.id, uuid.uuid4(), "not-a-uuid", str(foreign.id).replace("-", "")):
        assert_problem(confirm(browser, token, order_id), 404, "NOT_FOUND")
    # 조직 B 경로로 보내도 조직 A의 멤버에게는 같은 404다.
    assert_problem(confirm(browser, token, foreign.id, org_id=ORG_B_ID), 404, "NOT_FOUND")
    assert snapshot() == before
    assert SalesOrder.objects.get(id=foreign.id).status == "DRAFT"
    # 조직 B의 멤버가 조직 B의 주문을 확정하는 것은 정상이다(조직마다 격리).
    receive_direct("CUP-200-WH", 3, org_id=ORG_B_ID)
    assert confirm(other, other_token, foreign.id, org_id=ORG_B_ID).status_code == 200


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/version"]),
        ({"version": None}, ["/version"]),
        ({"version": True}, ["/version"]),
        ({"version": False}, ["/version"]),
        ({"version": 0}, ["/version"]),
        ({"version": -1}, ["/version"]),
        ({"version": "1"}, ["/version"]),
        ({"version": 1.0}, ["/version"]),
        ({"version": 2147483648}, ["/version"]),
        ({"version": 1, "lines": []}, ["/lines"]),
        ({"version": 1, "status": "CONFIRMED"}, ["/status"]),
        ({"version": 1, "a/b": 1}, ["/a~1b"]),
        ({"lines": [], "version": 0}, ["/lines", "/version"]),
        ([], [""]),
        ("text", [""]),
        (None, [""]),
    ],
    ids=[
        "missing", "null", "true", "false", "zero", "negative", "string", "float-integer", "too-large",
        "lines-key", "status-key", "slash-key", "lines-and-version", "list", "string-body", "null-body",
    ],
)  # fmt: skip
def test_invalid_body_is_400_with_pointers_and_changes_nothing(sales, body, fields):
    browser, token = sales
    order = draft((TWL, 1))
    before = snapshot()

    problem = assert_problem(send(browser, token, "post", confirm_url(order.id), body, new_key()), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert snapshot() == before


def test_malformed_json_and_header_errors(sales):
    browser, token = sales
    order = draft((TWL, 1))
    problem = assert_problem(send(browser, token, "post", confirm_url(order.id), Raw("{no"), new_key()), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == ""
    for key in (None, "", "bad", str(uuid.uuid1())):
        problem = assert_problem(send(browser, token, "post", confirm_url(order.id), {"version": 1}, key), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    # 헤더 오류가 본문 오류보다 먼저고, 본문 400이 주문 404보다 먼저다.
    problem = assert_problem(send(browser, token, "post", confirm_url(order.id), {}, "bad"), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    assert_problem(send(browser, token, "post", confirm_url(uuid.uuid4()), {}, new_key()), 400, "INVALID_INPUT")
    assert IdempotencyRecord.objects.count() == 0


def test_warehouse_is_forbidden_anonymous_and_csrf_are_rejected(browser, seeded):
    receive_direct(TWL, 5)
    order = draft((TWL, 1))
    anonymous = Client(enforce_csrf_checks=True)
    assert_problem(confirm(anonymous, csrf(anonymous), order.id), 403, "AUTH_REQUIRED")

    token = sign_in(browser, "warehouse-a")
    assert_problem(confirm(browser, token, order.id), 403, "ROLE_REQUIRED")
    response = browser.post(
        confirm_url(order.id),
        json.dumps({"version": 1}),
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    for method in ("put", "patch", "delete"):
        assert_problem(send(browser, token, method, confirm_url(order.id), {}, new_key()), 403, "ROLE_REQUIRED")
    assert_problem(browser.get(confirm_url(order.id)), 403, "ROLE_REQUIRED")
    assert (SalesOrder.objects.get().status, IdempotencyRecord.objects.count()) == ("DRAFT", 0)
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 0
    assert_books_balance()


def test_admin_can_confirm_and_other_methods_are_405(browser, seeded):
    receive_direct(TWL, 5)
    order = draft((TWL, 1))
    token = sign_in(browser, "admin-a")
    for method in ("put", "patch", "delete"):
        assert_problem(send(browser, token, method, confirm_url(order.id), {}, new_key()), 405, "METHOD_NOT_ALLOWED")
    assert_problem(browser.get(confirm_url(order.id)), 405, "METHOD_NOT_ALLOWED")
    assert confirm(browser, token, order.id).status_code == 200
    assert StockMovement.objects.get(type=MovementType.RESERVE).actor_user.username == "admin-a"
    assert_books_balance()


def test_replay_after_membership_deactivation_is_404_and_after_role_change_is_403(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    order = draft((TWL, 1))
    key = new_key()
    assert confirm(browser, token, order.id, 1, key).status_code == 200

    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(role=Role.WAREHOUSE)
    assert_problem(confirm(browser, token, order.id, 1, key), 403, "ROLE_REQUIRED")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(role=Role.SALES, is_active=False)
    assert_problem(confirm(browser, token, order.id, 1, key), 403, "MEMBERSHIP_INACTIVE")
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 1
    assert_books_balance()


# ---------- 저장소 무결성과 원자성 ----------


def test_missing_balance_row_is_500_integrity_error_and_changes_nothing(sales, caplog):
    browser, token = sales
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    order = draft((TWL, 1), (MUG, 1))
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=MUG).delete()
    before = snapshot()
    key = new_key()

    response = confirm(browser, token, order.id, 1, key)

    problem = assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert problem["request_id"] in caplog.text
    text = response.content.decode()
    assert key not in text and key not in caplog.text
    assert "stock_balance_missing" not in text and MUG not in text and str(order.id) not in text
    assert snapshot() == before
    assert (SalesOrder.objects.get().status, SalesOrder.objects.get().version) == ("DRAFT", 1)
    assert stock_of(TWL) == (5, 0)


@pytest.mark.parametrize("failing_call", ["apply_reserved", "record_reserve_movement"])
def test_failure_in_the_middle_of_reserving_rolls_back_everything_and_the_key_is_reusable(
    sales, monkeypatch, failing_call
):
    browser, token = sales
    for sku in (TWL, MUG, PLW):
        receive_direct(sku, 5)
    order = draft((TWL, 1), (MUG, 2), (PLW, 3))
    before = snapshot()

    real = getattr(inventory_services, failing_call)
    calls = []

    def explode_after_the_first_call(*args, **kwargs):
        result = real(*args, **kwargs)
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("예약 중간에 주입한 오류")
        return result

    monkeypatch.setattr(inventory_services, failing_call, explode_after_the_first_call)
    browser.raise_request_exception = False
    key = new_key()

    assert_problem(confirm(browser, token, order.id, 1, key), 500, "INTERNAL_ERROR")

    assert calls == [1]
    assert snapshot() == before
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(5, 0)] * 3
    assert (SalesOrder.objects.get().status, SalesOrder.objects.get().version) == ("DRAFT", 1)
    assert_books_balance()

    monkeypatch.undo()
    retry = confirm(browser, token, order.id, 1, key)
    assert retry.status_code == 200 and retry.json()["version"] == 2
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(5, 1), (5, 2), (5, 3)]
    assert_books_balance()


# ---------- 잠금 순서 ----------


def test_confirm_locks_the_order_row_then_balances_in_one_ordered_for_update_query(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    order = draft((TWL, 1), (MUG, 1))

    with CaptureQueriesContext(connection) as captured:
        assert confirm(browser, token, order.id).status_code == 200

    sql = [query["sql"] for query in captured.captured_queries]
    balance_locks = [i for i, text in enumerate(sql) if "FROM \"inventory_stockbalance\"" in text and "FOR UPDATE" in text]
    order_locks = [i for i, text in enumerate(sql) if "FROM \"sales_salesorder\"" in text and "FOR UPDATE" in text]
    assert len(balance_locks) == 1 and len(order_locks) == 1
    assert re.search(r'ORDER BY "inventory_stockbalance"\."product_id"( ASC)? FOR UPDATE', sql[balance_locks[0]])
    # R19: 키 행 선점 -> 주문 행 -> 잔고 행들.
    assert order_locks[0] < balance_locks[0]
    assert_books_balance()


# ---------- 동시성(별도 DB 연결 스레드) ----------


def two_users():
    """SALES(sales-a)와 ADMIN(admin-a)의 로그인한 클라이언트와 토큰 두 쌍."""
    pairs = []
    for username in ("sales-a", "admin-a"):
        client = Client(enforce_csrf_checks=True)
        pairs.append((client, sign_in(client, username)))
    return pairs


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["first-listed-first", "second-listed-first"])
def test_two_orders_competing_for_one_unit_exactly_one_wins(browser, seeded, reverse_start, evidence):
    receive_direct(TWL, 1)
    orders = [draft((TWL, 1)), draft((TWL, 1))]
    users = two_users()
    jobs = [lambda c=c, t=t, o=o: confirm(c, t, o.id, 1) for (c, t), o in zip(users, orders)]
    order_of_jobs = list(range(2))[::-1] if reverse_start else list(range(2))

    results = run_in_threads([jobs[i] for i in order_of_jobs])
    responses = {i: results[position] for position, i in enumerate(order_of_jobs)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409]
    winner = next(i for i, r in responses.items() if r.status_code == 200)
    loser = 1 - winner
    problem = responses[loser].json()
    assert problem["code"] == "INSUFFICIENT_STOCK"
    assert problem["shortages"] == [{"sku": TWL, "requested_quantity": 1, "available": 0}]
    assert stock_of(TWL) == (1, 1)
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 1
    assert SalesOrder.objects.get(id=orders[winner].id).status == "CONFIRMED"
    lost = SalesOrder.objects.get(id=orders[loser].id)
    assert (lost.status, lost.version) == ("DRAFT", 1)
    assert_books_balance()
    evidence(
        "A2",
        "재고 1개에 두 주문을 동시에 확정하면 하나만 200, 다른 하나는 409 INSUFFICIENT_STOCK이다",
        "200 하나, 409 하나(available 0), RESERVE 1행, reserved 1",
        f"{sorted(r.status_code for r in responses.values())[0]} 하나, "
        f"{sorted(r.status_code for r in responses.values())[1]} 하나(available {problem['shortages'][0]['available']}), "
        f"RESERVE {StockMovement.objects.filter(type='RESERVE').count()}행, reserved {stock_of(TWL)[1]}",
    )


@pytest.mark.django_db(transaction=True)
def test_orders_listing_the_same_products_in_opposite_order_never_deadlock(browser, seeded):
    receive_direct(TWL, 100)
    receive_direct(MUG, 100)
    token = sign_in(browser, "sales-a")
    clients = [thread_client(browser) for _ in range(2)]
    rounds = 10

    for _ in range(rounds):
        first = draft((TWL, 1), (MUG, 1))
        second = draft((MUG, 1), (TWL, 1))
        responses = run_in_threads(
            [lambda c=c, o=o: confirm(c, token, o.id, 1) for c, o in zip(clients, (first, second))]
        )
        assert [r.status_code for r in responses] == [200, 200], [r.content for r in responses]

    assert stock_of(TWL) == (100, 2 * rounds) and stock_of(MUG) == (100, 2 * rounds)
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 4 * rounds
    assert_books_balance()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("edit_first", [True, False], ids=["edit-listed-first", "confirm-listed-first"])
def test_edit_and_confirm_with_the_same_version_race_has_exactly_one_winner(browser, seeded, edit_first, evidence):
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    order = draft((TWL, 1))
    token = sign_in(browser, "sales-a")
    clients = [thread_client(browser) for _ in range(2)]
    edit = lambda: update(clients[0], token, order.id, [(MUG, 2)], 1)  # noqa: E731
    confirm_job = lambda: confirm(clients[1], token, order.id, 1)  # noqa: E731
    jobs = [("edit", edit), ("confirm", confirm_job)]
    if not edit_first:
        jobs.reverse()

    results = run_in_threads([job for _, job in jobs])
    outcome = {name: result for (name, _), result in zip(jobs, results)}

    assert sorted(r.status_code for r in outcome.values()) == [200, 409]
    final = SalesOrder.objects.get()
    assert final.version == 2
    reserves = StockMovement.objects.filter(type=MovementType.RESERVE).count()
    if outcome["edit"].status_code == 200:
        problem = outcome["confirm"].json()
        assert problem["code"] == "ORDER_STATE_CONFLICT"
        assert conflict_of(problem) == {
            "expected_status": "DRAFT",
            "current_status": "DRAFT",
            "provided_version": 1,
            "current_version": 2,
        }
        assert (final.status, reserves) == ("DRAFT", 0)
        assert line_view(final) == [(MUG, 2, 1)]
    else:
        problem = outcome["edit"].json()
        assert problem["code"] == "ORDER_STATE_CONFLICT"
        assert (problem["current_status"], problem["expected_status"]) == ("CONFIRMED", "DRAFT")
        assert (final.status, reserves) == ("CONFIRMED", 1)
        assert line_view(final) == [(TWL, 1, 1)]
    assert_books_balance()
    evidence(
        "A2b",
        "같은 version으로 편집과 확정이 경쟁하면 정확히 하나만 성공하고 최종 version은 2다",
        "200 하나, 409 ORDER_STATE_CONFLICT 하나, version 2",
        f"{sorted(r.status_code for r in outcome.values())[0]} 하나, "
        f"{sorted(r.status_code for r in outcome.values())[1]} {problem['code']} 하나, version {final.version}",
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_requests_with_the_same_key_reserve_once_and_both_get_the_same_200(browser, seeded, evidence):
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    order = draft((TWL, 2), (MUG, 3))
    token = sign_in(browser, "sales-a")
    key = new_key()
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: confirm(c, token, order.id, 1, key) for c in clients])

    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json() == responses[1].json()
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 2
    assert (stock_of(TWL), stock_of(MUG)) == ((5, 2), (5, 3))
    assert IdempotencyRecord.objects.count() == 1 and SalesOrder.objects.get().version == 2
    assert_books_balance()
    evidence(
        "A4",
        "같은 키로 동시에 두 번 확정해도 예약은 한 번이고 둘 다 같은 200 본문이다",
        "200 200, RESERVE 2행(품목 수), reserved 2/3, version 2",
        f"{responses[0].status_code} {responses[1].status_code}, "
        f"RESERVE {StockMovement.objects.filter(type='RESERVE').count()}행(품목 수), "
        f"reserved {stock_of(TWL)[1]}/{stock_of(MUG)[1]}, version {SalesOrder.objects.get().version}",
    )


# ---------- 잠금 시간 초과 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("held", ["balance", "order"])
def test_lock_timeout_is_503_changes_nothing_and_the_same_key_works_afterwards(sales, settings, held):
    browser, token = sales
    receive_direct(TWL, 5)
    receive_direct(MUG, 5)
    order = draft((TWL, 1), (MUG, 1))
    settings.WRITE_LOCK_TIMEOUT = "300ms"
    before = snapshot()
    key = new_key()

    holder = other_connection()
    if held == "balance":
        holder.execute(
            "SELECT 1 FROM inventory_stockbalance WHERE org_id = %s AND product_id = %s FOR UPDATE",
            [ORG_A_ID, pid(MUG)],
        )
    else:
        holder.execute("SELECT 1 FROM sales_salesorder WHERE id = %s FOR UPDATE", [str(order.id)])
    try:
        response = confirm(browser, token, order.id, 1, key)
    finally:
        holder.rollback()
        holder.close()

    assert_problem(response, 503, "STORAGE_BUSY")
    assert snapshot() == before
    assert_books_balance()

    retry = confirm(browser, token, order.id, 1, key)
    assert retry.status_code == 200 and retry.json()["status"] == "CONFIRMED"
    assert (stock_of(TWL), stock_of(MUG)) == ((5, 1), (5, 1))
    assert_books_balance()
