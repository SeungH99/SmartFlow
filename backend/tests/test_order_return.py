"""2.0 I-5 반품 검증(2.0 계획 7절, E2-8, E2-12): POST orders/{id}/return/.

출고된 주문(SHIPPED, PARTIALLY_SHIPPED, CLOSED)에서 출고한 만큼 실재고로 되돌리는 쓰기를 실제 PostgreSQL 위에서 확인한다. 각 시나리오의 끝에서
원장 불변식(order_helpers.assert_books_balance: 잔고 = 원장 합, RETURN <= SHIP, 반품 품목 = RETURN 원장)을 부른다.
"""

import pytest
from django.db import IntegrityError, connection, transaction
from django.db.models import Sum
from django.test.utils import CaptureQueriesContext

from config.problems import PROBLEMS
from idempotency.models import IdempotencyRecord
from inventory.models import STOCK_LIMIT, MovementType, StockBalance, StockMovement
from order_helpers import assert_books_balance, make_order, make_return
from organizations.models import Membership
from sales.models import OrderLine, OrderReturn, OrderReturnLine, SalesOrder

from test_auth import ORG_A_ID, ORG_B_ID, assert_problem, browser, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import receive_direct, snapshot, stock_of
from test_order_ship import ORDER_KEYS, signed_in  # noqa: F401
from test_order_write import CONFLICT_KEYS, MUG, PLW, TWL, send
from test_partial_ship import line_ids, ship_lines
from test_receipts import new_key

pytestmark = pytest.mark.django_db

# ---------- 보조 함수 ----------


def return_url(order_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/orders/{order_id}/return/"


def do_return(client, token, order_id, version, lines, reason="CHANGE_OF_MIND", note=None, key=None, org_id=ORG_A_ID):
    """lines는 [(품목 id, 수량)]이다. note가 None이면 본문에 note가 없다."""
    body = {"version": version, "reason": reason, "lines": [{"line_id": str(line_id), "quantity": quantity} for line_id, quantity in lines]}
    if note is not None:
        body["note"] = note
    return send(client, token, "post", return_url(order_id, org_id), body, key or new_key())


def shipped(*pairs, extra=5, version=3, org_id=ORG_A_ID, **options):
    """수량 + extra만큼 입고해 두고 ORM으로 만든 SHIPPED 주문(RESERVE와 SHIP 행 반영). 순서가 position이다."""
    for sku, quantity in pairs:
        receive_direct(sku, quantity + extra, org_id=org_id)
    return make_order(org_id, list(pairs), status="SHIPPED", version=version, **options)


def invalid_fields(response):
    problem = assert_problem(response, 400, "INVALID_INPUT")
    return [error["field"] for error in problem["errors"]]


@pytest.fixture
def warehouse(browser, seeded):
    from test_receipts import sign_in

    return browser, sign_in(browser, "warehouse-a")


# ---------- 쓰기 효과 ----------


def test_return_writes_ledger_balance_return_lines_and_returned_quantity_in_one_transaction(warehouse, evidence):
    browser, token = warehouse
    order = shipped((TWL, 10), (MUG, 6))
    first, second = line_ids(order)
    before = {sku: stock_of(sku) for sku in (TWL, MUG)}

    response = do_return(browser, token, order.id, 3, [(first, 4)], note="상자 파손")

    assert response.status_code == 200, response.content
    body = response.json()
    assert set(body) == ORDER_KEYS
    # 7-F: 주문 상태는 그대로이고 version만 오른다.
    assert (body["status"], body["version"]) == ("SHIPPED", 4)
    assert [(line["quantity"], line["shipped_quantity"], line["returned_quantity"]) for line in body["lines"]] == [(10, 10, 4), (6, 6, 0)]
    (record,) = body["returns"]
    assert record["return_no"].startswith("RT-") and record["reason"] == "CHANGE_OF_MIND" and record["note"] == "상자 파손"
    assert record["created_by"]["display_name"]
    assert [(item["line_id"], item["quantity"]) for item in record["lines"]] == [(str(first), 4)]
    # 반품한 만큼 실재고만 늘고 예약은 그대로다. 판매 가능이 같이 는다.
    assert stock_of(TWL) == (before[TWL][0] + 4, before[TWL][1])
    assert stock_of(MUG) == before[MUG]
    movement = StockMovement.objects.get(type=MovementType.RETURN)
    assert (movement.on_hand_delta, movement.reserved_delta, movement.order_line_id) == (4, 0, first)
    assert str(movement.return_record_id) == record["id"]
    row = SalesOrder.objects.get(id=order.id)
    assert (row.status, row.version) == ("SHIPPED", 4)
    assert row.updated_at == movement.occurred_at == OrderReturn.objects.get().created_at
    assert not StockMovement.objects.filter(type=MovementType.RELEASE).exists()
    assert_books_balance()
    evidence(
        "I5",
        "반품이 RETURN 원장, 잔고, returned_quantity, 반품 건을 한 트랜잭션에서 맞추고 주문 상태는 그대로 둔다",
        "TWL 10개 중 4개 반품: 실재고 +4, 예약 0, 주문 SHIPPED v4, 장부 일치",
        f"TWL 10개 중 {movement.on_hand_delta}개 반품: 실재고 +{movement.on_hand_delta}, 예약 {movement.reserved_delta}, 주문 {row.status} v{row.version}, 장부 일치",
    )


def test_returned_stock_is_available_at_once_and_does_not_revive_the_reservation(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 10))
    (line,) = line_ids(order)
    on_hand, reserved = stock_of(TWL)
    assert do_return(browser, token, order.id, 3, [(line, 10)]).status_code == 200
    assert stock_of(TWL) == (on_hand + 10, reserved)
    assert StockBalance.objects.get(product__sku=TWL, org_id=ORG_A_ID).on_hand - reserved == on_hand - reserved + 10
    assert_books_balance()


