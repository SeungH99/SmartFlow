"""2.0 I-5 반품 동시성과 교착 검증(2.0 계획 7절 위험·경합, E2-6, E2-26): 실제 별도 DB 연결 스레드가 같은 주문을 겹쳐 쓴다.

네 경쟁: 반품 두 건(같은 품목 전량), 반품 대 부분 출고, 반품 대 잔량 취소, 반품 대 반품의 합계 한도. 한 요청만 이기고 진 쪽은 저장되는 409이며 끝난 뒤 원장 불변식
(RETURN <= SHIP, 잔고 = 원장 합)이 맞다. 교착(40P01)은 한 번의 경쟁으로 안 잡히므로 잔고 쓰기를 20ms씩 늦추고(slow_balance_writes) 새 주문으로 10라운드를 돈다:
번호를 만드는 반품 경로는 키 행, 조직 행, 주문 행, 잔고 행(product_id 오름차순) 순으로만 잠근다.
"""

import uuid

import pytest

from inventory.models import MovementType, StockMovement
from order_helpers import assert_books_balance, make_order
from sales.models import OrderLine, OrderReturn, SalesOrder

from test_auth import ORG_A_ID, browser, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import receive_direct, stock_of
from test_order_ship import shipping_users
from test_order_ship_batch_concurrency import ROUNDS, detail, lock_order_skus, slow_balance_writes
from test_order_return import do_return
from test_order_write import MUG, TWL
from test_partial_ship import close_remaining, line_ids, ship_lines
from test_receipts import run_in_threads


def state_of(order):
    row = SalesOrder.objects.get(id=order.id)
    return row.status, row.version


def conflict_problem(response):
    problem = response.json()
    assert response.status_code == 409 and problem["code"] == "ORDER_STATE_CONFLICT", (response.status_code, problem)
    return problem


def shipped_order(number, lines, **options):
    return make_order(ORG_A_ID, lines, status="SHIPPED", version=3, order_id=uuid.UUID(int=number), **options)


# ---------- 반품 두 건 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["first-listed-first", "second-listed-first"])
def test_two_returns_of_the_same_line_with_the_same_version_have_exactly_one_winner(browser, seeded, reverse_start, evidence):
    receive_direct(TWL, 30)
    order = shipped_order(1, [(TWL, 10)])
    (line,) = line_ids(order)
    users = shipping_users()
    jobs = [lambda c=c, t=t: do_return(c, t, order.id, 3, [(line, 10)]) for c, t in users]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    winner = next(i for i, r in responses.items() if r.status_code == 200)
    problem = conflict_problem(responses[1 - winner])
    # 졌다: 이긴 요청이 주문 version을 올려 version이 맞지 않는다. 상태는 그대로 SHIPPED다(반품은 상태를 바꾸지 않는다).
    assert (problem["current_status"], problem["provided_version"], problem["current_version"]) == ("SHIPPED", 3, 4)
    assert problem["expected_statuses"] == ["SHIPPED", "PARTIALLY_SHIPPED", "CLOSED"]
    assert state_of(order) == ("SHIPPED", 4)
    assert StockMovement.objects.filter(type=MovementType.RETURN).count() == 1 and OrderReturn.objects.count() == 1
    assert OrderLine.objects.get(order=order).returned_quantity == 10
    assert stock_of(TWL)[0] == 30
    assert_books_balance()
    codes = [r.status_code for r in responses.values()]
    evidence(
        "I5k",
        "같은 품목 전량을 겹쳐 반품하면 한쪽만 통과하고 진 쪽은 저장되는 409 ORDER_STATE_CONFLICT다",
        "200 1건과 409 1건, RETURN 1행, 반품 건 1개, returned_quantity 10, 장부 일치",
        f"200 {codes.count(200)}건과 409 {codes.count(409)}건, RETURN {StockMovement.objects.filter(type=MovementType.RETURN).count()}행, "
        f"반품 건 {OrderReturn.objects.count()}개, returned_quantity {OrderLine.objects.get(order=order).returned_quantity}, 장부 일치",
    )


