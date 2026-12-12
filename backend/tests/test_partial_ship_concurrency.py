"""2.0 I-4 부분 출고 동시성과 교착 검증(2.0 계획 6절 위험·경합, E2-6, E2-26): 실제 별도 DB 연결 스레드가 같은 주문을 겹쳐 쓴다.

네 경쟁: 부분 출고 두 건, 부분 출고 대 확정 취소, 부분 출고 대 일괄 출고, 잔량 취소 대 출고. 각 경쟁은 한 요청만 이기고 진 쪽은 저장되는 409
ORDER_STATE_CONFLICT이며(상태와 버전이 달라졌다) 끝난 뒤 원장 불변식이 맞다. 교착(40P01)은 한 번의 경쟁으로 안 잡히므로 잔고 쓰기를 20ms씩 늦추고
(test_order_ship_batch_concurrency.slow_balance_writes) 새 주문으로 10라운드를 돈다: 번호를 만드는 출고 경로는 키 행, 조직 행, 주문 행, 잔고 행 순으로만 잠근다.
"""

import uuid

import pytest

from inventory.models import MovementType, StockMovement
from order_helpers import assert_books_balance, make_order
from sales.models import SalesOrder, Shipment

from test_auth import ORG_A_ID, browser, fast_password_hashing, seeded  # noqa: F401
from test_order_cancel import cancel
from test_order_confirm import confirm, receive_direct, stock_of
from test_order_ship import ship, shipping_users, signed_in
from test_order_ship_batch import ship_batch
from test_order_ship_batch_concurrency import ROUNDS, confirmed_order, detail, lock_order_skus, slow_balance_writes
from test_order_write import MUG, TWL
from test_partial_ship import close_remaining, line_ids, ship_lines
from test_receipts import run_in_threads, sign_in, thread_client


def state_of(order):
    row = SalesOrder.objects.get(id=order.id)
    return row.status, row.version


def partially_shipped(number, lines, shipped, version=3):
    return make_order(
        ORG_A_ID, lines, status="PARTIALLY_SHIPPED", shipped=shipped, version=version, order_id=uuid.UUID(int=number)
    )


def conflict_problem(response):
    problem = response.json()
    assert response.status_code == 409 and problem["code"] == "ORDER_STATE_CONFLICT", (response.status_code, problem)
    return problem


# ---------- 부분 출고 두 건 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["first-listed-first", "second-listed-first"])
def test_two_partial_ships_with_the_same_version_have_exactly_one_winner(browser, seeded, reverse_start, evidence):
    receive_direct(TWL, 30)
    order = make_order(ORG_A_ID, [(TWL, 10)], status="CONFIRMED", version=2)
    (line,) = line_ids(order)
    users = shipping_users()
    jobs = [lambda c=c, t=t: ship_lines(c, t, order.id, 2, [(line, 6)]) for c, t in users]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    winner = next(i for i, r in responses.items() if r.status_code == 200)
    problem = conflict_problem(responses[1 - winner])
    # 졌다: 이긴 요청이 상태(PARTIALLY_SHIPPED)와 버전(3)을 바꿔 기대 상태 둘 다 맞지 않거나 버전이 다르다.
    assert (problem["current_status"], problem["provided_version"], problem["current_version"]) == ("PARTIALLY_SHIPPED", 2, 3)
    assert problem["expected_statuses"] == ["CONFIRMED", "PARTIALLY_SHIPPED"]
    assert state_of(order) == ("PARTIALLY_SHIPPED", 3)
    assert stock_of(TWL) == (24, 4)
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 1 and Shipment.objects.count() == 1
    assert_books_balance()
    codes = [r.status_code for r in responses.values()]
    evidence(
        "I4c",
        "같은 version으로 보낸 부분 출고 두 건은 한쪽만 통과하고 진 쪽은 저장되는 409 ORDER_STATE_CONFLICT다",
        "200 1건과 409 1건, SHIP 1행, 출고 건 1개, 주문 PARTIALLY_SHIPPED v3, 장부 일치",
        f"200 {codes.count(200)}건과 409 {codes.count(409)}건, SHIP {StockMovement.objects.filter(type=MovementType.SHIP).count()}행, "
        f"출고 건 {Shipment.objects.count()}개, 주문 {state_of(order)[0]} v{state_of(order)[1]}, 장부 일치",
    )


