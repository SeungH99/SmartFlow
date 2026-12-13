"""T3 Task 5 주문 출고 API 검증: POST orders/{id}/ship/ (CONFIRMED 주문 전체 출고)와 종단 시나리오.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 각 테스트는 끝에 "상품별 원장 변화량 합계 == 잔고"와
"CONFIRMED와 SHIPPED 주문의 품목은 RESERVE 정확히 1행, SHIPPED는 SHIP도 정확히 1행, 그 밖은 0행"을 확인한다.
동시성과 잠금 시간 초과 테스트는 transaction=True와 별도 DB 연결(스레드, psycopg)을 쓴다.
"""

import json
import re
import uuid

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext

from idempotency.models import IdempotencyRecord
from inventory import services as inventory_services
from inventory.models import STOCK_LIMIT, MovementType, StockBalance, StockMovement
from order_helpers import make_order
from organizations.models import Membership, Role, User
from sales.models import OrderLine, SalesOrder

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_confirm import (
    MOVEMENTS_A,
    assert_books_balance,
    confirm,
    conflict_of,
    receive_direct,
    snapshot,
    stock_of,
)
from test_order_write import (  # noqa: F401
    CONFLICT_KEYS,
    MUG,
    PLW,
    PROBLEM_KEYS,
    TWL,
    Raw,
    create,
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

RECEIPTS_A = f"/api/v1/organizations/{ORG_A_ID}/receipts/"
CUP = "CUP-200-WH"
ORDER_KEYS = {
    "id", "order_no", "status", "version", "customer", "external_order_no", "lines", "order_total", "created_at", "updated_at",
    "confirmed_at", "shipped_at", "cancelled_at", "cancelled_by", "cancel_note", "closed_at", "closed_by", "close_note", "shipments", "returns", "movements_url",
}  # fmt: skip


# ---------- 보조 함수 ----------


def ship_url(order_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/orders/{order_id}/ship/"


def ship(client, token, order_id, version=2, key=None, org_id=ORG_A_ID):
    return send(client, token, "post", ship_url(order_id, org_id), {"version": version}, key or new_key())


def confirmed(*pairs, extra=5, version=2, org_id=ORG_A_ID):
    """수량 + extra만큼 입고해 두고 ORM으로 만든 CONFIRMED 주문(RESERVE 행과 reserved 반영). 순서가 position이다."""
    for sku, quantity in pairs:
        receive_direct(sku, quantity + extra, org_id=org_id)
    return make_order(org_id, list(pairs), status="CONFIRMED", version=version)


def assert_ship_books():
    """원장 합계 == 잔고, 상태별 RESERVE 행 수(Task 4와 같다), 그리고 SHIPPED는 품목마다 SHIP 정확히 1행, 그 밖은 0행."""
    assert_books_balance()
    for line in OrderLine.objects.select_related("order"):
        ships = StockMovement.objects.filter(order_line=line, type=MovementType.SHIP).count()
        assert ships == (1 if line.order.status == "SHIPPED" else 0)


def triple(sku, org_id=ORG_A_ID):
    """(실재고, 예약, 판매 가능)."""
    on_hand, reserved = stock_of(sku, org_id)
    return on_hand, reserved, on_hand - reserved


def text_of(values):
    return "/".join(str(value) for value in values)


@pytest.fixture
def shipper(browser, seeded):
    """창고 담당자(조직 a)로 로그인한 브라우저와 CSRF 토큰."""
    return browser, sign_in(browser, "warehouse-a")


def signed_in(username):
    client = Client(enforce_csrf_checks=True)
    return client, sign_in(client, username)


def run_flow(pairs, shipper_username="warehouse-a"):
    """창고 입고 -> 판매 초안 생성 -> 판매 확정 -> 출고 계정의 출고를 API로만 진행하고 단계별 값을 돌려준다."""
    warehouse, warehouse_token = signed_in("warehouse-a")
    seller, seller_token = signed_in("sales-a")
    for sku, quantity in pairs:
        received = send(warehouse, warehouse_token, "post", RECEIPTS_A,
                        {"product_id": pid(sku), "quantity": quantity}, new_key())  # fmt: skip
        assert received.status_code == 201
    skus = [sku for sku, _ in pairs]
    stages = {"receipt": [triple(sku) for sku in skus]}

    created = create(seller, seller_token, list(pairs))
    assert created.status_code == 201
    order_id = created.json()["id"]
    stages["draft"] = (created.json()["status"], created.json()["version"], [triple(sku) for sku in skus])

    confirmed_response = confirm(seller, seller_token, order_id, 1)
    assert confirmed_response.status_code == 200
    body = confirmed_response.json()
    stages["confirmed"] = (body["status"], body["version"], [triple(sku) for sku in skus])

    if shipper_username == "warehouse-a":
        client, token = warehouse, warehouse_token
    else:
        client, token = signed_in(shipper_username)
    response = ship(client, token, order_id, 2)
    stages["response"] = response
    stages["shipped"] = (
        response.json().get("status"),
        response.json().get("version"),
        [triple(sku) for sku in skus],
    )
    return order_id, stages


def check_flow(order_id, stages, pairs, username):
    """종단 시나리오의 공통 단언: 상태, 버전, 원장, 출고 필드."""
    response = stages["response"]
    assert response.status_code == 200
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == ORDER_KEYS
    assert (body["id"], body["status"], body["version"]) == (order_id, "SHIPPED", 3)
    assert ISO_Z.match(body["shipped_at"]) and body["shipped_at"] == body["updated_at"]
    assert body["confirmed_at"] != body["shipped_at"]
    assert [(line["product"]["sku"], line["quantity"]) for line in body["lines"]] == list(pairs)

    assert (stages["draft"][0], stages["draft"][1]) == ("DRAFT", 1)
    assert (stages["confirmed"][0], stages["confirmed"][1]) == ("CONFIRMED", 2)
    assert (stages["shipped"][0], stages["shipped"][1]) == ("SHIPPED", 3)
    assert stages["receipt"] == [(quantity, 0, quantity) for _, quantity in pairs]
    assert stages["draft"][2] == stages["receipt"]
    assert stages["confirmed"][2] == [(quantity, quantity, 0) for _, quantity in pairs]
    assert stages["shipped"][2] == [(0, 0, 0)] * len(pairs)

    user = User.objects.get(username=username)
    order = SalesOrder.objects.get(id=order_id)
    assert order.shipped_by_user_id == user.id
    ships = list(StockMovement.objects.filter(type=MovementType.SHIP))
    assert len(ships) == len(pairs)
    assert {m.occurred_at for m in ships} == {order.shipped_at} == {order.updated_at}
    assert {m.actor_user_id for m in ships} == {user.id}
    assert all(m.on_hand_delta == m.reserved_delta == -m.order_line.quantity for m in ships)
    assert {m.occurred_at for m in ships} == {
        balance.updated_at for balance in StockBalance.objects.filter(org_id=ORG_A_ID, product__sku__in=[sku for sku, _ in pairs])
    }

    browser = Client()
    sign_in(browser, "admin-a")
    by_order = browser.get(f"{MOVEMENTS_A}?order_id={order_id}").json()
    assert by_order["count"] == 2 * len(pairs)
    rows = by_order["results"]
    for kind in ("RESERVE", "SHIP"):
        assert sorted(row["id"] for row in rows if row["type"] == kind) == sorted(
            str(m.id) for m in StockMovement.objects.filter(type=kind)
        )
    for row in rows:
        movement = StockMovement.objects.get(id=row["id"])
        quantity = movement.order_line.quantity
        assert row["source"] == {
            "type": "SALES_ORDER",
            "order_id": order_id,
            "order_line_id": str(movement.order_line_id),
            "order_no": body["order_no"],
        }
        if row["type"] == "SHIP":
            assert (row["on_hand_delta"], row["reserved_delta"]) == (-quantity, -quantity)
            assert row["occurred_at"] == body["shipped_at"]
            assert row["actor"]["user_id"] == str(user.id)
        else:
            assert (row["on_hand_delta"], row["reserved_delta"]) == (0, quantity)
            assert row["actor"]["user_id"] == str(User.objects.get(username="sales-a").id)

    for sku, quantity in pairs:
        listed = browser.get(f"{MOVEMENTS_A}?product_id={pid(sku)}").json()
        assert [row["type"] for row in listed["results"]] == ["SHIP", "RESERVE", "RECEIPT"]
        times = [row["occurred_at"] for row in listed["results"]]
        assert times == sorted(times, reverse=True) and len(set(times)) == 3
        assert listed["results"][0]["on_hand_delta"] == -quantity

    assert browser.get(f"/api/v1/organizations/{ORG_A_ID}/orders/{order_id}/").json() == body
    assert_ship_books()


# ---------- 종단 시나리오(A1) ----------


def test_one_line_order_goes_from_receipt_to_shipment_through_the_api(browser, seeded, evidence):
    pairs = [(TWL, 1)]
    order_id, stages = run_flow(pairs)

    check_flow(order_id, stages, pairs, "warehouse-a")

    flow = [stages["receipt"][0], stages["confirmed"][2][0], stages["shipped"][2][0]]
    states = [stages["draft"][0], stages["confirmed"][0], stages["shipped"][0]]
    versions = [stages["draft"][1], stages["confirmed"][1], stages["shipped"][1]]
    evidence(
        "A1",
        "입고, 초안, 확정, 출고 후 잔고 실재고/예약/판매 가능이 1/0/1 -> 1/1/0 -> 0/0/0이고 SHIP 원장 1행이 남는다",
        "1/0/1 -> 1/1/0 -> 0/0/0, DRAFT -> CONFIRMED -> SHIPPED, v1 -> v2 -> v3, RESERVE 1행 SHIP 1행",
        " -> ".join(text_of(item) for item in flow) + ", " + " -> ".join(states)
        + ", " + " -> ".join(f"v{v}" for v in versions)
        + f", RESERVE {StockMovement.objects.filter(type='RESERVE').count()}행 "
        f"SHIP {StockMovement.objects.filter(type='SHIP').count()}행",
    )


def test_three_line_order_ships_every_line_with_one_ship_row_each(browser, seeded):
    pairs = [(TWL, 3), (PLW, 5), (MUG, 2)]
    order_id, stages = run_flow(pairs)

    check_flow(order_id, stages, pairs, "warehouse-a")


def test_admin_can_ship_too(browser, seeded):
    pairs = [(MUG, 4)]
    order_id, stages = run_flow(pairs, shipper_username="admin-a")

    check_flow(order_id, stages, pairs, "admin-a")


# ---------- 정상 출고의 세부 ----------


def test_ship_adds_two_balance_decrements_and_keeps_other_stock(shipper):
    browser, token = shipper
    order = confirmed((TWL, 3), (MUG, 2), extra=7)
    other = confirmed((PLW, 4), extra=1)
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(10, 3), (9, 2), (5, 4)]

    response = ship(browser, token, order.id)

    assert response.status_code == 200
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(7, 0), (7, 0), (5, 4)]
    assert SalesOrder.objects.get(id=other.id).status == "CONFIRMED"
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2
    assert_ship_books()