@pytest.mark.django_db(transaction=True)
def test_returns_in_turn_never_exceed_the_shipped_quantity_and_the_loser_of_a_race_can_return_what_is_left(browser, seeded):
    """겹친 두 요청 중 진 쪽도 새 version으로 다시 보내면 남은 반품 가능 수량 안에서만 된다: 합계는 출고 수량을 넘지 못한다."""
    receive_direct(TWL, 30)
    order = shipped_order(1, [(TWL, 10)])
    (line,) = line_ids(order)
    (client, token), (other, other_token) = shipping_users()
    results = run_in_threads(
        [lambda: do_return(client, token, order.id, 3, [(line, 6)]), lambda: do_return(other, other_token, order.id, 3, [(line, 6)])]
    )
    assert sorted(r.status_code for r in results) == [200, 409]
    version = state_of(order)[1]
    over = do_return(other, other_token, order.id, version, [(line, 6)])
    assert over.status_code == 409 and over.json()["code"] == "RETURN_EXCEEDS_RETURNABLE"
    assert over.json()["lines"] == [{"line_id": str(line), "returnable": 4}]
    assert do_return(other, other_token, order.id, version, [(line, 4)]).status_code == 200
    assert OrderLine.objects.get(order=order).returned_quantity == 10
    assert_books_balance()


# ---------- 반품 대 부분 출고 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["return-first", "ship-first"])
def test_a_return_and_a_partial_ship_of_the_same_order_have_exactly_one_winner(browser, seeded, reverse_start, evidence):
    receive_direct(TWL, 40)
    receive_direct(MUG, 40)
    order = make_order(ORG_A_ID, [(TWL, 10), (MUG, 6)], status="PARTIALLY_SHIPPED", shipped={TWL: 4}, version=3, order_id=uuid.UUID(int=1))
    first, second = line_ids(order)
    (client_a, token_a), (client_b, token_b) = shipping_users()
    jobs = [
        lambda: do_return(client_a, token_a, order.id, 3, [(first, 2)]),
        lambda: ship_lines(client_b, token_b, order.id, 3, [(second, 6)]),
    ]
    start = [1, 0] if reverse_start else [0, 1]

    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}

    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    row = OrderLine.objects.get(id=first)
    if responses[0].status_code == 200:
        # 반품이 먼저: 출고 잔량은 그대로(반품은 예약을 되살리지 않는다)이고 늦은 출고는 version이 달라 거절된다.
        conflict_problem(responses[1])
        assert state_of(order) == ("PARTIALLY_SHIPPED", 4)
        assert (row.shipped_quantity, row.returned_quantity) == (4, 2)
        assert stock_of(MUG)[1] == 6  # MUG 예약은 그대로
        # 이어서 남은 수량(quantity - shipped_quantity = 6)을 출고할 수 있다.
        assert ship_lines(client_b, token_b, order.id, 4, [(first, 6), (second, 6)]).status_code == 200
    else:
        # 출고가 먼저: 반품은 거절되고 같은 요청을 새 version으로 다시 하면 된다(출고는 반품 가능 수량을 늘린다).
        conflict_problem(responses[0])
        assert state_of(order) == ("PARTIALLY_SHIPPED", 4)
        assert do_return(client_a, token_a, order.id, 4, [(second, 6)]).status_code == 200
    assert_books_balance()
    codes = [r.status_code for r in responses.values()]
    evidence(
        "I5l",
        "반품과 부분 출고가 겹치면 주문 행 잠금에서 직렬화되어 한쪽만 이기고 진 쪽은 저장되는 409다",
        "200 1건과 409 1건, 이어서 한 요청으로 둘 다 반영, 장부 일치",
        f"200 {codes.count(200)}건과 409 {codes.count(409)}건, 이어서 한 요청으로 둘 다 반영, 장부 일치",
    )


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("reverse_start", [False, True], ids=["return-first", "close-first"])
def test_a_return_and_a_close_remaining_have_exactly_one_winner_and_the_closed_order_can_still_return(browser, seeded, reverse_start):
    receive_direct(TWL, 30)
    receive_direct(MUG, 30)
    order = make_order(ORG_A_ID, [(TWL, 10), (MUG, 6)], status="PARTIALLY_SHIPPED", shipped={TWL: 4}, version=3, order_id=uuid.UUID(int=1))
    first, _ = line_ids(order)
    (client_a, token_a), (client_b, token_b) = shipping_users()
    jobs = [
        lambda: do_return(client_a, token_a, order.id, 3, [(first, 1)]),
        lambda: close_remaining(client_b, token_b, order.id, 3),
    ]
    start = [1, 0] if reverse_start else [0, 1]
    results = run_in_threads([jobs[i] for i in start])
    responses = {i: results[position] for position, i in enumerate(start)}
    assert sorted(r.status_code for r in responses.values()) == [200, 409], detail(list(responses.values()))
    status, version = state_of(order)
    assert version == 4
    # 이긴 쪽이 무엇이든 CLOSED 주문에서도 출고한 만큼은 반품할 수 있다.
    if status == "PARTIALLY_SHIPPED":
        assert close_remaining(client_b, token_b, order.id, version).status_code == 200
        version += 1
    assert state_of(order) == ("CLOSED", version)
    assert do_return(client_a, token_a, order.id, version, [(first, 3)]).status_code == 200
    # 반품이 이겼으면 먼저 1개, 잔량 취소가 이겼으면 먼저 반품은 거절됐으므로 나중 3개만이다.
    assert OrderLine.objects.get(id=first).returned_quantity == (4 if responses[0].status_code == 200 else 3)
    assert_books_balance()


