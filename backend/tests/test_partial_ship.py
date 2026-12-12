"""2.0 I-4 부분 출고, 잔량 취소, 일부 출고·종결 상태 검증(2.0 계획 6절, E2-2, E2-7~E2-10).

POST orders/{id}/ship/의 선택 `lines`(품목별 수량), POST orders/{id}/close-remaining/, 일괄 출고가 CONFIRMED만 받는 것, 확정 취소가 CONFIRMED에서만
되는 것을 실제 PostgreSQL 위에서 확인한다. 각 시나리오의 끝에서 원장 불변식(order_helpers.assert_books_balance)을 부른다.
"""

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from config.problems import PROBLEMS
from idempotency.models import IdempotencyRecord
from inventory.models import MovementType, StockMovement
from order_helpers import assert_books_balance, make_order
from sales.models import OrderLine, Shipment, ShipmentLine

from test_auth import ORG_A_ID, ORG_B_ID, assert_problem, browser, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import receive_direct, snapshot, stock_of
from test_order_ship import ORDER_KEYS, confirmed, ship, shipper, signed_in  # noqa: F401
from test_order_ship_batch import ship_batch
from test_order_write import CONFLICT_KEYS, MUG, PLW, PROBLEM_KEYS, TWL, send
from test_receipts import new_key

pytestmark = pytest.mark.django_db

# ---------- 보조 함수 ----------


def ship_lines(client, token, order_id, version, lines, key=None, org_id=ORG_A_ID):
    """lines는 [(품목 id, 수량)]이다. None이면 본문에 lines가 없다(잔량 전부)."""
    body = {"version": version}
    if lines is not None:
        body["lines"] = [{"line_id": str(line_id), "quantity": quantity} for line_id, quantity in lines]
    url = f"/api/v1/organizations/{org_id}/orders/{order_id}/ship/"
    return send(client, token, "post", url, body, key or new_key())


def close_remaining(client, token, order_id, version, note=None, key=None, org_id=ORG_A_ID):
    body = {"version": version}
    if note is not None:
        body["note"] = note
    url = f"/api/v1/organizations/{org_id}/orders/{order_id}/close-remaining/"
    return send(client, token, "post", url, body, key or new_key())


def line_ids(order):
    """주문 품목 id를 position 순서로."""
    return list(OrderLine.objects.filter(order=order).order_by("position").values_list("id", flat=True))


def order_row(order):
    order.refresh_from_db()
    return order


def partial_order(shipper_pair, *pairs, first=None, extra=20):
    """pairs 주문을 만들어 첫 부분 출고까지 API로 진행한다. first는 [(position 0부터, 수량)]이다. 돌려주는 값은 (주문, 품목 id 목록)이다."""
    browser, token = shipper_pair
    order = confirmed(*pairs, extra=extra)
    ids = line_ids(order)
    response = ship_lines(browser, token, order.id, 2, [(ids[index], quantity) for index, quantity in first])
    assert response.status_code == 200, response.content
    return order_row(order), ids


# ---------- 일부 수량 출고 ----------