def test_ship_moves_the_order_row_and_uses_one_timestamp(shipper):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 1))
    before_updated = order.updated_at

    response = ship(browser, token, order.id)

    assert response.status_code == 200
    order.refresh_from_db()
    user = User.objects.get(username="warehouse-a")
    assert (order.status, order.version, order.shipped_by_user_id) == ("SHIPPED", 3, user.id)
    assert order.shipped_at == order.updated_at > before_updated
    assert order.confirmed_at is not None and order.confirmed_at < order.shipped_at
    stamps = {m.occurred_at for m in StockMovement.objects.filter(type=MovementType.SHIP)}
    stamps |= {b.updated_at for b in StockBalance.objects.filter(org_id=ORG_A_ID, product__sku__in=[TWL, MUG])}
    assert stamps == {order.shipped_at}
    assert line_view(order) == [(TWL, 1, 1), (MUG, 1, 2)]
    assert_ship_books()


# ---------- 상태와 버전 409 ----------


def test_shipping_a_draft_is_409_and_changes_nothing(shipper):
    browser, token = shipper
    receive_direct(TWL, 5)
    order = make_order(ORG_A_ID, [(TWL, 1)])
    before = snapshot()

    problem = assert_problem(ship(browser, token, order.id, 1), 409, "ORDER_STATE_CONFLICT")

    # 2.0 I-4: 출고는 CONFIRMED와 PARTIALLY_SHIPPED에서 시작하므로 expected_status는 그대로("CONFIRMED") 두고 expected_statuses가 둘을 담는다.
    assert set(problem) == PROBLEM_KEYS | CONFLICT_KEYS | {"expected_statuses"}
    assert problem["expected_statuses"] == ["CONFIRMED", "PARTIALLY_SHIPPED"]
    assert conflict_of(problem) == {
        "expected_status": "CONFIRMED",
        "current_status": "DRAFT",
        "provided_version": 1,
        "current_version": 1,
    }
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 1
    assert_ship_books()