# ---------- 교착 ----------


@pytest.mark.django_db(transaction=True)
def test_returns_and_partial_ships_of_different_orders_with_opposite_product_orders_never_deadlock(browser, seeded, monkeypatch):
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 400)
    receive_direct(high_sku, 400)
    users = shipping_users()
    slow_balance_writes(monkeypatch)

    for number in range(1, ROUNDS + 1):
        base = number * 10
        returning = shipped_order(base + 1, [(high_sku, 3), (low_sku, 3)])
        shipping = make_order(ORG_A_ID, [(low_sku, 3), (high_sku, 3)], status="CONFIRMED", version=2, order_id=uuid.UUID(int=base + 2))
        returning_lines, shipping_lines = line_ids(returning), line_ids(shipping)
        (client_x, token_x), (client_y, token_y) = users

        responses = run_in_threads(
            [
                lambda: do_return(client_x, token_x, returning.id, 3, [(returning_lines[0], 1), (returning_lines[1], 1)]),
                lambda: ship_lines(client_y, token_y, shipping.id, 2, [(shipping_lines[1], 1), (shipping_lines[0], 1)]),
            ]
        )

        assert [r.status_code for r in responses] == [200, 200], (number, detail(responses))
        assert state_of(returning) == ("SHIPPED", 4) and state_of(shipping) == ("PARTIALLY_SHIPPED", 3)

    assert OrderReturn.objects.count() == ROUNDS
    assert_books_balance()


@pytest.mark.django_db(transaction=True)
def test_returns_of_different_orders_numbering_at_once_get_distinct_consecutive_numbers(browser, seeded, monkeypatch):
    low_sku, high_sku = lock_order_skus()
    receive_direct(low_sku, 100)
    receive_direct(high_sku, 100)
    users = shipping_users()
    slow_balance_writes(monkeypatch)
    orders = [shipped_order(number, [(low_sku, 2), (high_sku, 2)]) for number in range(1, 5)]
    ids = {order.id: line_ids(order) for order in orders}
    jobs = [
        lambda order=order, user=users[index % 2]: do_return(user[0], user[1], order.id, 3, [(ids[order.id][0], 1)])
        for index, order in enumerate(orders)
    ]

    responses = run_in_threads(jobs)

    assert [r.status_code for r in responses] == [200, 200, 200, 200], detail(responses)
    numbers = sorted(OrderReturn.objects.values_list("return_no", flat=True))
    year = numbers[0][3:7]
    # 조직 행 잠금이 채번을 직렬화한다: 번호는 겹치지 않고 연속이다.
    assert numbers == [f"RT-{year}-{n:06d}" for n in range(1, 5)]
    assert_books_balance()