def test_partial_ship_writes_ledger_balance_shipment_and_state_in_one_transaction(shipper, evidence):
    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 6))
    first, second = line_ids(order)
    before_on_hand = {sku: stock_of(sku) for sku in (TWL, MUG)}

    response = ship_lines(browser, token, order.id, 2, [(first, 4)])

    assert response.status_code == 200
    body = response.json()
    assert set(body) == ORDER_KEYS
    assert (body["status"], body["version"]) == ("PARTIALLY_SHIPPED", 3)
    # 6-E: 완료 출고가 아니므로 shipped_at이 비어 있다. 첫 출고의 시각은 출고 건에서 읽는다.
    assert body["shipped_at"] is None and body["closed_at"] is None
    assert [(line["quantity"], line["shipped_quantity"]) for line in body["lines"]] == [(10, 4), (6, 0)]
    (shipment,) = body["shipments"]
    assert shipment["shipment_no"].startswith("SH-") and shipment["shipped_by"]["display_name"]
    assert [(item["line_id"], item["quantity"]) for item in shipment["lines"]] == [(str(first), 4)]
    # 출고한 만큼만 실재고와 예약이 같이 줄고 나머지 예약은 그대로다.
    assert stock_of(TWL) == (before_on_hand[TWL][0] - 4, before_on_hand[TWL][1] - 4)
    assert stock_of(MUG) == before_on_hand[MUG]
    movement = StockMovement.objects.get(type=MovementType.SHIP)
    assert (movement.on_hand_delta, movement.reserved_delta, movement.order_line_id) == (-4, -4, first)
    assert str(movement.shipment_id) == shipment["id"]
    assert not StockMovement.objects.filter(type=MovementType.RELEASE).exists()
    row = order_row(order)
    assert (row.status, row.version, row.shipped_at, row.shipped_by_user_id) == ("PARTIALLY_SHIPPED", 3, None, None)
    assert row.updated_at == movement.occurred_at == Shipment.objects.get().shipped_at
    assert_books_balance()
    evidence(
        "I4",
        "일부 수량 출고가 SHIP 원장, 잔고, shipped_quantity, 출고 건, 주문 상태를 한 트랜잭션에서 맞춘다",
        "TWL 10개 중 4개 출고: 실재고 -4, 예약 -4, 주문 PARTIALLY_SHIPPED, shipped_at 없음, 장부 일치",
        f"TWL 10개 중 {-movement.on_hand_delta}개 출고: 실재고 {movement.on_hand_delta}, 예약 {movement.reserved_delta}, 주문 {row.status}, "
        f"shipped_at {'없음' if row.shipped_at is None else row.shipped_at}, 장부 일치",
    )


def test_second_partial_ship_keeps_the_state_and_the_last_one_completes_the_order(shipper):
    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 6))
    first, second = line_ids(order)

    assert ship_lines(browser, token, order.id, 2, [(first, 4)]).status_code == 200
    middle = ship_lines(browser, token, order.id, 3, [(first, 6), (second, 1)])
    assert middle.status_code == 200
    assert (middle.json()["status"], middle.json()["version"]) == ("PARTIALLY_SHIPPED", 4)
    assert middle.json()["shipped_at"] is None
    last = ship_lines(browser, token, order.id, 4, [(second, 5)])

    assert last.status_code == 200
    body = last.json()
    assert (body["status"], body["version"]) == ("SHIPPED", 5)
    assert body["shipped_at"] is not None and [line["shipped_quantity"] for line in body["lines"]] == [10, 6]
    # 출고 건은 출고마다 하나이고 번호가 이어진다. 마지막 출고의 시각과 사람이 shipped_at, shipped_by_user다.
    shipments = body["shipments"]
    assert len(shipments) == 3
    assert [shipment["shipment_no"][-6:] for shipment in shipments] == ["000001", "000002", "000003"]
    row = order_row(order)
    assert row.shipped_at == Shipment.objects.order_by("shipped_at").last().shipped_at and row.shipped_by_user_id is not None
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 4
    assert_books_balance()


def test_ship_without_lines_ships_everything_left_of_a_partially_shipped_order(shipper):
    browser, token = shipper
    order, (first, second) = partial_order(shipper, (TWL, 10), (MUG, 6), first=[(0, 4)])

    response = ship(browser, token, order.id, 3)

    assert response.status_code == 200
    body = response.json()
    assert (body["status"], body["version"], [line["shipped_quantity"] for line in body["lines"]]) == ("SHIPPED", 4, [10, 6])
    last = body["shipments"][-1]
    assert [(item["line_id"], item["quantity"]) for item in last["lines"]] == [(str(first), 6), (str(second), 6)]
    assert stock_of(TWL)[1] == 0 and stock_of(MUG)[1] == 0
    assert_books_balance()


