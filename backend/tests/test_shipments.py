"""2.0 I-3 출고 건 기반 검증: 전량 출고(단건, 일괄)가 출고 건, 출고 품목, shipped_quantity, SHIP 원장의 shipment를 한 트랜잭션에 만든다.

번호는 조직별, UTC 연도별 SH-{YYYY}-{6자리}이고 번호를 만드는 모든 출고 경로가 조직 행을 먼저 잠근다(E2-6). 일괄 출고는 건수만큼의 번호를
MAX 한 번으로 연속해서 받는다(E2-18). 각 테스트는 끝에 assert_books_balance(원장 불변식)를 확인한다.
"""

import datetime
import re
import uuid

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from inventory import services as inventory_services
from inventory.models import MovementType, StockMovement
from order_helpers import assert_books_balance, make_order
from organizations.models import Membership, User
from sales import services as sales_services
from sales.models import OrderLine, SalesOrder, Shipment, ShipmentLine

from test_auth import ORG_A_ID, ORG_B_ID, assert_problem, browser, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import receive_direct, snapshot, stock_of
from test_order_ship import confirmed, shipper, ship, signed_in  # noqa: F401
from test_order_ship_batch import THREE, ship_batch, stocked
from test_order_write import MUG, PLW, TWL
from test_receipts import ISO_Z, new_key

pytestmark = pytest.mark.django_db


def utc(*args):
    return datetime.datetime(*args, tzinfo=datetime.timezone.utc)


def year_of(moment):
    return moment.astimezone(datetime.timezone.utc).year


def membership(username="warehouse-a", org_id=ORG_A_ID):
    return Membership.objects.get(org_id=org_id, user__username=username)


ORG_A = uuid.UUID(ORG_A_ID)  # 서비스는 UUID 조직 id를 받는다(뷰의 organization_id와 같다)


def sql_of(captured):
    return [query["sql"] for query in captured.captured_queries]


def positions(sql, *needles):
    """각 needle(모두 포함해야 하는 조각들의 튜플)이 처음 나온 쿼리의 위치."""
    found = []
    for needle in needles:
        found.append(next(i for i, text in enumerate(sql) if all(piece in text for piece in needle)))
    return found


ORG_LOCK = ('FROM "organizations_organization"', "FOR NO KEY UPDATE")
ORDER_LOCK = ('FROM "sales_salesorder"', "FOR UPDATE")
BALANCE_LOCK = ('FROM "inventory_stockbalance"', "FOR UPDATE")


# ---------- 단건 전량 출고 ----------


def test_single_ship_creates_one_shipment_with_a_row_per_order_line(shipper, evidence):
    browser, token = shipper
    order = confirmed((TWL, 2), (MUG, 3), (PLW, 1))

    response = ship(browser, token, order.id, 2)

    assert response.status_code == 200
    shipment = Shipment.objects.get()
    current = SalesOrder.objects.get(id=order.id)
    assert shipment.shipment_no == f"SH-{year_of(current.shipped_at):04d}-000001"
    assert (str(shipment.org_id), shipment.order_id) == (ORG_A_ID, order.id)
    assert shipment.shipped_at == current.shipped_at == current.updated_at
    assert shipment.shipped_by_user_id == current.shipped_by_user_id == User.objects.get(username="warehouse-a").id
    lines = list(OrderLine.objects.filter(order=order).order_by("position"))
    assert {row.order_line_id: row.quantity for row in ShipmentLine.objects.filter(shipment=shipment)} == {
        line.id: line.quantity for line in lines
    }
    assert [line.shipped_quantity for line in lines] == [line.quantity for line in lines] == [2, 3, 1]
    ships = list(StockMovement.objects.filter(type=MovementType.SHIP))
    assert len(ships) == 3
    assert {m.shipment_id for m in ships} == {shipment.id}
    assert {m.occurred_at for m in ships} == {shipment.shipped_at}
    assert_books_balance(ORG_A_ID)
    evidence(
        "I3",
        "전량 출고가 출고 건 한 개와 품목마다 출고 품목 한 행, shipped_quantity, SHIP 원장의 shipment를 한 번에 만든다",
        "출고 건 1, 출고 품목 3, shipped_quantity 2/3/1, SHIP 3행 모두 같은 출고 건, 번호 SH-연도-000001",
        f"출고 건 {Shipment.objects.count()}, 출고 품목 {ShipmentLine.objects.count()}, shipped_quantity "
        + "/".join(str(line.shipped_quantity) for line in lines)
        + f", SHIP {len(ships)}행 모두 같은 출고 건, 번호 {re.sub(r'-\d{4}-', '-연도-', shipment.shipment_no)}",
    )


