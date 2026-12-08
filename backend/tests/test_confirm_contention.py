"""A9 같은 SKU 10배 경합: 같은 상품을 담은 초안 주문 10건을 10개 스레드(별도 DB 연결, 장벽)가 동시에 확정한다.

두 건 경합(test_order_confirm.py)을 열 건으로 넓힌 것이다. 재고가 허용하는 만큼만 성공해야 하고(초과 예약 없음), 나머지는
409 INSUFFICIENT_STOCK이며 5xx와 교착이 없어야 한다. 잠금 대기와 지연 시간의 측정은 실행 중인 스택을 쓰는
`scripts/a9-perf.sh`(backend/perf/contention.py)가 맡는다. 여기서는 정합성만 확인한다.
"""

import pytest

from inventory.models import MovementType, StockMovement
from sales.models import SalesOrder

from test_auth import browser, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import assert_books_balance, confirm, draft, receive_direct, stock_of
from test_order_write import TWL
from test_receipts import run_in_threads, sign_in, thread_client

CONCURRENCY = 10


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("stock", [10, 5], ids=["stock-10", "stock-5"])
def test_ten_concurrent_confirms_on_one_sku_succeed_exactly_as_stock_allows(browser, seeded, stock, evidence):
    receive_direct(TWL, stock)
    orders = [draft((TWL, 1)) for _ in range(CONCURRENCY)]
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(CONCURRENCY)]

    responses = run_in_threads([lambda c=c, o=o: confirm(c, token, o.id, 1) for c, o in zip(clients, orders)])

    codes = sorted(r.status_code for r in responses)
    rejected = [r for r in responses if r.status_code == 409]
    assert codes == [200] * stock + [409] * (CONCURRENCY - stock)
    assert all(r.json()["code"] == "INSUFFICIENT_STOCK" for r in rejected)
    # 초과 예약이 없다: 예약은 재고와 같고 RESERVE 원장과 CONFIRMED 주문도 같은 수다.
    assert stock_of(TWL) == (stock, stock)
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == stock
    statuses = [SalesOrder.objects.get(id=o.id).status for o in orders]
    assert (statuses.count("CONFIRMED"), statuses.count("DRAFT")) == (stock, CONCURRENCY - stock)
    assert_books_balance()
    evidence(
        "A9",
        f"같은 SKU를 담은 주문 10건을 동시에 확정하면 재고 {stock}개만큼만 200이고 나머지는 409 INSUFFICIENT_STOCK이다",
        f"200 {stock}건, 409 {CONCURRENCY - stock}건, reserved {stock}, RESERVE {stock}행",
        f"200 {codes.count(200)}건, 409 {codes.count(409)}건, reserved {stock_of(TWL)[1]}, "
        f"RESERVE {StockMovement.objects.filter(type=MovementType.RESERVE).count()}행",
    )
