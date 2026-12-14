"""T6 Task 2 일괄 출고 동시성과 교착 검증: 실제 별도 DB 연결 스레드로 단건 확정, 단건 출고, 다른 일괄 출고와 겹친다.

교착(40P01)은 타이밍에 의존해 한 번의 경쟁으로는 잘못된 구현이 통과할 수 있다. 그래서 잔고를 쓰는 함수(apply_shipped,
apply_reserved)를 호출마다 20ms 쉬게 감싸 잠금을 쥔 시간을 늘리고(R40), 새 주문으로 10라운드를 반복한다. 올바른 구현은 모든
잠금을 먼저 쥐므로 영향이 없고, 주문마다 잔고를 잠그는 구현은 두 번째 주문의 잔고를 잠그기 전에 쉬어 교착이 난다.
주문 id 오름차순과 상품 잠금 순서(product_id)는 UUID(int=N)와 pid 정렬로 결정적으로 만든다.
"""

import time
import uuid

import pytest

from idempotency.models import IdempotencyRecord
from inventory import services as inventory_services
from inventory.models import MovementType, StockMovement
from order_helpers import assert_books_balance, make_order
from organizations.models import User
from sales.models import SalesOrder, Shipment, ShipmentLine

from test_auth import ORG_A_ID, browser, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import confirm, receive_direct, stock_of
from test_order_ship import assert_ship_books, ship, shipping_users
from test_order_ship_batch import THREE, keys_stored, ship_batch, ship_rows, stocked
from test_order_write import MUG, PLW, TWL, pid
from test_receipts import new_key, run_in_threads, sign_in, thread_client

ROUNDS = 10
CONFLICT_ITEM_KEYS = {"id", "expected_status", "current_status", "provided_version", "current_version"}


# ---------- 보조 함수 ----------


def lock_order_skus():
    """(잔고 잠금이 먼저인 상품, 나중인 상품). 잔고는 product_id 오름차순으로 잠기고 id는 UUID 문자열 순서다."""
    low_sku, high_sku = sorted([TWL, MUG], key=pid)
    return low_sku, high_sku


def slow_balance_writes(monkeypatch, seconds=0.02):
    """apply_shipped, apply_reserved, apply_returned를 호출마다 쉬는 래퍼로 바꾼다(R40). 테스트 안에서만 쓰고 운영 코드에 훅은 없다."""
    real_shipped = inventory_services.apply_shipped
    real_reserved = inventory_services.apply_reserved

    def slow_shipped(*args, **kwargs):
        time.sleep(seconds)
        return real_shipped(*args, **kwargs)

    def slow_reserved(*args, **kwargs):
        time.sleep(seconds)
        return real_reserved(*args, **kwargs)

    real_returned = inventory_services.apply_returned

    def slow_returned(*args, **kwargs):
        time.sleep(seconds)
        return real_returned(*args, **kwargs)

    monkeypatch.setattr(inventory_services, "apply_shipped", slow_shipped)
    monkeypatch.setattr(inventory_services, "apply_reserved", slow_reserved)
    monkeypatch.setattr(inventory_services, "apply_returned", slow_returned)


def detail(responses):
    return [r.status_code for r in responses], [r.content for r in responses]


def confirmed_order(number, lines):
    return make_order(ORG_A_ID, lines, status="CONFIRMED", version=2, order_id=uuid.UUID(int=number))


def order_states(*orders):
    rows = SalesOrder.objects.filter(id__in=[o.id for o in orders]).order_by("id")
    return [(o.id, o.status, o.version) for o in rows]


def shipped_v3(*orders):
    return [(o.id, "SHIPPED", 3) for o in sorted(orders, key=lambda order: order.id)]


# ---------- 교착 없음 ----------