def test_ship_response_and_order_detail_list_the_shipment_with_number_time_shipper_and_lines(shipper):
    browser, token = shipper
    order = confirmed((TWL, 2), (MUG, 3))
    before = browser.get(f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/").json()
    assert before["shipments"] == []

    response = ship(browser, token, order.id, 2)

    body = response.json()
    shipment = Shipment.objects.get()
    shipper_user = User.objects.get(username="warehouse-a")
    expected_name = shipper_user.get_full_name() or shipper_user.username
    assert body["shipments"] == [
        {
            "id": str(shipment.id),
            "shipment_no": shipment.shipment_no,
            "shipped_at": body["shipped_at"],
            "shipped_by": {"user_id": str(shipment.shipped_by_user_id), "display_name": expected_name},
            "lines": [
                {"line_id": line["id"], "product": line["product"], "quantity": line["quantity"]} for line in body["lines"]
            ],
        }
    ]
    assert ISO_Z.match(body["shipments"][0]["shipped_at"])
    assert browser.get(f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/").json() == body


def test_orders_that_were_never_shipped_have_an_empty_shipment_list(browser, seeded):
    from test_auth import login

    login(browser, "admin-a")
    draft = make_order(ORG_A_ID, [(TWL, 1)])
    cancelled = make_order(ORG_A_ID, [(MUG, 1)], status="CANCELLED")
    receive_direct(PLW, 5)
    confirmed_order = make_order(ORG_A_ID, [(PLW, 1)], status="CONFIRMED", version=2)
    for order in (draft, cancelled, confirmed_order):
        body = browser.get(f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/").json()
        assert body["shipments"] == []


def test_shipment_numbers_continue_per_organization_and_orders_of_other_organizations_start_at_one(shipper):
    browser, token = shipper
    first = confirmed((TWL, 1))
    second = confirmed((MUG, 1))
    assert ship(browser, token, first.id, 2).status_code == 200
    assert ship(browser, token, second.id, 2).status_code == 200
    third = make_order(ORG_B_ID, [("TWL-4080-GY", 1)], status="CONFIRMED", version=2, ledger=False)
    other = Shipment.objects.filter(org_id=ORG_A_ID).order_by("shipped_at", "id")
    year = year_of(other[0].shipped_at)
    assert [s.shipment_no for s in other] == [f"SH-{year}-000001", f"SH-{year}-000002"]
    assert Shipment.objects.filter(org_id=ORG_B_ID).count() == 0 and third.org_id == ORG_B_ID
    assert_books_balance(ORG_A_ID)


def test_numbers_restart_every_utc_year(seeded, monkeypatch):
    actor = membership()
    orders = [make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED", version=2) for _ in range(3)]
    receive_direct(TWL, 10)
    moments = [utc(2026, 12, 31, 23, 59, 59), utc(2027, 1, 1, 0, 0, 1), utc(2027, 1, 1, 0, 0, 2)]
    for order, moment in zip(orders, moments):
        monkeypatch.setattr(timezone, "now", lambda moment=moment: moment)
        sales_services.ship_order(ORG_A, actor, order.id, 2)
    assert sorted(Shipment.objects.values_list("shipment_no", flat=True)) == [
        "SH-2026-000001",
        "SH-2027-000001",
        "SH-2027-000002",
    ]


def test_replaying_the_same_key_returns_the_same_body_and_keeps_one_shipment(shipper):
    browser, token = shipper
    order = confirmed((TWL, 2))
    key = new_key()
    first = ship(browser, token, order.id, 2, key)
    again = ship(browser, token, order.id, 2, key)
    assert (first.status_code, again.status_code) == (200, 200)
    assert first.json() == again.json()
    assert Shipment.objects.count() == 1 and ShipmentLine.objects.count() == 1
    assert_books_balance(ORG_A_ID)


def test_a_conflict_creates_no_shipment_and_uses_no_number(shipper):
    browser, token = shipper
    stale = confirmed((TWL, 1))
    before = snapshot()
    response = ship(browser, token, stale.id, 5)
    assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    assert Shipment.objects.count() == 0
    # 저장되는 409라 키 행만 하나 늘고 나머지는 그대로다.
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 1
    good = ship(browser, token, stale.id, 2)
    assert good.status_code == 200
    assert Shipment.objects.get().shipment_no.endswith("-000001")


@pytest.mark.parametrize("failing_call", ["apply_shipped", "record_ship_movement"])
def test_failure_in_the_middle_leaves_no_shipment_and_the_number_is_reused(shipper, monkeypatch, failing_call):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 2), (PLW, 3), extra=4)
    before = snapshot()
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
    assert (Shipment.objects.count(), ShipmentLine.objects.count()) == (0, 0)
    assert OrderLine.objects.filter(order=order, shipped_quantity__gt=0).count() == 0
    assert StockMovement.objects.filter(shipment__isnull=False).count() == 0
    assert snapshot() == before
    monkeypatch.undo()
    assert ship(browser, token, order.id, 2, key).status_code == 200
    assert Shipment.objects.get().shipment_no.endswith("-000001")
    assert_books_balance(ORG_A_ID)


def test_a_failure_while_writing_the_shipment_rolls_back_the_ledger_too(shipper, monkeypatch):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 2))
    before = snapshot()

    def explode(*args, **kwargs):
        raise RuntimeError("출고 건 쓰기 중 오류")

    monkeypatch.setattr(ShipmentLine.objects, "bulk_create", explode)
    browser.raise_request_exception = False
    assert_problem(ship(browser, token, order.id, 2), 500, "INTERNAL_ERROR")
    assert snapshot() == before
    assert Shipment.objects.count() == 0