@pytest.mark.django_db(transaction=True)
def test_two_partial_ships_with_the_next_version_never_exceed_the_remaining(browser, seeded, monkeypatch):
    """한 요청이 끝난 뒤(version 3) 보낸 두 번째는 잔량을 다시 읽는다. 둘이 겹쳐 오는 경우는 위의 한쪽 승리다."""
    receive_direct(TWL, 30)
    order = make_order(ORG_A_ID, [(TWL, 10)], status="CONFIRMED", version=2)
    (line,) = line_ids(order)
    (client, token), (other, other_token) = shipping_users()
    assert ship_lines(client, token, order.id, 2, [(line, 6)]).status_code == 200
    # 같은 version(2)으로 늦게 온 요청은 잔량이 맞아도 상태 충돌이다. 새 version으로 잔량을 넘기면 SHIP_QUANTITY_EXCEEDS_REMAINING이다.
    assert ship_lines(other, other_token, order.id, 2, [(line, 4)]).status_code == 409
    over = ship_lines(other, other_token, order.id, 3, [(line, 5)])
    assert over.status_code == 409 and over.json()["code"] == "SHIP_QUANTITY_EXCEEDS_REMAINING"
    assert ship_lines(other, other_token, order.id, 3, [(line, 4)]).json()["status"] == "SHIPPED"
    assert_books_balance()


# ---------- 부분 출고 대 확정 취소 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["ship-first", "cancel-first"])
def test_partial_ship_and_confirm_cancel_have_exactly_one_winner(browser, seeded, reverse_start):
    receive_direct(TWL, 30)
    order = make_order(ORG_A_ID, [(TWL, 10)], status="CONFIRMED", version=2)
    (line,) = line_ids(order)
    (warehouse, warehouse_token) = signed_in("warehouse-a")
    (seller, seller_token) = signed_in("sales-a")
    jobs = [
        lambda: ship_lines(warehouse, warehouse_token, order.id, 2, [(line, 6)]),
        lambda: cancel(seller, seller_token, order.id, 2),
    ]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    problem = conflict_problem(next(r for r in responses.values() if r.status_code == 409))
    if responses[0].status_code == 200:
        # 출고가 이겼다: 취소는 CONFIRMED가 아니라 거절된다(일부 나간 주문은 잔량 취소를 쓴다).
        assert (problem["expected_status"], problem["current_status"]) == ("CONFIRMED", "PARTIALLY_SHIPPED")
        assert state_of(order) == ("PARTIALLY_SHIPPED", 3)
        assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 0
        assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 1
    else:
        assert problem["current_status"] == "CANCELLED"
        assert state_of(order) == ("CANCELLED", 3)
        assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 0
        assert stock_of(TWL)[1] == 0
    assert_books_balance()


# ---------- 부분 출고 대 일괄 출고 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["partial-first", "batch-first"])
def test_partial_ship_and_batch_ship_of_the_same_order_have_exactly_one_winner(browser, seeded, monkeypatch, reverse_start):
    slow_balance_writes(monkeypatch)
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 50)
    receive_direct(high_sku, 50)
    shared = confirmed_order(1, [(high_sku, 4), (low_sku, 4)])
    other = confirmed_order(2, [(low_sku, 2)])
    (shared_line, _) = line_ids(shared)
    (client_a, token_a), (client_b, token_b) = shipping_users()
    jobs = [
        lambda: ship_lines(client_a, token_a, shared.id, 2, [(shared_line, 1)]),
        lambda: ship_batch(client_b, token_b, [(shared.id, 2), (other.id, 2)]),
    ]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    if responses[0].status_code == 200:
        # 부분 출고가 먼저: 일괄 출고는 주문 하나가 PARTIALLY_SHIPPED라 전부 거절하고 다른 주문도 그대로다.
        (conflict,) = responses[1].json()["conflicts"]
        assert (conflict["id"], conflict["current_status"], conflict["current_version"]) == (str(shared.id), "PARTIALLY_SHIPPED", 3)
        assert state_of(shared) == ("PARTIALLY_SHIPPED", 3) and state_of(other) == ("CONFIRMED", 2)
    else:
        problem = conflict_problem(responses[0])
        assert (problem["current_status"], problem["current_version"]) == ("SHIPPED", 3)
        assert state_of(shared) == ("SHIPPED", 3) and state_of(other) == ("SHIPPED", 3)
    assert_books_balance()