def test_return_numbers_follow_the_org_and_year_sequence(warehouse):
    browser, token = warehouse
    first = shipped((TWL, 4))
    second = shipped((MUG, 4))
    (a,) = line_ids(first)
    (b,) = line_ids(second)
    one = do_return(browser, token, first.id, 3, [(a, 1)])
    two = do_return(browser, token, second.id, 3, [(b, 1)])
    three = do_return(browser, token, first.id, 4, [(a, 1)])
    numbers = [r.json()["returns"][-1]["return_no"] for r in (one, two, three)]
    year = numbers[0][3:7]
    assert numbers == [f"RT-{year}-000001", f"RT-{year}-000002", f"RT-{year}-000003"]
    assert [r["return_no"] for r in three.json()["returns"]] == [numbers[0], numbers[2]]
    assert_books_balance()


# ---------- 반품 가능 수량 경계 ----------


def test_returning_the_whole_shipped_quantity_is_allowed_and_one_more_is_a_stored_409(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 5))
    (line,) = line_ids(order)
    key = new_key()
    over = do_return(browser, token, order.id, 3, [(line, 6)], key=key)
    problem = assert_problem(over, 409, "RETURN_EXCEEDS_RETURNABLE")
    assert problem["lines"] == [{"line_id": str(line), "returnable": 5}]
    before = snapshot()
    replay = do_return(browser, token, order.id, 3, [(line, 6)], key=key)
    assert replay.status_code == 409 and replay.json()["lines"] == problem["lines"]
    assert snapshot() == before
    assert not OrderReturn.objects.exists() and not StockMovement.objects.filter(type=MovementType.RETURN).exists()

    ok = do_return(browser, token, order.id, 3, [(line, 5)])
    assert ok.status_code == 200 and ok.json()["lines"][0]["returned_quantity"] == 5
    assert_books_balance()


def test_splitting_the_returns_sums_up_to_the_shipped_quantity_and_no_more(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 10), (MUG, 3))
    first, second = line_ids(order)
    assert do_return(browser, token, order.id, 3, [(first, 3)]).status_code == 200
    assert do_return(browser, token, order.id, 4, [(first, 3), (second, 3)]).status_code == 200
    last = do_return(browser, token, order.id, 5, [(first, 4)])
    assert last.status_code == 200 and last.json()["version"] == 6
    exceeded = do_return(browser, token, order.id, 6, [(first, 1), (second, 1)])
    problem = assert_problem(exceeded, 409, "RETURN_EXCEEDS_RETURNABLE")
    assert problem["lines"] == [{"line_id": str(first), "returnable": 0}, {"line_id": str(second), "returnable": 0}]
    line_rows = OrderLine.objects.filter(order=order).order_by("position")
    assert [line.returned_quantity for line in line_rows] == [10, 3]
    assert OrderReturn.objects.count() == 3 and OrderReturnLine.objects.aggregate(total=Sum("quantity"))["total"] == 13
    assert_books_balance()