def test_ship_without_lines_from_confirmed_still_ships_everything(shipper):
    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 6))
    response = ship(browser, token, order.id, 2)
    assert (response.json()["status"], len(response.json()["shipments"])) == ("SHIPPED", 1)
    assert_books_balance()


def test_ship_with_every_line_in_full_equals_a_full_shipment(shipper):
    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 6))
    first, second = line_ids(order)
    response = ship_lines(browser, token, order.id, 2, [(second, 6), (first, 10)])
    assert (response.json()["status"], response.json()["shipped_at"] is not None) == ("SHIPPED", True)
    assert_books_balance()


# ---------- 잔량 초과 409 ----------


def test_quantity_over_remaining_is_409_with_the_lines_and_changes_nothing(shipper):
    browser, token = shipper
    order, (first, second) = partial_order(shipper, (TWL, 10), (MUG, 6), first=[(0, 7)])
    before = snapshot()

    response = ship_lines(browser, token, order.id, 3, [(first, 3), (second, 7)])

    problem = assert_problem(response, 409, "SHIP_QUANTITY_EXCEEDS_REMAINING")
    assert set(problem) == PROBLEM_KEYS | {"lines"}
    # 넘은 품목만 담는다(첫 품목 3개는 잔량과 같아 넘지 않았다).
    assert problem["lines"] == [{"line_id": str(second), "remaining": 6}]
    after = snapshot()
    # 저장되는 409이므로 멱등 키 행만 하나 늘고 나머지는 그대로다.
    assert after[:4] == before[:4] and after[4] == before[4] + 1 and after[5:] == before[5:]
    assert_books_balance()


def test_over_remaining_names_every_line_that_went_over_in_position_order(shipper):
    browser, token = shipper
    order, (first, second) = partial_order(shipper, (TWL, 10), (MUG, 6), first=[(0, 7)])
    problem = assert_problem(
        ship_lines(browser, token, order.id, 3, [(second, 9), (first, 4)]), 409, "SHIP_QUANTITY_EXCEEDS_REMAINING"
    )
    assert problem["lines"] == [{"line_id": str(first), "remaining": 3}, {"line_id": str(second), "remaining": 6}]


def test_over_remaining_409_is_stored_and_replayed_with_the_same_key(shipper):
    browser, token = shipper
    order = confirmed((TWL, 5))
    (first,) = line_ids(order)
    key = new_key()
    one = ship_lines(browser, token, order.id, 2, [(first, 6)], key=key)
    before = snapshot()
    two = ship_lines(browser, token, order.id, 2, [(first, 6)], key=key)
    assert (one.status_code, two.status_code) == (409, 409)
    assert one.json()["lines"] == two.json()["lines"] == [{"line_id": str(first), "remaining": 5}]
    assert snapshot() == before
    # 같은 키에 다른 수량은 키 충돌이다.
    assert_problem(ship_lines(browser, token, order.id, 2, [(first, 5)], key=key), 409, "IDEMPOTENCY_KEY_CONFLICT")


def test_fully_shipped_line_has_no_remaining_to_ship(shipper):
    browser, token = shipper
    order, (first, second) = partial_order(shipper, (TWL, 10), (MUG, 6), first=[(0, 10)])
    problem = assert_problem(ship_lines(browser, token, order.id, 3, [(first, 1)]), 409, "SHIP_QUANTITY_EXCEEDS_REMAINING")
    assert problem["lines"] == [{"line_id": str(first), "remaining": 0}]
    assert ship_lines(browser, token, order.id, 3, [(second, 6)]).json()["status"] == "SHIPPED"


# ---------- 본문 검증(400) ----------


def invalid_fields(response):
    problem = assert_problem(response, 400, "INVALID_INPUT")
    return [error["field"] for error in problem["errors"]]