# ---------- 일괄 전량 출고 ----------


def test_batch_of_twenty_creates_twenty_shipments_with_consecutive_numbers(shipper, evidence):
    browser, token = shipper
    orders = stocked([[(TWL, 1)] for _ in range(20)])
    items = [(order.id, 2) for order in reversed(orders)]  # 요청 순서와 무관하게 주문 id 오름차순으로 번호가 붙는다

    with CaptureQueriesContext(connection) as captured:
        response = ship_batch(browser, token, items)

    assert response.status_code == 200, response.content
    shipments = list(Shipment.objects.order_by("order_id"))
    assert [s.order_id for s in shipments] == [order.id for order in orders]
    year = year_of(shipments[0].shipped_at)
    assert [s.shipment_no for s in shipments] == [f"SH-{year}-{n:06d}" for n in range(1, 21)]
    assert {s.shipped_at for s in shipments} == {SalesOrder.objects.get(id=orders[0].id).shipped_at}
    assert {s.shipped_by_user_id for s in shipments} == {User.objects.get(username="warehouse-a").id}
    assert ShipmentLine.objects.count() == 20
    assert set(OrderLine.objects.values_list("shipped_quantity", flat=True)) == {1}
    assert {m.shipment_id for m in StockMovement.objects.filter(type=MovementType.SHIP)} == {s.id for s in shipments}
    # E2-6: 번호 20개를 따로 조회하지 않는다. 출고 건 번호의 MAX 조회는 한 번이다.
    number_queries = [text for text in sql_of(captured) if "shipment_no" in text and "MAX(" in text.upper()]
    assert len(number_queries) == 1
    assert_books_balance(ORG_A_ID)
    evidence(
        "I3b",
        "일괄 출고 20건이 출고 건 20개를 연속 번호로 만들고 번호 조회는 한 번이다",
        "출고 건 20, 번호 000001~000020 연속, 번호 MAX 조회 1회",
        f"출고 건 {len(shipments)}, 번호 {shipments[0].shipment_no[-6:]}~{shipments[-1].shipment_no[-6:]} 연속, "
        f"번호 MAX 조회 {len(number_queries)}회",
    )