@pytest.mark.django_db(transaction=True)
def test_partial_ship_batch_ship_and_confirm_sharing_products_never_deadlock(browser, seeded, monkeypatch):
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 200)
    receive_direct(high_sku, 200)
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(3)]
    slow_balance_writes(monkeypatch)

    for number in range(1, ROUNDS + 1):
        base = number * 10
        batch_a = confirmed_order(base + 1, [(high_sku, 1)])
        batch_b = confirmed_order(base + 2, [(low_sku, 1)])
        # 입력 순서(high, low)를 일부러 잠금 순서(low, high)와 다르게 한다. 부분 출고는 low만, 둘째 라운드마다 high만 낸다.
        single = confirmed_order(base + 3, [(high_sku, 3), (low_sku, 3)])
        single_lines = line_ids(single)
        draft = make_order(ORG_A_ID, [(high_sku, 1), (low_sku, 1)], order_id=uuid.UUID(int=base + 4))
        picked = single_lines[1] if number % 2 else single_lines[0]

        responses = run_in_threads(
            [
                lambda: ship_batch(clients[0], token, [(batch_a.id, 2), (batch_b.id, 2)]),
                lambda: ship_lines(clients[1], token, single.id, 2, [(picked, 2)]),
                lambda: confirm(clients[2], token, draft.id, 1),
            ]
        )

        assert [r.status_code for r in responses] == [200, 200, 200], (number, detail(responses))
        assert state_of(batch_a) == ("SHIPPED", 3) and state_of(batch_b) == ("SHIPPED", 3)
        assert state_of(single) == ("PARTIALLY_SHIPPED", 3) and state_of(draft) == ("CONFIRMED", 2)

    assert_books_balance()


@pytest.mark.django_db(transaction=True)
def test_two_partial_ships_of_different_orders_with_opposite_product_orders_never_deadlock(browser, seeded, monkeypatch):
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 200)
    receive_direct(high_sku, 200)
    users = shipping_users()
    slow_balance_writes(monkeypatch)

    for number in range(1, ROUNDS + 1):
        base = number * 10
        first = confirmed_order(base + 1, [(high_sku, 3), (low_sku, 3)])
        second = confirmed_order(base + 2, [(low_sku, 3), (high_sku, 3)])
        first_lines, second_lines = line_ids(first), line_ids(second)
        (client_x, token_x), (client_y, token_y) = users

        responses = run_in_threads(
            [
                lambda: ship_lines(client_x, token_x, first.id, 2, [(first_lines[0], 1), (first_lines[1], 1)]),
                lambda: ship_lines(client_y, token_y, second.id, 2, [(second_lines[1], 1), (second_lines[0], 1)]),
            ]
        )

        assert [r.status_code for r in responses] == [200, 200], (number, detail(responses))
        assert state_of(first) == ("PARTIALLY_SHIPPED", 3) and state_of(second) == ("PARTIALLY_SHIPPED", 3)

    assert Shipment.objects.count() == 2 * ROUNDS
    assert_books_balance()


# ---------- 잔량 취소 대 출고 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["close-first", "ship-first"])
def test_close_remaining_and_ship_of_the_rest_have_exactly_one_winner(browser, seeded, reverse_start, evidence):
    receive_direct(TWL, 30)
    receive_direct(MUG, 30)
    order = partially_shipped(1, [(TWL, 10), (MUG, 6)], {TWL: 4})
    (client_a, token_a), (client_b, token_b) = shipping_users()
    jobs = [
        lambda: close_remaining(client_a, token_a, order.id, 3),
        lambda: ship(client_b, token_b, order.id, 3),
    ]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    if responses[0].status_code == 200:
        # 잔량 취소가 이겼다: 출고는 CLOSED라 거절된다. 예약은 모두 풀렸다.
        problem = conflict_problem(responses[1])
        assert (problem["current_status"], problem["current_version"]) == ("CLOSED", 4)
        assert state_of(order) == ("CLOSED", 4)
        assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 2
        assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 1
        assert (stock_of(TWL)[1], stock_of(MUG)[1]) == (0, 0)
    else:
        # 출고가 이겼다: 잔량 취소는 PARTIALLY_SHIPPED가 아니라 거절된다.
        problem = conflict_problem(responses[0])
        assert (problem["expected_status"], problem["current_status"], problem["current_version"]) == ("PARTIALLY_SHIPPED", "SHIPPED", 4)
        assert state_of(order) == ("SHIPPED", 4)
        assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 0
        assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 3
        assert (stock_of(TWL)[1], stock_of(MUG)[1]) == (0, 0)
    assert_books_balance()
    codes = [r.status_code for r in responses.values()]
    evidence(
        "I4d",
        "잔량 취소와 남은 수량 출고가 겹치면 한쪽만 이기고 진 쪽은 저장되는 409다",
        "200 1건과 409 1건, 잔고 예약 0, 장부 일치",
        f"200 {codes.count(200)}건과 409 {codes.count(409)}건, 잔고 예약 {stock_of(TWL)[1] + stock_of(MUG)[1]}, 장부 일치",
    )