@pytest.mark.parametrize(
    "lines, fields",
    [
        ([], ["/lines"]),
        ("not a list", ["/lines"]),
        (None, ["/lines"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001", "quantity": 0}], ["/lines/0/quantity"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001", "quantity": -3}], ["/lines/0/quantity"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001", "quantity": 1.5}], ["/lines/0/quantity"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001", "quantity": True}], ["/lines/0/quantity"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001", "quantity": "2"}], ["/lines/0/quantity"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001"}], ["/lines/0/quantity"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001", "quantity": 1_000_001}], ["/lines/0/quantity"]),
        ([{"quantity": 1}], ["/lines/0/line_id"]),
        ([{"line_id": "nope", "quantity": 1}], ["/lines/0/line_id"]),
        ([{"line_id": 7, "quantity": 1}], ["/lines/0/line_id"]),
        ([{"line_id": "0f6d7f56-9d0f-4c8c-9e7e-0c1c8d6a0001", "quantity": 1, "extra": 1}], ["/lines/0/extra"]),
        (["x"], ["/lines/0"]),
    ],
)
def test_ship_body_lines_are_validated_before_anything_is_read(shipper, lines, fields):
    browser, token = shipper
    order = confirmed((TWL, 5))
    before = snapshot()
    body = {"version": 2, "lines": lines}
    response = send(browser, token, "post", f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/ship/", body, new_key())
    assert invalid_fields(response) == fields
    assert snapshot() == before


def test_duplicate_line_id_is_400_even_when_the_case_differs(shipper):
    browser, token = shipper
    order = confirmed((TWL, 5), (MUG, 5))
    first, _ = line_ids(order)
    body = {
        "version": 2,
        "lines": [{"line_id": str(first), "quantity": 1}, {"line_id": str(first).upper(), "quantity": 2}],
    }
    response = send(browser, token, "post", f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/ship/", body, new_key())
    assert invalid_fields(response) == ["/lines/1/line_id"]


def test_more_than_twenty_lines_is_400(shipper):
    browser, token = shipper
    order = confirmed((TWL, 5))
    (first,) = line_ids(order)
    lines = [(first, 1)] * 21
    response = ship_lines(browser, token, order.id, 2, lines)
    assert invalid_fields(response) == ["/lines"]


def test_line_of_another_order_is_400_and_not_404(shipper):
    browser, token = shipper
    order = confirmed((TWL, 5))
    other = confirmed((MUG, 5))
    (own,) = line_ids(order)
    (foreign,) = line_ids(other)
    before = snapshot()
    response = ship_lines(browser, token, order.id, 2, [(own, 1), (foreign, 1)])
    assert invalid_fields(response) == ["/lines/1/line_id"]
    # 다른 조직의 품목도 같다. 아무것도 쓰지 않았다(키 행도 없다).
    assert snapshot() == before
    receive_direct(TWL, 5, org_id=ORG_B_ID)
    other_org = make_order(ORG_B_ID, [(TWL, 1)], status="CONFIRMED", version=2)
    (b_line,) = line_ids(other_org)
    assert invalid_fields(ship_lines(browser, token, order.id, 2, [(b_line, 1)])) == ["/lines/0/line_id"]
    assert_books_balance()


def test_unknown_top_level_key_is_still_400(shipper):
    browser, token = shipper
    order = confirmed((TWL, 5))
    response = send(
        browser, token, "post", f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/ship/", {"version": 2, "quantity": 1}, new_key()
    )
    assert invalid_fields(response) == ["/quantity"]


def test_state_conflict_comes_before_the_lines_check(shipper):
    """R27: 상태와 버전(409, 저장됨)이 품목 확인(400)보다 먼저다."""
    browser, token = shipper
    order = confirmed((TWL, 5))
    (own,) = line_ids(order)
    problem = assert_problem(
        ship_lines(browser, token, order.id, 1, [(own, 99)]), 409, "ORDER_STATE_CONFLICT"
    )
    assert problem["current_version"] == 2


# ---------- 상태 ----------


def test_ship_conflict_lists_both_statuses_it_can_start_from(shipper):
    browser, token = shipper
    draft = make_order(ORG_A_ID, [(TWL, 1)])
    problem = assert_problem(ship(browser, token, draft.id, 1), 409, "ORDER_STATE_CONFLICT")
    assert set(problem) == PROBLEM_KEYS | CONFLICT_KEYS | {"expected_statuses"}
    assert (problem["expected_status"], problem["expected_statuses"]) == ("CONFIRMED", ["CONFIRMED", "PARTIALLY_SHIPPED"])


@pytest.mark.parametrize("status", ["SHIPPED", "CLOSED", "CANCELLED"])
def test_ship_is_409_after_the_order_left_the_shippable_states(shipper, status):
    browser, token = shipper
    receive_direct(TWL, 20)
    extra = {"shipped": {TWL: 1}} if status == "CLOSED" else {}
    order = make_order(ORG_A_ID, [(TWL, 4)], status=status, version=4, **extra)
    before = snapshot()
    problem = assert_problem(ship(browser, token, order.id, 4), 409, "ORDER_STATE_CONFLICT")
    assert (problem["current_status"], problem["expected_statuses"]) == (status, ["CONFIRMED", "PARTIALLY_SHIPPED"])
    assert snapshot()[:4] == before[:4]


def test_only_warehouse_and_admin_may_ship_partially(seeded, browser):
    order = confirmed((TWL, 5))
    (first,) = line_ids(order)
    client, token = signed_in("sales-a")
    assert_problem(ship_lines(client, token, order.id, 2, [(first, 1)]), 403, "ROLE_REQUIRED")
    admin, admin_token = signed_in("admin-a")
    assert ship_lines(admin, admin_token, order.id, 2, [(first, 1)]).status_code == 200


# ---------- 정규 해시 ----------


def test_lines_hash_is_order_insensitive_and_a_reordered_resend_replays(shipper):
    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 6))
    first, second = line_ids(order)
    key = new_key()
    one = ship_lines(browser, token, order.id, 2, [(first, 3), (second, 2)], key=key)
    assert one.status_code == 200
    before = snapshot()
    two = ship_lines(browser, token, order.id, 2, [(second, 2), (first, 3)], key=key)
    assert two.status_code == 200 and two.json() == one.json()
    assert snapshot() == before
    assert Shipment.objects.count() == 1