def test_all_lines_over_the_returnable_quantity_are_listed_in_position_order(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 2), (MUG, 2), (PLW, 2))
    first, second, third = line_ids(order)
    problem = assert_problem(
        do_return(browser, token, order.id, 3, [(third, 3), (first, 1), (second, 9)]), 409, "RETURN_EXCEEDS_RETURNABLE"
    )
    assert problem["lines"] == [{"line_id": str(second), "returnable": 2}, {"line_id": str(third), "returnable": 2}]
    assert_books_balance()


# ---------- 상태 ----------


@pytest.mark.parametrize("status", ["DRAFT", "CONFIRMED", "CANCELLED"])
def test_orders_that_were_never_shipped_are_state_conflicts(warehouse, status):
    browser, token = warehouse
    if status != "DRAFT":
        receive_direct(TWL, 20)
    order = make_order(ORG_A_ID, [(TWL, 5)], status=status, version=3)
    (line,) = line_ids(order)
    before = snapshot()
    problem = assert_problem(do_return(browser, token, order.id, 3, [(line, 1)]), 409, "ORDER_STATE_CONFLICT")
    assert (problem["expected_status"], problem["expected_statuses"], problem["current_status"]) == (
        "SHIPPED",
        ["SHIPPED", "PARTIALLY_SHIPPED", "CLOSED"],
        status,
    )
    assert set(CONFLICT_KEYS) <= set(problem)
    # 저장되는 409라 키 행(IdempotencyRecord) 하나만 늘고, 주문, 품목, 잔고, 원장, 출고 건, 반품 건은 그대로다.
    assert snapshot()[:4] == before[:4] and snapshot()[5:] == before[5:]


def test_a_stale_version_is_a_state_conflict_even_when_the_status_matches(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 5))
    (line,) = line_ids(order)
    problem = assert_problem(do_return(browser, token, order.id, 2, [(line, 1)]), 409, "ORDER_STATE_CONFLICT")
    assert (problem["provided_version"], problem["current_version"], problem["current_status"]) == (2, 3, "SHIPPED")
    assert not OrderReturn.objects.exists()
    assert_books_balance()


def test_partially_shipped_order_returns_what_it_shipped_and_the_rest_ships_by_quantity_minus_shipped(warehouse):
    browser, token = warehouse
    receive_direct(TWL, 30)
    order = make_order(ORG_A_ID, [(TWL, 10)], status="PARTIALLY_SHIPPED", shipped={TWL: 6}, version=3)
    (line,) = line_ids(order)
    assert_problem(do_return(browser, token, order.id, 3, [(line, 7)]), 409, "RETURN_EXCEEDS_RETURNABLE")
    response = do_return(browser, token, order.id, 3, [(line, 6)])
    assert response.status_code == 200 and response.json()["status"] == "PARTIALLY_SHIPPED"
    # 반품은 예약을 되살리지 않는다: 남은 출고는 quantity - shipped_quantity(4)까지다.
    over = ship_lines(browser, token, order.id, 4, [(line, 5)])
    assert_problem(over, 409, "SHIP_QUANTITY_EXCEEDS_REMAINING")
    done = ship_lines(browser, token, order.id, 4, [(line, 4)])
    assert done.status_code == 200 and done.json()["status"] == "SHIPPED"
    # 부분 출고가 먼저 늘리면 반품 가능 수량도 는다(10 - 6 = 4).
    again = do_return(browser, token, order.id, 5, [(line, 4)])
    assert again.status_code == 200 and again.json()["lines"][0]["returned_quantity"] == 10
    assert_books_balance()