def test_stale_and_future_versions_are_409_and_the_current_version_ships(shipper):
    browser, token = shipper
    order = confirmed((TWL, 2))
    before = snapshot()

    for version in (1, 3):
        problem = assert_problem(ship(browser, token, order.id, version), 409, "ORDER_STATE_CONFLICT")
        assert conflict_of(problem) == {
            "expected_status": "CONFIRMED",
            "current_status": "CONFIRMED",
            "provided_version": version,
            "current_version": 2,
        }
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 2
    assert stock_of(TWL) == (7, 2)

    assert ship(browser, token, order.id, 2).status_code == 200
    assert stock_of(TWL) == (5, 0)
    assert_ship_books()


def test_shipping_a_shipped_order_with_another_key_is_409_and_changes_nothing(shipper):
    browser, token = shipper
    order = confirmed((TWL, 2), (MUG, 1))
    first = ship(browser, token, order.id, 2)
    assert first.status_code == 200
    before = snapshot()

    problem = assert_problem(ship(browser, token, order.id, 3), 409, "ORDER_STATE_CONFLICT")

    assert conflict_of(problem) == {
        "expected_status": "CONFIRMED",
        "current_status": "SHIPPED",
        "provided_version": 3,
        "current_version": 3,
    }
    again = assert_problem(ship(browser, token, order.id, 2), 409, "ORDER_STATE_CONFLICT")
    assert (again["current_status"], again["provided_version"]) == ("SHIPPED", 2)
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 2
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2
    assert_ship_books()