def test_a_different_quantity_or_a_missing_lines_with_the_same_key_is_a_key_conflict(shipper):
    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 6))
    first, second = line_ids(order)
    key = new_key()
    assert ship_lines(browser, token, order.id, 2, [(first, 3)], key=key).status_code == 200
    assert_problem(ship_lines(browser, token, order.id, 2, [(first, 4)], key=key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_problem(ship_lines(browser, token, order.id, 2, None, key=key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_problem(ship_lines(browser, token, order.id, 2, [(first, 3), (second, 1)], key=key), 409, "IDEMPOTENCY_KEY_CONFLICT")


def test_a_key_stored_by_a_ship_body_without_lines_still_replays(shipper):
    """부분 출고 전에 저장된 키(본문이 {"version": n}뿐)의 해시는 그대로다: lines는 있을 때만 정규 본문에 들어간다."""
    from idempotency.service import canonical_request_hash
    from sales.views import canonical_ship

    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 6))
    key = new_key()
    first = ship(browser, token, order.id, 2, key=key)
    assert first.status_code == 200
    assert canonical_ship(2, None) == {"version": 2}
    stored = IdempotencyRecord.objects.get(key=key)
    assert stored.request_hash == canonical_request_hash("POST", "orders.ship", str(order.id), {"version": 2})
    before = snapshot()
    again = ship(browser, token, order.id, 2, key=key)
    assert again.status_code == 200 and again.json() == first.json()
    assert snapshot() == before
    # lines가 있는 본문은 다른 요청이다.
    assert canonical_request_hash("POST", "orders.ship", str(order.id), canonical_ship(2, [])) != stored.request_hash


# ---------- 잔량 취소(close-remaining) ----------


def test_close_remaining_releases_only_lines_with_remaining_and_closes_the_order(shipper, evidence):
    browser, token = shipper
    order, (first, second, third) = partial_order(shipper, (TWL, 10), (MUG, 6), (PLW, 4), first=[(0, 10), (1, 2)])
    reserved_before = {sku: stock_of(sku)[1] for sku in (TWL, MUG, PLW)}
    on_hand_before = {sku: stock_of(sku)[0] for sku in (TWL, MUG, PLW)}
    assert reserved_before[TWL] == 0 and reserved_before[MUG] == 4 and reserved_before[PLW] == 4
    ship_movements = StockMovement.objects.filter(type=MovementType.SHIP).count()

    response = close_remaining(browser, token, order.id, 3, note="  거래처가 남은 수량을 취소함  ")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == ORDER_KEYS
    assert (body["status"], body["version"]) == ("CLOSED", 4)
    assert body["shipped_at"] is None and body["closed_at"] is not None and body["close_note"] == "거래처가 남은 수량을 취소함"
    assert body["closed_by"]["display_name"]
    assert [line["shipped_quantity"] for line in body["lines"]] == [10, 2, 0]
    # RELEASE는 잔량이 있는 품목에만, 잔량만큼이다. 이미 다 나간 TWL에는 행이 없다.
    releases = {m.order_line_id: m for m in StockMovement.objects.filter(type=MovementType.RELEASE)}
    assert set(releases) == {second, third}
    assert (releases[second].reserved_delta, releases[third].reserved_delta) == (-4, -4)
    assert all(m.on_hand_delta == 0 for m in releases.values())
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == ship_movements
    assert (stock_of(TWL)[1], stock_of(MUG)[1], stock_of(PLW)[1]) == (0, 0, 0)
    assert {sku: stock_of(sku)[0] for sku in (TWL, MUG, PLW)} == on_hand_before
    row = order_row(order)
    assert (row.status, row.shipped_at, row.shipped_by_user_id) == ("CLOSED", None, None)
    assert row.closed_at == row.updated_at == releases[second].occurred_at and row.closed_by_user.username == "warehouse-a"
    assert_books_balance()
    evidence(
        "I4b",
        "잔량 취소는 잔량이 있는 품목에만 RELEASE를 쓰고(잔량 0 품목은 행 없음) 주문을 종결한다",
        "3품목 중 TWL은 전량 출고: RELEASE 2행(각 4), 예약 0, 주문 CLOSED, 장부 일치",
        f"3품목 중 TWL은 전량 출고: RELEASE {StockMovement.objects.filter(type=MovementType.RELEASE).count()}행"
        f"(각 {-releases[second].reserved_delta}), 예약 {stock_of(MUG)[1]}, 주문 {row.status}, 장부 일치",
    )


def test_close_remaining_without_a_note_stores_null_and_a_blank_note_too(shipper):
    browser, token = shipper
    order, _ = partial_order(shipper, (TWL, 10), first=[(0, 4)])
    body = close_remaining(browser, token, order.id, 3, note="   ").json()
    assert (body["status"], body["close_note"]) == ("CLOSED", None)


def test_close_remaining_replays_with_the_same_key_and_is_409_with_another(shipper):
    browser, token = shipper
    order, _ = partial_order(shipper, (TWL, 10), first=[(0, 4)])
    key = new_key()
    one = close_remaining(browser, token, order.id, 3, key=key)
    before = snapshot()
    two = close_remaining(browser, token, order.id, 3, key=key)
    assert two.status_code == 200 and two.json() == one.json() and snapshot() == before
    problem = assert_problem(close_remaining(browser, token, order.id, 3), 409, "ORDER_STATE_CONFLICT")
    assert (problem["expected_status"], problem["current_status"]) == ("PARTIALLY_SHIPPED", "CLOSED")
    assert "expected_statuses" not in problem


@pytest.mark.parametrize("status", ["DRAFT", "CONFIRMED", "SHIPPED", "CANCELLED"])
def test_close_remaining_is_only_for_partially_shipped_orders(shipper, status):
    browser, token = shipper
    receive_direct(TWL, 20)
    order = make_order(ORG_A_ID, [(TWL, 4)], status=status, version=2)
    before = snapshot()
    problem = assert_problem(close_remaining(browser, token, order.id, 2), 409, "ORDER_STATE_CONFLICT")
    assert (problem["expected_status"], problem["current_status"]) == ("PARTIALLY_SHIPPED", status)
    assert snapshot()[:4] == before[:4]


def test_close_remaining_with_a_stale_version_is_409(shipper):
    browser, token = shipper
    order, _ = partial_order(shipper, (TWL, 10), first=[(0, 4)])
    problem = assert_problem(close_remaining(browser, token, order.id, 2), 409, "ORDER_STATE_CONFLICT")
    assert (problem["provided_version"], problem["current_version"]) == (2, 3)


def test_close_remaining_body_is_validated(shipper):
    browser, token = shipper
    order, _ = partial_order(shipper, (TWL, 10), first=[(0, 4)])
    url = f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/close-remaining/"
    for body, fields in (
        ({"version": 3, "note": "가" * 201}, ["/note"]),
        ({"version": 3, "note": 5}, ["/note"]),
        ({"version": 3, "lines": []}, ["/lines"]),
        ({}, ["/version"]),
    ):
        assert invalid_fields(send(browser, token, "post", url, body, new_key())) == fields
    assert close_remaining(browser, token, order.id, 3, note="가" * 200).status_code == 200


def test_only_warehouse_and_admin_may_close_the_remaining(seeded, browser):
    receive_direct(TWL, 20)
    order = make_order(ORG_A_ID, [(TWL, 4)], status="PARTIALLY_SHIPPED", shipped={TWL: 1}, version=3)
    sales_client, sales_token = signed_in("sales-a")
    assert_problem(close_remaining(sales_client, sales_token, order.id, 3), 403, "ROLE_REQUIRED")
    admin, admin_token = signed_in("admin-a")
    assert close_remaining(admin, admin_token, order.id, 3).status_code == 200
    assert_books_balance()


def test_close_remaining_of_another_organizations_order_is_404(shipper):
    browser, token = shipper
    receive_direct(TWL, 20, org_id=ORG_B_ID)
    other = make_order(ORG_B_ID, [(TWL, 4)], status="PARTIALLY_SHIPPED", shipped={TWL: 1}, version=3)
    assert_problem(close_remaining(browser, token, other.id, 3), 404, "NOT_FOUND")
    assert_problem(close_remaining(browser, token, "not-a-uuid", 3), 404, "NOT_FOUND")


def test_closed_order_cannot_be_shipped_cancelled_or_closed_again(shipper):
    browser, token = shipper
    order, (first, second) = partial_order(shipper, (TWL, 10), (MUG, 6), first=[(0, 4)])
    assert close_remaining(browser, token, order.id, 3).status_code == 200
    assert_problem(ship(browser, token, order.id, 4), 409, "ORDER_STATE_CONFLICT")
    assert_problem(ship_lines(browser, token, order.id, 4, [(first, 1)]), 409, "ORDER_STATE_CONFLICT")
    assert_problem(close_remaining(browser, token, order.id, 4), 409, "ORDER_STATE_CONFLICT")
    sales_client, sales_token = signed_in("sales-a")
    cancel_url = f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/cancel/"
    problem = assert_problem(send(sales_client, sales_token, "post", cancel_url, {"version": 4}, new_key()), 409, "ORDER_STATE_CONFLICT")
    assert (problem["expected_status"], problem["current_status"]) == ("CONFIRMED", "CLOSED")
    assert_books_balance()


# ---------- 확정 취소와 일괄 출고 ----------


def test_confirm_cancel_is_refused_once_part_of_the_order_has_shipped(shipper):
    browser, token = shipper
    order, _ = partial_order(shipper, (TWL, 10), first=[(0, 4)])
    sales_client, sales_token = signed_in("sales-a")
    cancel_url = f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/cancel/"
    before = snapshot()
    problem = assert_problem(send(sales_client, sales_token, "post", cancel_url, {"version": 3}, new_key()), 409, "ORDER_STATE_CONFLICT")
    assert (problem["expected_status"], problem["current_status"]) == ("CONFIRMED", "PARTIALLY_SHIPPED")
    assert snapshot()[:4] == before[:4]
    assert_books_balance()


def test_batch_ship_rejects_a_partially_shipped_order_and_ships_nothing(shipper):
    browser, token = shipper
    partial, _ = partial_order(shipper, (TWL, 10), first=[(0, 4)])
    plain = confirmed((MUG, 3))
    before = snapshot()

    response = ship_batch(browser, token, [(partial.id, 3), (plain.id, 2)])

    problem = assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    (conflict,) = problem["conflicts"]
    assert conflict == {
        "id": str(partial.id),
        "expected_status": "CONFIRMED",
        "current_status": "PARTIALLY_SHIPPED",
        "provided_version": 3,
        "current_version": 3,
    }
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 1 and after[5:] == before[5:]
    assert (order_row(plain).status, order_row(partial).status) == ("CONFIRMED", "PARTIALLY_SHIPPED")
    assert_books_balance()


def test_batch_ship_still_ships_confirmed_orders_in_full_with_shipment_lines_equal_to_the_quantity(shipper):
    browser, token = shipper
    plain = confirmed((MUG, 3), (TWL, 2))
    assert ship_batch(browser, token, [(plain.id, 2)]).status_code == 200
    assert sorted(ShipmentLine.objects.values_list("quantity", flat=True)) == [2, 3]
    assert [line.shipped_quantity for line in plain.lines.order_by("position")] == [3, 2]
    assert_books_balance()


# ---------- 읽기 ----------


def test_detail_reads_shipped_quantity_closed_columns_and_shipments(seeded, browser):
    client, _ = signed_in("sales-a")
    receive_direct(TWL, 20)
    receive_direct(MUG, 20)
    order = make_order(
        ORG_A_ID, [(TWL, 4), (MUG, 3)], status="CLOSED", shipped={TWL: 4, MUG: 1}, version=4, close_note="취소 요청"
    )
    body = client.get(f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/").json()
    assert (body["status"], body["version"], body["close_note"]) == ("CLOSED", 4, "취소 요청")
    assert body["closed_at"] and body["closed_by"]["display_name"] and body["shipped_at"] is None
    assert [(line["quantity"], line["shipped_quantity"]) for line in body["lines"]] == [(4, 4), (3, 1)]
    (shipment,) = body["shipments"]
    assert [(item["line_id"], item["quantity"]) for item in shipment["lines"]] == [
        (str(line.id), line.shipped_quantity) for line in order.lines.order_by("position")
    ]
    # 상세의 이력(원장)도 RESERVE, SHIP, RELEASE로 읽힌다.
    movements = client.get(body["movements_url"]).json()["results"]
    assert sorted(row["type"] for row in movements) == ["RELEASE", "RESERVE", "RESERVE", "SHIP", "SHIP"]


def test_detail_query_count_does_not_grow_with_shipments(shipper):
    browser, token = shipper
    order = confirmed((TWL, 10), (MUG, 10), extra=50)
    first, second = line_ids(order)
    url = f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/"

    def count():
        with CaptureQueriesContext(connection) as queries:
            assert browser.get(url).status_code == 200
        return len(queries)

    version = 2
    counts = []
    for index in range(4):
        assert ship_lines(browser, token, order.id, version, [([first, second][index % 2], 1)]).status_code == 200
        version += 1
        counts.append(count())
    assert len(set(counts)) == 1, counts


def test_problem_code_is_documented_in_the_problem_table():
    status, title, detail, recovery = PROBLEMS["SHIP_QUANTITY_EXCEEDS_REMAINING"]
    assert status == 409 and title and detail and recovery