def test_closed_order_can_return_what_it_shipped(warehouse, evidence):
    browser, token = warehouse
    receive_direct(TWL, 30)
    receive_direct(MUG, 30)
    order = make_order(ORG_A_ID, [(TWL, 10), (MUG, 6)], status="CLOSED", shipped={TWL: 10, MUG: 2}, version=4)
    first, second = line_ids(order)
    reserved = {sku: stock_of(sku)[1] for sku in (TWL, MUG)}
    # 출고하지 않은 수량은 반품할 수 없다(MUG 2개만 나갔다).
    assert_problem(do_return(browser, token, order.id, 4, [(second, 3)]), 409, "RETURN_EXCEEDS_RETURNABLE")
    response = do_return(browser, token, order.id, 4, [(first, 10), (second, 2)], reason="OTHER", note="종결 뒤 회수")
    assert response.status_code == 200, response.content
    body = response.json()
    assert (body["status"], body["version"], body["closed_at"] is not None) == ("CLOSED", 5, True)
    assert [line["returned_quantity"] for line in body["lines"]] == [10, 2]
    assert {sku: stock_of(sku)[1] for sku in (TWL, MUG)} == reserved
    assert_books_balance()
    evidence(
        "I5b",
        "잔량 취소로 종결(CLOSED)한 주문도 이미 출고한 만큼은 반품할 수 있다",
        "CLOSED 주문에서 출고분 12개 반품: 200, 상태 CLOSED 그대로, 예약 불변, 장부 일치",
        f"CLOSED 주문에서 출고분 {sum(line['returned_quantity'] for line in body['lines'])}개 반품: 200, 상태 {body['status']} 그대로, 예약 불변, 장부 일치",
    )


# ---------- 역할과 조직 ----------


def test_roles_admin_and_warehouse_may_return_and_sales_may_not(browser, seeded):
    order = shipped((TWL, 9))
    (line,) = line_ids(order)
    sales_client, sales_token = signed_in("sales-a")
    before = snapshot()
    assert_problem(do_return(sales_client, sales_token, order.id, 3, [(line, 1)]), 403, "ROLE_REQUIRED")
    assert snapshot() == before
    warehouse_client, warehouse_token = signed_in("warehouse-a")
    assert do_return(warehouse_client, warehouse_token, order.id, 3, [(line, 1)]).status_code == 200
    admin_client, admin_token = signed_in("admin-a")
    assert do_return(admin_client, admin_token, order.id, 4, [(line, 1)]).status_code == 200
    assert OrderReturn.objects.count() == 2
    assert_books_balance()


def test_another_organizations_order_and_a_malformed_id_are_404(warehouse):
    browser, token = warehouse
    receive_direct(TWL, 20, org_id=ORG_B_ID)
    other = make_order(ORG_B_ID, [(TWL, 4)], status="SHIPPED", version=3)
    (other_line,) = line_ids(other)
    before = snapshot()
    assert_problem(do_return(browser, token, other.id, 3, [(other_line, 1)]), 404, "NOT_FOUND")
    assert_problem(do_return(browser, token, "not-a-uuid", 3, [(other_line, 1)]), 404, "NOT_FOUND")
    assert snapshot() == before


def test_a_line_of_another_order_or_organization_is_400_and_writes_nothing(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 5))
    other = shipped((MUG, 5))
    (own,) = line_ids(order)
    (foreign,) = line_ids(other)
    before = snapshot()
    assert invalid_fields(do_return(browser, token, order.id, 3, [(own, 1), (foreign, 1)])) == ["/lines/1/line_id"]
    assert snapshot() == before
    receive_direct(TWL, 5, org_id=ORG_B_ID)
    b_order = make_order(ORG_B_ID, [(TWL, 1)], status="SHIPPED", version=3)
    (b_line,) = line_ids(b_order)
    assert invalid_fields(do_return(browser, token, order.id, 3, [(b_line, 1)])) == ["/lines/0/line_id"]
    assert_books_balance()


# ---------- 멱등 ----------