@pytest.mark.django_db(transaction=True)
def test_batch_ship_and_single_confirm_sharing_products_never_deadlock(browser, seeded, monkeypatch, evidence):
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 100)
    receive_direct(high_sku, 100)
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]
    slow_balance_writes(monkeypatch)
    codes = []

    for number in range(1, ROUNDS + 1):
        base = number * 10
        first = confirmed_order(base + 1, [(high_sku, 1)])
        second = confirmed_order(base + 2, [(low_sku, 1)])
        # 입력 순서(high, low)를 일부러 잠금 순서(low, high)와 다르게 한다.
        draft = make_order(ORG_A_ID, [(high_sku, 1), (low_sku, 1)], order_id=uuid.UUID(int=base + 3))

        responses = run_in_threads(
            [
                lambda: ship_batch(clients[0], token, [(first.id, 2), (second.id, 2)]),
                lambda: confirm(clients[1], token, draft.id, 1),
            ]
        )

        codes.extend(r.status_code for r in responses)
        assert [r.status_code for r in responses] == [200, 200], (number, detail(responses))
        assert order_states(first, second, draft) == [
            *shipped_v3(first, second),
            (draft.id, "CONFIRMED", 2),
        ], number

    assert ship_rows() == 2 * ROUNDS
    # 출고한 주문은 실재고에서 빠졌고 확정한 주문의 예약만 라운드마다 하나씩 남는다.
    assert (stock_of(low_sku), stock_of(high_sku)) == ((100 - ROUNDS, ROUNDS), (100 - ROUNDS, ROUNDS))
    assert_ship_books()
    deadlocks = sum(1 for code in codes if code in (500, 503))
    evidence(
        "A10",
        "일괄 출고가 겹치는 상품의 단건 확정과 동시에 와도 교착 없이 모두 200이다",
        "200 200 x10, 교착 0, SHIP 20행",
        f"200 200 x{len(codes) // 2 - deadlocks}, 교착 {deadlocks}, SHIP {ship_rows()}행",
    )


@pytest.mark.django_db(transaction=True)
def test_batch_ship_and_single_ship_sharing_products_never_deadlock(browser, seeded, monkeypatch):
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 100)
    receive_direct(high_sku, 100)
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]
    slow_balance_writes(monkeypatch)

    for number in range(1, ROUNDS + 1):
        base = number * 10
        first = confirmed_order(base + 1, [(high_sku, 1)])
        second = confirmed_order(base + 2, [(low_sku, 1)])
        single = confirmed_order(base + 3, [(low_sku, 1), (high_sku, 1)])

        responses = run_in_threads(
            [
                lambda: ship_batch(clients[0], token, [(first.id, 2), (second.id, 2)]),
                lambda: ship(clients[1], token, single.id, 2),
            ]
        )

        assert [r.status_code for r in responses] == [200, 200], (number, detail(responses))
        assert order_states(first, second, single) == shipped_v3(first, second, single), number

    assert ship_rows() == 4 * ROUNDS
    assert (stock_of(low_sku), stock_of(high_sku)) == ((100 - 2 * ROUNDS, 0), (100 - 2 * ROUNDS, 0))
    assert_ship_books()


@pytest.mark.django_db(transaction=True)
def test_two_batches_with_opposite_product_sets_never_deadlock(browser, seeded, monkeypatch):
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 100)
    receive_direct(high_sku, 100)
    users = shipping_users()  # warehouse-a, admin-a: 서로 다른 사용자와 키
    slow_balance_writes(monkeypatch)

    for number in range(1, ROUNDS + 1):
        base = number * 10
        o1 = confirmed_order(base + 1, [(high_sku, 1)])
        o2 = confirmed_order(base + 2, [(low_sku, 1)])
        o3 = confirmed_order(base + 3, [(low_sku, 1)])
        o4 = confirmed_order(base + 4, [(high_sku, 1)])
        (client_x, token_x), (client_y, token_y) = users

        responses = run_in_threads(
            [
                lambda: ship_batch(client_x, token_x, [(o1.id, 2), (o2.id, 2)]),
                lambda: ship_batch(client_y, token_y, [(o3.id, 2), (o4.id, 2)]),
            ]
        )

        assert [r.status_code for r in responses] == [200, 200], (number, detail(responses))
        assert order_states(o1, o2, o3, o4) == shipped_v3(o1, o2, o3, o4), number

    assert ship_rows() == 4 * ROUNDS
    assert (stock_of(low_sku), stock_of(high_sku)) == ((100 - 2 * ROUNDS, 0), (100 - 2 * ROUNDS, 0))
    assert keys_stored() == 2 * ROUNDS
    assert_ship_books()