def test_successful_ship_replays_the_same_200_with_one_set_of_ship_rows(shipper):
    browser, token = shipper
    order = confirmed((TWL, 2), (MUG, 1))
    key = new_key()
    first = ship(browser, token, order.id, 2, key)
    assert first.status_code == 200

    second = ship(browser, token, order.id, 2, key)

    assert second.status_code == 200 and second.json() == first.json()
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2
    assert SalesOrder.objects.get().version == 3 and stock_of(TWL) == (5, 0)
    assert IdempotencyRecord.objects.count() == 1

    # 같은 키로 version을 바꿔 보내면 다른 요청이다.
    assert_problem(ship(browser, token, order.id, 3, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2
    assert_ship_books()


def test_stored_409_replays_even_after_the_state_changed(shipper):
    browser, token = shipper
    receive_direct(TWL, 5)
    order = make_order(ORG_A_ID, [(TWL, 1)])
    key = new_key()
    first = ship(browser, token, order.id, 1, key)
    assert_problem(first, 409, "ORDER_STATE_CONFLICT")
    assert first.json()["current_status"] == "DRAFT"

    # 주문이 확정되어 지금은 같은 요청이 다른 결과가 되어도 저장된 409를 그대로 돌려준다.
    seller, seller_token = signed_in("sales-a")
    assert confirm(seller, seller_token, order.id, 1).status_code == 200
    replay = ship(browser, token, order.id, 1, key)

    assert replay.status_code == 409 and replay.json() == first.json()
    assert replay.json()["current_status"] == "DRAFT"
    assert SalesOrder.objects.get().status == "CONFIRMED"
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 0
    assert_ship_books()


def test_shipped_orders_cannot_be_edited_or_confirmed(shipper):
    browser, token = shipper
    order = confirmed((TWL, 2))
    assert ship(browser, token, order.id, 2).status_code == 200
    seller, seller_token = signed_in("sales-a")
    before = snapshot()

    edit = assert_problem(update(seller, seller_token, order.id, [(MUG, 1)], 3), 409, "ORDER_STATE_CONFLICT")
    again = assert_problem(confirm(seller, seller_token, order.id, 3), 409, "ORDER_STATE_CONFLICT")

    assert conflict_of(edit) == {
        "expected_status": "DRAFT", "current_status": "SHIPPED", "provided_version": 3, "current_version": 3,
    }  # fmt: skip
    assert conflict_of(again) == conflict_of(edit)
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 2
    assert line_view(order) == [(TWL, 2, 1)]
    assert_ship_books()


# ---------- 입력, 권한 ----------


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/version"]),
        ({"version": None}, ["/version"]),
        ({"version": True}, ["/version"]),
        ({"version": 0}, ["/version"]),
        ({"version": "2"}, ["/version"]),
        ({"version": 2.0}, ["/version"]),
        ({"version": 2147483648}, ["/version"]),
        ({"version": 2, "quantity": 1}, ["/quantity"]),
        ({"quantity": 1}, ["/quantity", "/version"]),
        ({"version": 2, "lines": []}, ["/lines"]),
        ({"version": 2, "status": "SHIPPED"}, ["/status"]),
        ([], [""]),
        ("text", [""]),
        (None, [""]),
    ],
    ids=[
        "missing", "null", "true", "zero", "string", "float-integer", "too-large", "quantity-key",
        "quantity-only", "lines-key", "status-key", "list", "string-body", "null-body",
    ],
)  # fmt: skip
def test_invalid_body_is_400_with_pointers_and_changes_nothing(shipper, body, fields):
    browser, token = shipper
    order = confirmed((TWL, 1))
    before = snapshot()

    problem = assert_problem(send(browser, token, "post", ship_url(order.id), body, new_key()), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert snapshot() == before


def test_malformed_json_header_errors_and_path_ids(shipper):
    browser, token = shipper
    order = confirmed((TWL, 1))
    problem = assert_problem(send(browser, token, "post", ship_url(order.id), Raw("{no"), new_key()), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == ""
    for key in (None, "", "bad", str(uuid.uuid1())):
        problem = assert_problem(send(browser, token, "post", ship_url(order.id), {"version": 2}, key), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    # 본문 400이 주문 404보다 먼저고, 없는 주문과 형식이 틀린 ID는 같은 404이며 키를 저장하지 않는다.
    assert_problem(send(browser, token, "post", ship_url(uuid.uuid4()), {}, new_key()), 400, "INVALID_INPUT")
    for order_id in (uuid.uuid4(), "not-a-uuid", str(order.id).replace("-", "")):
        assert_problem(ship(browser, token, order_id, 2), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == 0
    assert_ship_books()


def test_sales_anonymous_and_missing_csrf_are_rejected_and_nothing_changes(browser, seeded):
    order = confirmed((TWL, 1))
    before = snapshot()
    anonymous = Client(enforce_csrf_checks=True)
    assert_problem(ship(anonymous, csrf(anonymous), order.id), 403, "AUTH_REQUIRED")

    token = sign_in(browser, "sales-a")
    assert_problem(ship(browser, token, order.id), 403, "ROLE_REQUIRED")
    warehouse, warehouse_token = signed_in("warehouse-a")
    response = warehouse.post(
        ship_url(order.id),
        json.dumps({"version": 2}),
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    for method in ("put", "patch", "delete"):
        assert_problem(send(browser, token, method, ship_url(order.id), {}, new_key()), 403, "ROLE_REQUIRED")
    assert_problem(browser.get(ship_url(order.id)), 403, "ROLE_REQUIRED")
    assert snapshot() == before
    assert_ship_books()


def test_other_methods_are_405_and_get_is_not_a_shipment(browser, seeded):
    order = confirmed((TWL, 1))
    token = sign_in(browser, "admin-a")
    for method in ("put", "patch", "delete"):
        assert_problem(send(browser, token, method, ship_url(order.id), {}, new_key()), 405, "METHOD_NOT_ALLOWED")
    assert_problem(browser.get(ship_url(order.id)), 405, "METHOD_NOT_ALLOWED")
    assert SalesOrder.objects.get().status == "CONFIRMED"


# ---------- 조직 격리(A5) ----------


def other_org_order():
    """조직 B의 CONFIRMED 주문과 조직 A의 CONFIRMED 주문(번호, 수량이 눈에 띄는 값)."""
    mine = confirmed((TWL, 4), extra=3)
    theirs = confirmed((CUP, 6), extra=2, org_id=ORG_B_ID)
    return mine, theirs


def test_other_organizations_see_no_trace_of_an_order_in_five_paths(browser, seeded, evidence):
    mine, theirs = other_org_order()
    admin_b, token_b = signed_in("admin-b")
    before = snapshot()

    paths = {
        "GET detail": lambda org_id, order_id: admin_b.get(patch_url(order_id, org_id)),
        "PATCH": lambda org_id, order_id: send(
            admin_b, token_b, "patch", patch_url(order_id, org_id),
            {"lines": [{"product_id": str(uuid.uuid4()), "quantity": 1}], "version": 2}, new_key()),
        "confirm": lambda org_id, order_id: confirm(admin_b, token_b, order_id, 2, org_id=org_id),
        "ship": lambda org_id, order_id: ship(admin_b, token_b, order_id, 2, org_id=org_id),
        "movements": lambda org_id, order_id: admin_b.get(
            f"/api/v1/organizations/{org_id}/stock-movements/?order_id={order_id}"),
    }  # fmt: skip
    for name, call in paths.items():
        # 조직 A 경로(비멤버)와 자기 조직 B 경로(주문이 없음) 모두 같은 정보 없는 404다.
        for org_id in (ORG_A_ID, ORG_B_ID):
            response = call(org_id, mine.id)
            problem = assert_problem(response, 404, "NOT_FOUND")
            assert set(problem) == PROBLEM_KEYS, name
            text = response.content.decode()
            for leaked in (mine.order_no, TWL, "극세사", "quantity", str(mine.id)):
                assert leaked not in text, (name, leaked)
    assert snapshot() == before
    assert SalesOrder.objects.get(id=mine.id).status == "CONFIRMED"
    assert SalesOrder.objects.get(id=theirs.id).status == "CONFIRMED"
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 0
    assert_ship_books()
    evidence(
        "A5",
        "다른 조직 계정의 주문 조회, 수정, 확정, 출고, 이력 조회 5개 경로는 모두 정보 없는 404이고 두 조직의 변화는 0이다",
        "404 NOT_FOUND x5 (조직 경로 2곳씩), 주문 CONFIRMED 유지, SHIP 0행",
        f"404 NOT_FOUND x{len(paths)} (조직 경로 2곳씩), 주문 {SalesOrder.objects.get(id=mine.id).status} 유지, "
        f"SHIP {StockMovement.objects.filter(type='SHIP').count()}행",
    )


def test_listings_do_not_mix_organizations_and_foreign_products_cannot_be_ordered(browser, seeded):
    mine, theirs = other_org_order()
    token = sign_in(browser, "sales-a")
    listed = browser.get(f"/api/v1/organizations/{ORG_A_ID}/orders/").json()
    assert [row["order_no"] for row in listed["results"]] == [mine.order_no] and listed["count"] == 1
    assert theirs.order_no not in json.dumps(listed)
    movements = browser.get(MOVEMENTS_A).json()
    assert {row["source"].get("order_no") for row in movements["results"]} == {None, mine.order_no}
    assert movements["count"] == 2 and theirs.order_no not in json.dumps(movements)

    before = snapshot()
    body = {"lines": [{"product_id": pid(CUP, ORG_B_ID), "quantity": 1}]}
    assert_problem(send(browser, token, "post", f"/api/v1/organizations/{ORG_A_ID}/orders/", body, new_key()), 404, "NOT_FOUND")
    assert snapshot() == before


def test_the_same_key_in_another_organization_is_a_separate_request(browser, seeded):
    mine, theirs = other_org_order()
    key = new_key()
    warehouse, warehouse_token = signed_in("warehouse-a")
    admin_b, token_b = signed_in("admin-b")

    first = ship(warehouse, warehouse_token, mine.id, 2, key)
    second = ship(admin_b, token_b, theirs.id, 2, key, org_id=ORG_B_ID)

    assert (first.status_code, second.status_code) == (200, 200)
    assert first.json()["id"] != second.json()["id"]
    assert IdempotencyRecord.objects.count() == 2
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2
    assert_ship_books()


def test_replay_after_role_change_is_403_and_after_membership_deactivation_is_404(shipper):
    browser, token = shipper
    order = confirmed((TWL, 1))
    key = new_key()
    assert ship(browser, token, order.id, 2, key).status_code == 200

    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(role=Role.SALES)
    assert_problem(ship(browser, token, order.id, 2, key), 403, "ROLE_REQUIRED")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(is_active=False)
    assert_problem(ship(browser, token, order.id, 2, key), 403, "MEMBERSHIP_INACTIVE")
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 1
    assert_ship_books()


# ---------- 정수와 상한 ----------


def test_two_lines_of_the_maximum_quantity_keep_the_stock_limit_and_check_constraints(browser, seeded):
    token = sign_in(browser, "admin-a")
    receive_direct(TWL, STOCK_LIMIT)
    receive_direct(MUG, STOCK_LIMIT - 5)
    assert stock_of(TWL) == (STOCK_LIMIT, 0)
    order = make_order(ORG_A_ID, [(TWL, 1000000), (MUG, 1000000)])

    assert confirm(browser, token, order.id, 1).status_code == 200
    assert (stock_of(TWL), stock_of(MUG)) == ((STOCK_LIMIT, 1000000), (STOCK_LIMIT - 5, 1000000))
    assert ship(browser, token, order.id, 2).status_code == 200

    assert stock_of(TWL) == (STOCK_LIMIT - 1000000, 0)
    assert stock_of(MUG) == (STOCK_LIMIT - 5 - 1000000, 0)
    assert SalesOrder.objects.get().version == 3
    assert_ship_books()


# ---------- 저장소 무결성과 원자성(A3) ----------


@pytest.mark.parametrize("failing_call", ["apply_shipped", "record_ship_movement"])
def test_failure_in_the_middle_of_shipping_rolls_back_everything_and_the_key_is_reusable(
    shipper, monkeypatch, failing_call, evidence
):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 2), (PLW, 3), extra=4)
    before = snapshot()
    expected = [(5, 1), (6, 2), (7, 3)]
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == expected

    real = getattr(inventory_services, failing_call)
    calls = []

    def explode_after_the_first_call(*args, **kwargs):
        result = real(*args, **kwargs)
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("출고 중간에 주입한 오류")
        return result

    monkeypatch.setattr(inventory_services, failing_call, explode_after_the_first_call)
    browser.raise_request_exception = False
    key = new_key()

    failed = ship(browser, token, order.id, 2, key)

    assert_problem(failed, 500, "INTERNAL_ERROR")
    assert calls == [1]
    assert snapshot() == before
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == expected
    current = SalesOrder.objects.get()
    assert (current.status, current.version, current.shipped_at, current.shipped_by_user_id) == ("CONFIRMED", 2, None, None)
    assert_ship_books()
    if failing_call == "apply_shipped":
        evidence(
            "A3",
            "출고 중 첫 잔고 변경 직후 예외가 나면 500이고 주문, 잔고, 원장, 키 행은 모두 그대로다",
            "500 INTERNAL_ERROR, CONFIRMED v2, 잔고 5/1 6/2 7/3, SHIP 0행, 키 0",
            f"{failed.status_code} {failed.json()['code']}, {current.status} v{current.version}, 잔고 "
            + " ".join(f"{stock_of(sku)[0]}/{stock_of(sku)[1]}" for sku in (TWL, MUG, PLW))
            + f", SHIP {StockMovement.objects.filter(type='SHIP').count()}행, 키 {IdempotencyRecord.objects.count()}",
        )

    monkeypatch.undo()
    retry = ship(browser, token, order.id, 2, key)
    assert retry.status_code == 200 and retry.json()["version"] == 3
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(4, 0), (4, 0), (4, 0)]
    assert_ship_books()


def test_reserved_below_the_shipped_quantity_is_a_500_contract_violation_and_changes_nothing(shipper, caplog):
    browser, token = shipper
    order = confirmed((TWL, 3), (MUG, 2))
    # 확정이 남겼어야 할 예약이 줄어든 잔고. 한 품목만 어긋나도 아무것도 출고하지 않는다.
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=MUG).update(reserved=1)
    before = snapshot()
    key = new_key()

    response = ship(browser, token, order.id, 2, key)

    problem = assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert problem["request_id"] in caplog.text
    text = response.content.decode()
    assert key not in text and key not in caplog.text
    assert "reserved_below_shipment" not in text and MUG not in text and str(order.id) not in text
    assert snapshot() == before
    current = SalesOrder.objects.get()
    assert (current.status, current.version) == ("CONFIRMED", 2)


def test_missing_balance_row_is_500_integrity_error_and_changes_nothing(shipper, caplog):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 1))
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=MUG).delete()
    before = snapshot()
    key = new_key()

    response = ship(browser, token, order.id, 2, key)

    problem = assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert problem["request_id"] in caplog.text
    text = response.content.decode()
    assert key not in text and key not in caplog.text
    assert "stock_balance_missing" not in text and MUG not in text and str(order.id) not in text
    assert snapshot() == before
    assert (SalesOrder.objects.get().status, stock_of(TWL)) == ("CONFIRMED", (6, 1))


