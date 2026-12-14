"""2.0 I-10 내보내기 1만 행의 시간과 메모리(계획 E2-22, E2-29).

상한(10,000행)인 파일을 만드는 데 걸리는 시간은 gunicorn 요청 한도(30초) 안이어야 하고, 파이썬이 쥔 메모리는 행 수에 비례해 커지지 않아야
한다(openpyxl write-only 모드). 측정값은 -s로 보이고 JUnit 속성(export_*)으로도 남는다. 문턱은 CI 러너가 느려도 넘지 않을 여유를 둔 값이다.
"""

import time
import tracemalloc
import uuid

import pytest
from django.db import connection

from catalog.models import Product
from inventory.models import StockBalance
from sales.models import OrderLine, OrderStatus, SalesOrder

from export_helpers import read_csv, read_xlsx
from test_auth import (  # noqa: F401
    ORG_A_ID,
    assert_problem,
    browser,
    fast_password_hashing,
    seeded,
)
from test_receipts import sign_in

# 1만 행의 시간과 메모리를 문턱으로 단언한다. 병렬 부하에서는 흔들리므로 직렬 묶음(-m serial)에서만 돈다.
pytestmark = [pytest.mark.django_db(transaction=True), pytest.mark.serial]

EXPORT_STOCK = f"/api/v1/organizations/{ORG_A_ID}/stock-balances/export/"
EXPORT_ORDERS = f"/api/v1/organizations/{ORG_A_ID}/orders/export/"
LIMIT = 10_000
SECONDS_LIMIT = 15.0  # 서버 요청 한도 30초의 절반
PEAK_MB_LIMIT = 120.0  # tracemalloc이 보는 파이썬 힙의 정점