def test_batch_shipments_hold_each_orders_own_lines_and_quantities(shipper):
    browser, token = shipper
    orders = stocked(THREE)

    response = ship_batch(browser, token, [(order.id, 2) for order in orders])

    assert response.status_code == 200
    for order, lines in zip(orders, THREE):
        shipment = Shipment.objects.get(order=order)
        rows = ShipmentLine.objects.filter(shipment=shipment).select_related("order_line__product")
        assert sorted((row.order_line.product.sku, row.quantity) for row in rows) == sorted(lines)
    assert [s.shipment_no[-6:] for s in Shipment.objects.order_by("order_id")] == ["000001", "000002", "000003"]
    assert_books_balance(ORG_A_ID)


def test_a_batch_conflict_creates_no_shipments(shipper):
    browser, token = shipper
    orders = stocked(THREE)
    before = snapshot()
    response = ship_batch(browser, token, [(orders[0].id, 2), (orders[1].id, 9), (orders[2].id, 2)])
    assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 1
    assert (Shipment.objects.count(), ShipmentLine.objects.count()) == (0, 0)


def test_failure_in_the_middle_of_a_batch_leaves_no_shipment(shipper, monkeypatch):
    browser, token = shipper
    orders = stocked(THREE)
    before = snapshot()
    real = inventory_services.apply_shipped
    calls = []

    def explode_after_the_first_call(*args, **kwargs):
        result = real(*args, **kwargs)
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("일괄 출고 중간에 주입한 오류")
        return result

    monkeypatch.setattr(inventory_services, "apply_shipped", explode_after_the_first_call)
    browser.raise_request_exception = False
    assert_problem(ship_batch(browser, token, [(order.id, 2) for order in orders]), 500, "INTERNAL_ERROR")
    assert snapshot() == before
    assert (Shipment.objects.count(), ShipmentLine.objects.count()) == (0, 0)


# ---------- 잠금 순서(E2-6): 키 행 -> 조직 행 -> 주문 행 -> 잔고 행 ----------


def test_single_ship_locks_the_organization_row_then_the_order_then_balances(shipper):
    browser, token = shipper
    order = confirmed((TWL, 1), (MUG, 1))

    with CaptureQueriesContext(connection) as captured:
        assert ship(browser, token, order.id).status_code == 200

    sql = sql_of(captured)
    key_row = next(i for i, text in enumerate(sql) if 'INSERT INTO "idempotency_idempotencyrecord"' in text)
    org, order_lock, balance = positions(sql, ORG_LOCK, ORDER_LOCK, BALANCE_LOCK)
    assert key_row < org < order_lock < balance
    assert sum(1 for text in sql if all(piece in text for piece in ORG_LOCK)) == 1


def test_batch_ship_locks_the_organization_row_then_the_orders_then_balances(shipper):
    browser, token = shipper
    orders = stocked(THREE)

    with CaptureQueriesContext(connection) as captured:
        assert ship_batch(browser, token, [(order.id, 2) for order in orders]).status_code == 200

    sql = sql_of(captured)
    key_row = next(i for i, text in enumerate(sql) if 'INSERT INTO "idempotency_idempotencyrecord"' in text)
    org, order_lock, balance = positions(sql, ORG_LOCK, ORDER_LOCK, BALANCE_LOCK)
    assert key_row < org < order_lock < balance
    assert sum(1 for text in sql if all(piece in text for piece in ORG_LOCK)) == 1


def test_cancelling_a_confirmation_does_not_take_the_organization_row(browser, seeded):
    # 확정 취소는 번호를 만들지 않으므로 주문 -> 잔고를 그대로 둔다(E2-6).
    from test_order_cancel import cancel

    browser, token = signed_in("admin-a")
    order = confirmed((TWL, 1))

    with CaptureQueriesContext(connection) as captured:
        response = cancel(browser, token, order.id, 2)

    assert response.status_code == 200
    assert not any(all(piece in text for piece in ORG_LOCK) for text in sql_of(captured))