# ---------- 같은 주문을 겹쳐 가진 경쟁(A2b) ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["first-listed-first", "second-listed-first"])
def test_two_batches_sharing_the_same_orders_have_exactly_one_winner(browser, seeded, monkeypatch, reverse_start, evidence):
    slow_balance_writes(monkeypatch)
    orders = stocked([[(TWL, 2), (MUG, 3)], [(MUG, 1), (TWL, 4)]])
    users = shipping_users()
    ascending = [(order.id, 2) for order in orders]
    # 서로 반대 배열 순서. 같은 주문 집합이지만 다른 키라 서로 다른 요청이다.
    jobs = [
        lambda: ship_batch(users[0][0], users[0][1], ascending),
        lambda: ship_batch(users[1][0], users[1][1], list(reversed(ascending))),
    ]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    winner = next(i for i, r in responses.items() if r.status_code == 200)
    problem = responses[1 - winner].json()
    assert problem["code"] == "ORDER_STATE_CONFLICT"
    assert not {"expected_status", "current_status", "provided_version", "current_version"} & set(problem)
    assert problem["conflicts"] == [
        {
            "id": str(order.id),
            "expected_status": "CONFIRMED",
            "current_status": "SHIPPED",
            "provided_version": 2,
            "current_version": 3,
        }
        for order in orders
    ]
    assert all(set(item) == CONFLICT_ITEM_KEYS for item in problem["conflicts"])
    assert responses[winner].json() == {"orders": [{"id": str(order.id), "version": 3} for order in orders]}
    assert order_states(*orders) == shipped_v3(*orders)
    winner_user = User.objects.get(username=("warehouse-a", "admin-a")[winner])
    assert {o.shipped_by_user_id for o in SalesOrder.objects.all()} == {winner_user.id}
    assert ship_rows() == 4  # 품목 수(2 + 2)만큼 한 번만
    assert (stock_of(TWL), stock_of(MUG)) == ((5, 0), (5, 0))
    assert keys_stored() == 2
    assert_ship_books()
    codes = sorted(r.status_code for r in responses.values())
    evidence(
        "A2b",
        "같은 주문을 담은 일괄 출고 둘을 동시에 보내면 정확히 하나만 200이고 다른 하나는 409 conflicts다",
        "200 하나, 409 ORDER_STATE_CONFLICT 하나(conflicts 2건, current SHIPPED v3), SHIP 행 품목 수만큼 한 번",
        f"{codes[0]} 하나, {codes[1]} {problem['code']} 하나(conflicts {len(problem['conflicts'])}건, "
        f"current {problem['conflicts'][0]['current_status']} v{problem['conflicts'][0]['current_version']}), "
        f"SHIP 행 품목 수{'만큼 한 번' if ship_rows() == 4 else ' 불일치'}",
    )


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["first-listed-first", "second-listed-first"])
def test_batch_and_single_ship_of_one_of_its_orders_keep_all_or_nothing(browser, seeded, monkeypatch, reverse_start):
    slow_balance_writes(monkeypatch)
    orders = stocked(THREE)
    users = shipping_users()
    jobs = [
        lambda: ship_batch(users[0][0], users[0][1], [(order.id, 2) for order in orders]),
        lambda: ship(users[1][0], users[1][1], orders[1].id, 2),
    ]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    batch, single = (results[start.index(i)] for i in (0, 1))

    assert (batch.status_code, single.status_code) in [(200, 409), (409, 200)], detail([batch, single])
    if single.status_code == 200:
        # 단건이 이겼다: 일괄은 전부 거절되고 O2만 conflicts이며 O1, O3는 그대로다.
        assert batch.status_code == 409
        problem = batch.json()
        assert problem["code"] == "ORDER_STATE_CONFLICT"
        assert problem["conflicts"] == [
            {
                "id": str(orders[1].id),
                "expected_status": "CONFIRMED",
                "current_status": "SHIPPED",
                "provided_version": 2,
                "current_version": 3,
            }
        ]
        assert order_states(*orders) == [
            (orders[0].id, "CONFIRMED", 2),
            (orders[1].id, "SHIPPED", 3),
            (orders[2].id, "CONFIRMED", 2),
        ]
        assert ship_rows() == len(THREE[1])
    else:
        # 일괄이 이겼다: 세 주문이 모두 출고되고 단건은 상태 충돌이다.
        assert (batch.status_code, single.status_code) == (200, 409)
        problem = single.json()
        assert problem["code"] == "ORDER_STATE_CONFLICT"
        assert (problem["current_status"], problem["current_version"], problem["provided_version"]) == ("SHIPPED", 3, 2)
        assert order_states(*orders) == shipped_v3(*orders)
        assert ship_rows() == sum(len(lines) for lines in THREE)
    assert keys_stored() == 2
    assert_ship_books()


# ---------- 같은 키 동시 두 일괄(A4) ----------