def test_same_key_same_body_replays_and_different_body_is_a_key_conflict(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 10), (MUG, 6))
    first, second = line_ids(order)
    key = new_key()
    one = do_return(browser, token, order.id, 3, [(first, 2), (second, 1)], key=key)
    snapshot_after_first = snapshot()
    keys_after_first = IdempotencyRecord.objects.count()
    # 항목 순서만 다른 재전송은 같은 요청이다(line_id 정렬 해시).
    two = do_return(browser, token, order.id, 3, [(second, 1), (first, 2)], key=key)
    assert (one.status_code, two.status_code) == (200, 200) and one.json() == two.json()
    assert snapshot() == snapshot_after_first and IdempotencyRecord.objects.count() == keys_after_first
    assert OrderReturn.objects.count() == 1
    for other_body in (
        dict(lines=[(first, 3), (second, 1)]),
        dict(lines=[(first, 2), (second, 1)], reason="DEFECT_DAMAGE"),
        dict(lines=[(first, 2), (second, 1)], note="다른 메모"),
        dict(lines=[(first, 2)]),
    ):
        lines = other_body.pop("lines")
        assert_problem(do_return(browser, token, order.id, 3, lines, key=key, **other_body), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert OrderReturn.objects.count() == 1
    assert_books_balance()


def test_an_input_error_is_not_stored_and_the_key_can_be_reused(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 5))
    (line,) = line_ids(order)
    key = new_key()
    assert invalid_fields(do_return(browser, token, order.id, 3, [(line, 0)], key=key)) == ["/lines/0/quantity"]
    assert IdempotencyRecord.objects.filter(operation="orders.return").count() == 0
    assert do_return(browser, token, order.id, 3, [(line, 1)], key=key).status_code == 200


# ---------- 입력 검증 ----------


def raw_return(browser, token, order_id, body):
    return send(browser, token, "post", return_url(order_id), body, new_key())


@pytest.mark.parametrize(
    "mutate, fields",
    [
        (lambda b: b.pop("reason"), ["/reason"]),
        (lambda b: b.update(reason="SOMETHING"), ["/reason"]),
        (lambda b: b.update(reason=3), ["/reason"]),
        (lambda b: b.update(reason="OTHER"), ["/note"]),
        (lambda b: b.update(reason="OTHER", note="   "), ["/note"]),
        (lambda b: b.update(note="가" * 201), ["/note"]),
        (lambda b: b.update(note=5), ["/note"]),
        (lambda b: b.update(note="a\x00b"), ["/note"]),
        (lambda b: b.pop("lines"), ["/lines"]),
        (lambda b: b.update(lines=[]), ["/lines"]),
        (lambda b: b.update(lines="x"), ["/lines"]),
        (lambda b: b.update(lines=[{"line_id": "L", "quantity": 1}] * 21), ["/lines"]),
        (lambda b: b.update(extra=1), ["/extra"]),
        (lambda b: b.pop("version"), ["/version"]),
        (lambda b: b["lines"][0].update(quantity=0), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=-1), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=1.5), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity="1"), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=True), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=1000001), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].pop("quantity"), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(line_id="nope"), ["/lines/0/line_id"]),
        (lambda b: b["lines"][0].pop("line_id"), ["/lines/0/line_id"]),
        (lambda b: b["lines"][0].update(unit_price=1), ["/lines/0/unit_price"]),
        (lambda b: b["lines"].append(dict(b["lines"][0])), ["/lines/1/line_id"]),
    ],
)
def test_malformed_bodies_are_400_and_write_nothing(warehouse, mutate, fields):
    browser, token = warehouse
    order = shipped((TWL, 5))
    (line,) = line_ids(order)
    body = {"version": 3, "reason": "CHANGE_OF_MIND", "lines": [{"line_id": str(line), "quantity": 1}]}
    mutate(body)
    if body.get("lines") and isinstance(body["lines"], list) and body["lines"][0].get("line_id") == "L":
        body["lines"] = [{"line_id": str(line), "quantity": 1}] * 21
    before = snapshot()
    assert invalid_fields(raw_return(browser, token, order.id, body)) == fields
    assert snapshot() == before


def test_a_non_object_body_is_400(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 5))
    assert invalid_fields(raw_return(browser, token, order.id, [1])) == [""]