# ---------- 잠금 순서 ----------


def test_ship_locks_the_order_row_then_balances_in_one_ordered_for_update_query(shipper):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 1))

    with CaptureQueriesContext(connection) as captured:
        assert ship(browser, token, order.id).status_code == 200

    sql = [query["sql"] for query in captured.captured_queries]
    balance_locks = [i for i, text in enumerate(sql) if "FROM \"inventory_stockbalance\"" in text and "FOR UPDATE" in text]
    order_locks = [i for i, text in enumerate(sql) if "FROM \"sales_salesorder\"" in text and "FOR UPDATE" in text]
    org_locks = [i for i, text in enumerate(sql) if "FROM \"organizations_organization\"" in text and "FOR NO KEY UPDATE" in text]
    assert len(balance_locks) == 1 and len(order_locks) == 1 and len(org_locks) == 1
    assert re.search(r'ORDER BY "inventory_stockbalance"\."product_id"( ASC)? FOR UPDATE', sql[balance_locks[0]])
    # R19, E2-6: 키 행 선점 -> 조직 행(출고 건 번호) -> 주문 행 -> 잔고 행들.
    assert org_locks[0] < order_locks[0] < balance_locks[0]
    assert_ship_books()


# ---------- 동시성(별도 DB 연결 스레드) ----------