@pytest.fixture
def ten_thousand(browser, seeded):
    """재고 행이 정확히 1만 개, 주문 품목이 정확히 1만 행이 되게 채운다(시드의 상품 6개 포함).

    이 시험은 transaction=True라 만든 행이 커밋된다. 안 그러면 트랜잭션 안의 행을 못 보는 autovacuum의 ANALYZE가 표를 0행으로 기록하고, 그 통계로
    플래너가 행 1개를 가정한 중첩 루프(Join Filter)를 골라 같은 쿼리가 0.5초에서 25초로 느려진다(전체 시험 중 무작위로 보였다). 운영처럼 커밋된 행에서
    새 통계를 내고(ANALYZE) 재는 것이 실제 모습이다.
    """
    existing = Product.objects.filter(org_id=ORG_A_ID).count()
    products = [
        Product(org_id=ORG_A_ID, sku=f"SCL-{index:05d}", name=f"대량 상품 {index}", default_price=1000 + index, safety_stock=index % 7)
        for index in range(LIMIT - existing)
    ]
    Product.objects.bulk_create(products, batch_size=2000)
    StockBalance.objects.bulk_create(
        [StockBalance(org_id=ORG_A_ID, product=product, on_hand=100, reserved=index % 50) for index, product in enumerate(products)],
        batch_size=2000,
    )
    pool = list(Product.objects.filter(org_id=ORG_A_ID))
    orders = [
        SalesOrder(org_id=ORG_A_ID, order_no=f"SO-SCL-{index:05d}", status=OrderStatus.DRAFT, id=uuid.uuid4()) for index in range(LIMIT // 4)
    ]
    SalesOrder.objects.bulk_create(orders, batch_size=2000)
    lines = []
    for index, order in enumerate(orders):
        for position in range(4):
            lines.append(
                OrderLine(
                    org_id=ORG_A_ID,
                    order=order,
                    product=pool[(index * 4 + position) % len(pool)],
                    quantity=1 + position,
                    position=position + 1,
                    unit_price=1000 * (position + 1),
                )
            )
    OrderLine.objects.bulk_create(lines, batch_size=2000)
    with connection.cursor() as cursor:
        cursor.execute("ANALYZE catalog_product, inventory_stockbalance, sales_salesorder, sales_orderline, customers_customer")
    sign_in(browser, "admin-a")
    return browser


def measure(client, url, file_format):
    """같은 요청을 한 번은 시간만, 한 번은 tracemalloc과 함께 재서 (초, 정점 MB, 응답)을 돌려준다."""
    query = "" if file_format == "xlsx" else "?file_format=csv"
    started = time.perf_counter()
    response = client.get(url + query)
    seconds = time.perf_counter() - started
    assert response.status_code == 200, response.content[:300]
    del response
    tracemalloc.start()
    tracemalloc.reset_peak()
    response = client.get(url + query)
    _current, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert response.status_code == 200
    return seconds, peak / (1024 * 1024), response


COMBOS = [("stock", EXPORT_STOCK, "xlsx"), ("stock", EXPORT_STOCK, "csv"), ("orders", EXPORT_ORDERS, "xlsx"), ("orders", EXPORT_ORDERS, "csv")]


def test_ten_thousand_rows_finish_inside_the_time_and_memory_limits_and_one_more_is_a_400(ten_thousand, record_property, evidence):
    """재고 1만 행과 주문 품목 1만 행을 xlsx와 csv로 내려받아 시간과 메모리를 재고, 재고에 한 행을 더하면 두 형식 모두 400이다.

    데이터 만들기가 오래 걸려(1만 상품과 1만 품목) 한 시험에서 네 조합과 상한 초과를 모두 본다.
    """
    slow = []
    for name, url, file_format in COMBOS:
        seconds, peak_mb, response = measure(ten_thousand, url, file_format)
        reader = read_xlsx if file_format == "xlsx" else read_csv
        _first, _headers, rows = reader(response.content)
        assert len(rows) == LIMIT, (name, file_format)
        record_property(f"export_{name}_{file_format}_seconds", f"{seconds:.2f}")
        record_property(f"export_{name}_{file_format}_peak_mb", f"{peak_mb:.1f}")
        record_property(f"export_{name}_{file_format}_bytes", str(len(response.content)))
        print(f"\n[export 10,000행] {name} {file_format}: {seconds:.2f}초, 파이썬 힙 정점 {peak_mb:.1f}MB, 파일 {len(response.content) / 1024:.0f}KB")
        if seconds >= SECONDS_LIMIT:
            slow.append(f"{name} {file_format} {seconds:.2f}초(문턱 {SECONDS_LIMIT}초)")
        if peak_mb >= PEAK_MB_LIMIT:
            slow.append(f"{name} {file_format} 파이썬 힙 정점 {peak_mb:.1f}MB(문턱 {PEAK_MB_LIMIT}MB)")
    assert not slow, "; ".join(slow)

    # 한 행을 더하면 1만 행을 넘는다.
    Product.objects.create(org_id=ORG_A_ID, sku="SCL-OVER", name="한 행 초과")
    StockBalance.objects.create(org_id=ORG_A_ID, product=Product.objects.get(org_id=ORG_A_ID, sku="SCL-OVER"), on_hand=1, reserved=0)
    for file_format in ("xlsx", "csv"):
        response = ten_thousand.get(f"{EXPORT_STOCK}?file_format={file_format}")
        assert response.status_code == 400
        assert response.json()["row_count"] == LIMIT + 1
        assert response.json()["errors"][0]["code"] == "EXPORT_TOO_MANY_ROWS"
    # 필터로 좁히면 통과한다.
    assert ten_thousand.get(EXPORT_STOCK + "?sku=SCL-OVER").status_code == 200
    evidence(
        "I10",
        f"재고 1만 행과 주문 품목 1만 행은 xlsx와 CSV 모두 {SECONDS_LIMIT:.0f}초(서버 요청 한도 30초의 절반) 안에 끝나고 파이썬 힙 정점이 {PEAK_MB_LIMIT:.0f}MB 미만이며, 1만 1행은 400이다",
        f"4개 조합 모두 1만 행·{SECONDS_LIMIT:.0f}초 미만·{PEAK_MB_LIMIT:.0f}MB 미만, 1만 1행 400",
        f"{len(COMBOS)}개 조합 모두 1만 행·{SECONDS_LIMIT:.0f}초 미만·{PEAK_MB_LIMIT:.0f}MB 미만, 1만 1행 400",
    )