def test_reasons_other_than_other_keep_an_optional_note_and_other_needs_one(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 9))
    (line,) = line_ids(order)
    version = 3
    for reason, note in (("CHANGE_OF_MIND", None), ("DEFECT_DAMAGE", "모서리 찢김"), ("WRONG_DELIVERY", None), ("OTHER", "기타 사유")):
        response = do_return(browser, token, order.id, version, [(line, 1)], reason=reason, note=note)
        assert response.status_code == 200, response.content
        assert (response.json()["returns"][-1]["reason"], response.json()["returns"][-1]["note"]) == (reason, note)
        version += 1
    assert_books_balance()


# ---------- 재고 상한 ----------


def test_return_above_the_stock_limit_is_400_on_the_line_quantity_and_changes_nothing(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 10), (MUG, 5))
    first, second = line_ids(order)
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=TWL).update(on_hand=STOCK_LIMIT - 2)
    before = snapshot()
    response = do_return(browser, token, order.id, 3, [(second, 1), (first, 3)])
    assert invalid_fields(response) == ["/lines/1/quantity"]
    assert snapshot() == before
    exact = do_return(browser, token, order.id, 3, [(first, 2)])
    assert exact.status_code == 200
    assert StockBalance.objects.get(org_id=ORG_A_ID, product__sku=TWL).on_hand == STOCK_LIMIT


# ---------- 읽기 ----------


def test_detail_reads_returns_in_order_and_the_query_count_does_not_grow_with_them(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 20), (MUG, 20))
    make_return(order, {TWL: 1})
    url = f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/"

    def count_queries():
        with CaptureQueriesContext(connection) as queries:
            assert browser.get(url).status_code == 200
        return len(queries)

    one_return = count_queries()
    for n in range(4):
        make_return(order, {TWL: 1, MUG: n + 1})
    assert count_queries() == one_return
    body = browser.get(url).json()
    assert [r["return_no"] for r in body["returns"]] == sorted(r["return_no"] for r in body["returns"]) and len(body["returns"]) == 5
    assert [line["returned_quantity"] for line in body["lines"]] == [5, 10]
    assert_books_balance()


def test_the_movement_list_shows_the_return_number_and_other_types_keep_their_source_shape(warehouse):
    browser, token = warehouse
    order = shipped((TWL, 5))
    record = make_return(order, {TWL: 2})
    body = browser.get(f"/api/v1/organizations/{ORG_A_ID}/stock-movements/?order_id={order.id}").json()
    by_type = {row["type"]: row for row in body["results"]}
    assert set(by_type) == {"RESERVE", "SHIP", "RETURN"}
    returned = by_type["RETURN"]
    assert (returned["on_hand_delta"], returned["reserved_delta"]) == (2, 0)
    assert returned["source"] == {
        "type": "SALES_ORDER",
        "order_id": str(order.id),
        "order_line_id": returned["source"]["order_line_id"],
        "order_no": order.order_no,
        "return_id": str(record.id),
        "return_no": record.return_no,
    }
    assert "return_no" not in by_type["SHIP"]["source"]


# ---------- DB가 마지막 방어선 ----------


def movement_kwargs(order, line, **override):
    user = Membership.objects.filter(org_id=order.org_id, is_active=True).first().user
    values = dict(
        org_id=order.org_id,
        product_id=line.product_id,
        type=MovementType.RETURN,
        on_hand_delta=1,
        reserved_delta=0,
        actor_user=user,
        order_line=line,
    )
    values.update(override)
    return values


def test_new_checks_refuse_bad_ledger_rows_in_the_database(seeded):
    order = shipped((TWL, 5))
    (line,) = OrderLine.objects.filter(order=order)
    record = make_return(order, {TWL: 1})
    user = record.created_by_user
    bad = [
        movement_kwargs(order, line, reserved_delta=1, return_record=record),  # 예약 증감이 있는 RETURN
        movement_kwargs(order, line, reserved_delta=-1, return_record=record),
        movement_kwargs(order, line, on_hand_delta=0, return_record=record),  # 증가가 없는 RETURN
        movement_kwargs(order, line, on_hand_delta=-1, return_record=record),
        movement_kwargs(order, line),  # 반품 건이 없는 RETURN
        movement_kwargs(order, line, order_line=None, return_record=record),  # 출처 품목이 없는 RETURN
        movement_kwargs(order, line, type=MovementType.RESERVE, on_hand_delta=0, reserved_delta=1, return_record=record),  # RETURN이 아닌데 반품 건
        movement_kwargs(order, line, type=MovementType.SHIP, on_hand_delta=-1, reserved_delta=-1, shipment=None),  # 출고 건이 없는 SHIP
    ]
    for values in bad:
        with pytest.raises(IntegrityError), transaction.atomic():
            StockMovement.objects.create(**values)
    # 같은 품목에 같은 반품 건의 RETURN이 둘이면 유일 인덱스가 막고, 다른 반품 건이면 된다.
    with pytest.raises(IntegrityError), transaction.atomic():
        StockMovement.objects.create(**movement_kwargs(order, line, return_record=record))
    other = OrderReturn.objects.create(
        org_id=order.org_id, return_no="RT-TEST-000001", order=order, reason="OTHER", note="x", created_by_user=user, created_at=record.created_at
    )
    StockMovement.objects.create(**movement_kwargs(order, line, return_record=other))