@pytest.mark.django_db(transaction=True)
def test_concurrent_batches_with_the_same_key_ship_once_and_both_get_the_same_200(browser, seeded, evidence):
    orders = stocked(THREE)
    token = sign_in(browser, "warehouse-a")
    clients = [thread_client(browser) for _ in range(2)]
    key = new_key()
    ascending = [(order.id, 2) for order in orders]
    # 한 스레드는 orders 배열 순서를 반대로 보낸다(R32: 순서만 다른 같은 요청이다).
    bodies = [ascending, list(reversed(ascending))]

    responses = run_in_threads([lambda c=c, b=b: ship_batch(c, token, b, key) for c, b in zip(clients, bodies)])

    assert [r.status_code for r in responses] == [200, 200], detail(responses)
    assert responses[0].json() == responses[1].json()
    assert responses[0].json() == {"orders": [{"id": str(order.id), "version": 3} for order in orders]}
    assert ship_rows() == sum(len(lines) for lines in THREE)
    assert order_states(*orders) == shipped_v3(*orders)
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(5, 0)] * 3
    assert keys_stored() == 1 and IdempotencyRecord.objects.count() == 1
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == ship_rows()
    assert_ship_books()
    evidence(
        "A4",
        "같은 키로 동시에 두 번 일괄 출고해도 SHIP 원장은 한 번이고 둘 다 같은 200 본문이다",
        "200 200, SHIP 행 품목 수만큼 한 번, version 3",
        f"{responses[0].status_code} {responses[1].status_code}, "
        f"SHIP 행 품목 수{'만큼 한 번' if ship_rows() == sum(len(lines) for lines in THREE) else ' 불일치'}, "
        f"version {responses[0].json()['orders'][0]['version']}",
    )


# ---------- 출고 건 번호와 조직 행 잠금(2.0 I-3, E2-6) ----------


@pytest.mark.django_db(transaction=True)
def test_batch_single_ship_and_confirm_overlapping_never_deadlock_and_numbers_stay_consecutive(
    browser, seeded, monkeypatch, evidence
):
    """일괄 출고, 단건 출고, 단건 확정을 같은 상품으로 동시에 10라운드 보낸다. 출고 건 번호를 만드는 두 경로가 조직 행을 먼저
    잠그므로 잔고 쪽 잠금과 순환하지 않아야 하고, 번호는 건너뜀과 중복 없이 이어져야 한다."""
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 100)
    receive_direct(high_sku, 100)
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(3)]
    slow_balance_writes(monkeypatch)
    codes = []

    for number in range(1, ROUNDS + 1):
        base = number * 10
        first = confirmed_order(base + 1, [(high_sku, 1)])
        second = confirmed_order(base + 2, [(low_sku, 1)])
        single = confirmed_order(base + 3, [(low_sku, 1), (high_sku, 1)])
        draft = make_order(ORG_A_ID, [(high_sku, 1), (low_sku, 1)], order_id=uuid.UUID(int=base + 4))

        responses = run_in_threads(
            [
                lambda: ship_batch(clients[0], token, [(first.id, 2), (second.id, 2)]),
                lambda: ship(clients[1], token, single.id, 2),
                lambda: confirm(clients[2], token, draft.id, 1),
            ]
        )

        codes.extend(r.status_code for r in responses)
        assert [r.status_code for r in responses] == [200, 200, 200], (number, detail(responses))
        assert order_states(first, second, single, draft) == [
            *shipped_v3(first, second, single),
            (draft.id, "CONFIRMED", 2),
        ], number

    numbers = sorted(Shipment.objects.values_list("shipment_no", flat=True))
    year = Shipment.objects.first().shipped_at.year
    assert numbers == [f"SH-{year}-{n:06d}" for n in range(1, 3 * ROUNDS + 1)]
    assert ShipmentLine.objects.count() == 4 * ROUNDS
    assert ship_rows() == 4 * ROUNDS
    assert_books_balance(ORG_A_ID)
    deadlocks = sum(1 for code in codes if code in (500, 503))
    evidence(
        "A10b",
        "일괄 출고, 단건 출고, 단건 확정이 같은 상품으로 동시에 와도 교착 없이 모두 200이고 출고 건 번호가 연속이다",
        "200 x30, 교착 0, 출고 건 30개 번호 연속",
        f"200 x{len(codes) - deadlocks}, 교착 {deadlocks}, 출고 건 {Shipment.objects.count()}개 번호 "
        + ("연속" if numbers == [f"SH-{year}-{n:06d}" for n in range(1, 3 * ROUNDS + 1)] else "불연속"),
    )