# ---------- 동시성 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["first-listed-first", "second-listed-first"])
def test_two_ships_of_the_same_order_create_exactly_one_shipment(browser, seeded, reverse_start):
    from test_order_ship import shipping_users
    from test_receipts import run_in_threads

    order = confirmed((TWL, 2), (MUG, 3))
    users = shipping_users()
    jobs = [lambda c=c, t=t: ship(c, t, order.id, 2) for c, t in users]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])

    assert sorted(r.status_code for r in results) == [200, 409]
    assert Shipment.objects.count() == 1 and ShipmentLine.objects.count() == 2
    assert Shipment.objects.get().shipment_no.endswith("-000001")
    assert_books_balance(ORG_A_ID)


@pytest.mark.django_db(transaction=True)
def test_concurrent_ships_of_different_orders_get_distinct_consecutive_numbers(browser, seeded):
    from test_order_ship import shipping_users
    from test_receipts import run_in_threads

    first = confirmed((TWL, 1))
    second = confirmed((MUG, 1))
    users = shipping_users()
    jobs = [lambda c=users[0][0], t=users[0][1]: ship(c, t, first.id, 2), lambda c=users[1][0], t=users[1][1]: ship(c, t, second.id, 2)]

    results = run_in_threads(jobs)

    assert [r.status_code for r in results] == [200, 200]
    numbers = sorted(Shipment.objects.values_list("shipment_no", flat=True))
    year = year_of(Shipment.objects.first().shipped_at)
    assert numbers == [f"SH-{year}-000001", f"SH-{year}-000002"]
    assert_books_balance(ORG_A_ID)


# ---------- 원장 불변식 도우미(E2-26) ----------


def shipped_world(seeded_unused=None):
    receive_direct(TWL, 10)
    receive_direct(MUG, 10)
    order = make_order(ORG_A_ID, [(TWL, 2), (MUG, 3)], status="SHIPPED", version=3)
    confirmed_order = make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED", version=2)
    return order, confirmed_order


def test_the_invariant_helper_accepts_consistent_books(seeded):
    shipped_world()
    receive_direct(PLW, 5)
    make_order(ORG_A_ID, [(PLW, 1)])
    make_order(ORG_A_ID, [(PLW, 1)], status="CANCELLED")
    assert_books_balance(ORG_A_ID)
    assert_books_balance()


@pytest.mark.parametrize(
    "break_it",
    [
        pytest.param(lambda order, line: StockMovement.objects.filter(type="SHIP", order_line=line).update(shipment=None), id="ship-row-without-shipment"),
        pytest.param(lambda order, line: OrderLine.objects.filter(id=line.id).update(shipped_quantity=0), id="shipped-quantity-lost"),
        pytest.param(lambda order, line: ShipmentLine.objects.filter(order_line=line).update(quantity=1), id="shipment-line-differs-from-ledger"),
        pytest.param(lambda order, line: ShipmentLine.objects.filter(order_line=line).delete(), id="shipment-line-missing"),
        pytest.param(lambda order, line: StockMovement.objects.filter(type="RESERVE", order_line=line).update(reserved_delta=9), id="reserve-differs"),
        pytest.param(lambda order, line: StockMovement.objects.filter(type="SHIP", order_line=line).delete(), id="ship-row-missing"),
    ],
)
def test_the_invariant_helper_rejects_each_kind_of_corruption(seeded, break_it):
    order, _ = shipped_world()
    line = OrderLine.objects.filter(order=order).order_by("position").first()
    break_it(order, line)
    with pytest.raises(AssertionError):
        assert_books_balance(ORG_A_ID)


def test_the_invariant_helper_rejects_a_balance_that_differs_from_the_ledger(seeded):
    shipped_world()
    from inventory.models import StockBalance

    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=TWL).update(on_hand=999)
    with pytest.raises(AssertionError):
        assert_books_balance(ORG_A_ID)


def test_the_invariant_helper_rejects_a_confirmed_order_whose_reservation_was_not_kept(seeded):
    _, confirmed_order = shipped_world()
    OrderLine.objects.filter(order=confirmed_order).update(shipped_quantity=1)
    with pytest.raises(AssertionError):
        assert_books_balance(ORG_A_ID)