def shipping_users():
    """WAREHOUSE(warehouse-a)와 ADMIN(admin-a)의 로그인한 클라이언트와 토큰 두 쌍."""
    return [signed_in(username) for username in ("warehouse-a", "admin-a")]


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["first-listed-first", "second-listed-first"])
def test_two_different_keys_shipping_the_same_order_have_exactly_one_winner(browser, seeded, reverse_start, evidence):
    order = confirmed((TWL, 2), (MUG, 3))
    users = shipping_users()
    jobs = [lambda c=c, t=t: ship(c, t, order.id, 2) for c, t in users]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409]
    winner = next(i for i, r in responses.items() if r.status_code == 200)
    problem = responses[1 - winner].json()
    assert problem["code"] == "ORDER_STATE_CONFLICT"
    assert conflict_of(problem) == {
        "expected_status": "CONFIRMED",
        "current_status": "SHIPPED",
        "provided_version": 2,
        "current_version": 3,
    }
    assert responses[winner].json()["version"] == 3
    final = SalesOrder.objects.get()
    assert (final.status, final.version) == ("SHIPPED", 3)
    assert final.shipped_by_user_id == User.objects.get(username=("warehouse-a", "admin-a")[winner]).id
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2
    assert (stock_of(TWL), stock_of(MUG)) == ((5, 0), (5, 0))
    assert IdempotencyRecord.objects.count() == 2
    assert_ship_books()
    codes = sorted(r.status_code for r in responses.values())
    evidence(
        "A2b",
        "서로 다른 키로 같은 주문을 동시에 출고하면 정확히 하나만 200이고 다른 하나는 409 ORDER_STATE_CONFLICT다",
        "200 하나, 409 ORDER_STATE_CONFLICT 하나(current SHIPPED v3), SHIP 2행(품목 수), 잔고 한 번만 차감",
        f"{codes[0]} 하나, {codes[1]} {problem['code']} 하나(current {problem['current_status']} "
        f"v{problem['current_version']}), SHIP {StockMovement.objects.filter(type='SHIP').count()}행(품목 수), "
        f"잔고 {'한 번만' if stock_of(TWL) == (5, 0) else '여러 번'} 차감",
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_requests_with_the_same_key_ship_once_and_both_get_the_same_200(browser, seeded, evidence):
    order = confirmed((TWL, 2), (MUG, 3))
    token = sign_in(browser, "warehouse-a")
    key = new_key()
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: ship(c, token, order.id, 2, key) for c in clients])

    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json() == responses[1].json()
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2
    assert (stock_of(TWL), stock_of(MUG)) == ((5, 0), (5, 0))
    assert IdempotencyRecord.objects.count() == 1 and SalesOrder.objects.get().version == 3
    assert_ship_books()
    evidence(
        "A4",
        "같은 키로 동시에 두 번 출고해도 SHIP 원장은 한 번이고 둘 다 같은 200 본문이다",
        "200 200, SHIP 2행(품목 수), 잔고 5/0 5/0, version 3",
        f"{responses[0].status_code} {responses[1].status_code}, "
        f"SHIP {StockMovement.objects.filter(type='SHIP').count()}행(품목 수), "
        f"잔고 {stock_of(TWL)[0]}/{stock_of(TWL)[1]} {stock_of(MUG)[0]}/{stock_of(MUG)[1]}, "
        f"version {SalesOrder.objects.get().version}",
    )