def test_returned_quantity_cannot_exceed_shipped_quantity_or_go_negative_in_the_database(seeded):
    order = shipped((TWL, 5))
    (line,) = OrderLine.objects.filter(order=order)
    for value in (6, -1):
        with pytest.raises(IntegrityError), transaction.atomic():
            OrderLine.objects.filter(id=line.id).update(returned_quantity=value)
    OrderLine.objects.filter(id=line.id).update(returned_quantity=5)
    partial = make_order(ORG_A_ID, [(MUG, 4)], status="PARTIALLY_SHIPPED", shipped={MUG: 2}, version=3)
    (part_line,) = OrderLine.objects.filter(order=partial)
    with pytest.raises(IntegrityError), transaction.atomic():
        OrderLine.objects.filter(id=part_line.id).update(returned_quantity=3)


def test_return_record_checks_in_the_database(seeded):
    order = shipped((TWL, 5))
    user = Membership.objects.filter(org_id=order.org_id, is_active=True).first().user
    at = order.updated_at
    for values in (
        dict(reason="NOPE", note=None),  # 모르는 사유
        dict(reason="OTHER", note=None),  # 기타는 메모가 있다
        dict(reason="CHANGE_OF_MIND", note=""),  # 빈 메모는 NULL로 저장한다
    ):
        with pytest.raises(IntegrityError), transaction.atomic():
            OrderReturn.objects.create(org_id=order.org_id, return_no="RT-TEST-1", order=order, created_by_user=user, created_at=at, **values)
    record = OrderReturn.objects.create(
        org_id=order.org_id, return_no="RT-TEST-1", order=order, reason="OTHER", note="ok", created_by_user=user, created_at=at
    )
    with pytest.raises(IntegrityError), transaction.atomic():
        OrderReturn.objects.create(
            org_id=order.org_id, return_no="RT-TEST-1", order=order, reason="OTHER", note="ok", created_by_user=user, created_at=at
        )
    (line,) = OrderLine.objects.filter(order=order)
    with pytest.raises(IntegrityError), transaction.atomic():
        OrderReturnLine.objects.create(org_id=order.org_id, order_return=record, order_line=line, quantity=0)
    OrderReturnLine.objects.create(org_id=order.org_id, order_return=record, order_line=line, quantity=1)
    with pytest.raises(IntegrityError), transaction.atomic():
        OrderReturnLine.objects.create(org_id=order.org_id, order_return=record, order_line=line, quantity=1)


def test_another_organizations_order_cannot_be_the_target_of_a_return_in_the_database(seeded):
    order = shipped((TWL, 5))
    receive_direct(TWL, 5, org_id=ORG_B_ID)
    user = Membership.objects.filter(org_id=ORG_B_ID, is_active=True).first().user
    with pytest.raises(IntegrityError), transaction.atomic():
        OrderReturn.objects.create(org_id=ORG_B_ID, return_no="RT-X", order=order, reason="OTHER", note="x", created_by_user=user, created_at=order.updated_at)


# ---------- 문서와 오류 표 ----------


def test_the_new_problem_is_in_the_problem_table():
    status, title, detail, recovery = PROBLEMS["RETURN_EXCEEDS_RETURNABLE"]
    assert status == 409 and all((title, detail, recovery))