@pytest.mark.django_db(transaction=True)
def test_shipping_and_confirming_orders_that_share_products_never_deadlock(browser, seeded):
    receive_direct(TWL, 100)
    receive_direct(MUG, 100)
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]
    rounds = 8

    for _ in range(rounds):
        to_ship = make_order(ORG_A_ID, [(TWL, 1), (MUG, 1)], status="CONFIRMED", version=2)
        to_confirm = make_order(ORG_A_ID, [(MUG, 1), (TWL, 1)])
        responses = run_in_threads(
            [
                lambda: ship(clients[0], token, to_ship.id, 2),
                lambda: confirm(clients[1], token, to_confirm.id, 1),
            ]
        )
        assert [r.status_code for r in responses] == [200, 200], [r.content for r in responses]

    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 2 * rounds
    # 확정한 주문의 예약만 남고(라운드마다 1), 출고한 주문의 수량은 실재고에서 빠졌다.
    assert (stock_of(TWL), stock_of(MUG)) == ((100 - rounds, rounds), (100 - rounds, rounds))
    assert_ship_books()


# ---------- 잠금 시간 초과 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("held", ["balance", "order"])
def test_lock_timeout_is_503_changes_nothing_and_the_same_key_works_afterwards(shipper, settings, held):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 1))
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
        response = ship(browser, token, order.id, 2, key)
    finally:
        holder.rollback()
        holder.close()

    assert_problem(response, 503, "STORAGE_BUSY")
    assert snapshot() == before
    assert_ship_books()

    retry = ship(browser, token, order.id, 2, key)
    assert retry.status_code == 200 and retry.json()["status"] == "SHIPPED"
    assert (stock_of(TWL), stock_of(MUG)) == ((5, 0), (5, 0))
    assert_ship_books()
