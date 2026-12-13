"""A9 성능 측정용 가상 데이터를 별도 조직에 만든다.

    python -m perf.seed_perf [--skus 10000] [--orders 6000]

조직 `a9000000-...-a9`(성능측정유통)와 계정 perf-admin만 건드린다. 데모 조직(seed_demo)과 E2E 데이터는 읽지도 쓰지도 않는다.
여러 번 실행해도 결과가 같다: 시작할 때 이 조직의 상품, 잔고, 입고, 주문, 원장, 멱등 키를 지우고 같은 난수 씨앗과
결정적 UUID(uuid5)로 다시 만든다. 전부 한 트랜잭션이라 중간에 실패하면 이전 상태가 그대로 남는다.

만드는 것(기본값):
- 상품 10,000개(PRF-000001...)와 잔고 10,000행
- 상품마다 입고 1건(RECEIPT 원장 1행, 수량 200~5,000)
- 주문 6,000건(초안, 확정, 출고를 1/3씩, 품목 1~3개) 그리고 그에 맞는 RESERVE, SHIP 원장.
  확정 몫의 절반은 일부 출고(PARTIALLY_SHIPPED, 첫 품목만 절반 출고)로, 1/4은 잔량 취소로 종결(CLOSED, 잔량이 있는 품목에만 RELEASE)로 만든다(2.0 I-4)
  출고한 주문(출고, 일부 출고, 종결)마다 출고 건 한 개(SH-2026-{순번})와 품목마다 출고 품목 한 행을 만들고 shipped_quantity와 SHIP 원장의 shipment를 채운다(2.0 I-3).
  잔고의 실재고와 예약은 원장이 말하는 합과 같다(CHECK 제약과 정합성 유지).
끝나면 VACUUM (ANALYZE)로 죽은 튜플을 정리하고 플래너 통계를 갱신한다(재실행 뒤 bloat나 낡은 통계가 측정을 흔들지 않게 한다).
"""

import argparse
import datetime
import random
import time
import uuid

from perf.common import PERF_ORG_ID, PERF_ORG_NAME, PERF_USERNAME, SKU_PREFIX, perf_password, setup_django

setup_django()

from django.contrib.auth.hashers import make_password  # noqa: E402
from django.db import connection, transaction  # noqa: E402

from catalog.models import Product  # noqa: E402
from idempotency.models import IdempotencyRecord  # noqa: E402
from inventory.models import MovementType, Receipt, StockBalance, StockMovement  # noqa: E402
from organizations.models import Membership, Organization, Role, User  # noqa: E402
from sales.models import OrderLine, OrderReturn, OrderReturnLine, OrderStatus, SalesOrder, Shipment, ShipmentLine  # noqa: E402

NAMESPACE = uuid.UUID("a9a9a9a9-0000-4000-8000-00000000a9a9")
SEED = 20261209
BATCH = 2000
# 이 시각을 기준으로 과거에 이력을 깐다(실행 시각과 무관하게 같은 값이 나오도록 고정).
ORIGIN = datetime.datetime(2026, 9, 1, 0, 0, 0, tzinfo=datetime.timezone.utc)


def ident(kind, number):
    return uuid.uuid5(NAMESPACE, f"{kind}-{number}")


def wipe(org_id):
    """이 조직의 행만 외래 키 순서대로 지운다(원장 -> 반품 품목 -> 반품 건 -> 출고 품목 -> 출고 건 -> 품목 -> 주문 -> 입고 -> 잔고 -> 상품)."""
    with connection.cursor() as cursor:
        for model in (
            IdempotencyRecord, StockMovement, OrderReturnLine, OrderReturn, ShipmentLine, Shipment, OrderLine, SalesOrder, Receipt, StockBalance, Product,
        ):
            cursor.execute(f"DELETE FROM {model._meta.db_table} WHERE org_id = %s", [org_id])


def insert(model, rows, timings, label):
    start = time.perf_counter()
    for index in range(0, len(rows), BATCH):
        model.objects.bulk_create(rows[index : index + BATCH])
    timings.append((label, len(rows), time.perf_counter() - start))


@transaction.atomic
def generate(skus, orders):
    rng = random.Random(SEED)
    timings = []
    started = time.perf_counter()

    org, _ = Organization.objects.get_or_create(pk=PERF_ORG_ID, defaults={"name": PERF_ORG_NAME})
    user, _ = User.objects.get_or_create(username=PERF_USERNAME, defaults={"first_name": "성능"})
    user.password = make_password(perf_password())
    user.save(update_fields=["password"])
    Membership.objects.get_or_create(org=org, user=user, defaults={"role": Role.ADMIN})
    wipe(org.id)

    product_ids = [ident("product", n) for n in range(1, skus + 1)]
    insert(
        Product,
        [Product(id=pid, org_id=org.id, sku=f"{SKU_PREFIX}{n:06d}", name=f"성능측정 상품 {n:06d}") for n, pid in enumerate(product_ids, 1)],
        timings,
        "상품",
    )

    # 입고: 상품마다 1건. 모든 주문보다 앞선 시각이다.
    receipt_qty = [rng.randint(200, 5000) for _ in product_ids]
    receipts, movements = [], []
    for n, (pid, qty) in enumerate(zip(product_ids, receipt_qty), 1):
        at = ORIGIN - datetime.timedelta(days=10) + datetime.timedelta(seconds=n)
        receipt_id = ident("receipt", n)
        receipts.append(
            Receipt(id=receipt_id, org_id=org.id, receipt_no=f"RC-2026-{n:06d}", product_id=pid, quantity=qty, received_by_user=user, received_at=at)
        )
        movements.append(
            StockMovement(
                id=ident("movement-receipt", n), org_id=org.id, product_id=pid, type=MovementType.RECEIPT,
                on_hand_delta=qty, reserved_delta=0, actor_user=user, occurred_at=at, receipt_id=receipt_id,
            )
        )
    insert(Receipt, receipts, timings, "입고")

    # 주문과 품목, 원장. 잔고용 합계(shipped, reserved)를 함께 센다.
    shipped = [0] * skus
    reserved = [0] * skus
    order_rows, line_rows, shipment_rows, shipment_line_rows = [], [], [], []
    cycle = (OrderStatus.DRAFT, OrderStatus.CONFIRMED, OrderStatus.SHIPPED)
    for n in range(1, orders + 1):
        status = cycle[n % 3]
        created_at = ORIGIN + datetime.timedelta(minutes=6 * n)
        order_id = ident("order", n)
        # 품목의 수량을 먼저 정한다(난수열과 재고 상한은 아래 순서 그대로라 기존 데이터가 같다).
        planned = []
        for index in rng.sample(range(skus), min(rng.randint(1, 3), skus)):
            qty = rng.randint(1, 20)
            if status != OrderStatus.DRAFT:
                # 확정, 출고 품목은 남은 재고(입고 - 출고 - 예약)를 넘지 않게 한다(stock_balance_bounds를 지킨다).
                qty = min(qty, receipt_qty[index] - shipped[index] - reserved[index])
                if qty < 1:
                    continue
            planned.append((index, qty))
        if not planned:
            raise SystemExit(
                f"주문 {n}번에 담을 재고가 없습니다. SKU 수({skus})가 주문 수({orders})에 비해 너무 적습니다. --skus를 늘리거나 --orders를 줄이세요."
            )
        # 2.0 I-4: 확정 주기의 주문 일부를 일부 출고(n % 6 == 1)와 잔량 취소로 종결(n % 12 == 4)로 바꾼다. 첫 품목만 절반(올림이 아니라 내림, 1이면 전량)을 출고하고
        # 나머지 품목은 아직 나가지 않았다. 남는 수량이 없는 주문(품목 하나에 수량 1)은 확정 그대로 둔다.
        shipped_plan = {index: 0 for index, _ in planned}
        if status == OrderStatus.CONFIRMED and (n % 6 == 1 or n % 12 == 4):
            first_index, first_qty = planned[0]
            first_shipped = max(1, first_qty // 2)
            if len(planned) > 1 or first_shipped < first_qty:
                shipped_plan[first_index] = first_shipped
                status = OrderStatus.PARTIALLY_SHIPPED if n % 6 == 1 else OrderStatus.CLOSED
        confirmed_at = created_at + datetime.timedelta(minutes=10) if status != OrderStatus.DRAFT else None
        first_shipped_at = confirmed_at + datetime.timedelta(minutes=20) if confirmed_at is not None else None
        # shipped_at, shipped_by_user는 완료 출고의 시각과 사람이라 SHIPPED만 갖는다(6-E). CLOSED는 종결 시각이 따로 있다.
        shipped_at = first_shipped_at if status == OrderStatus.SHIPPED else None
        closed_at = first_shipped_at + datetime.timedelta(minutes=10) if status == OrderStatus.CLOSED else None
        updated_at = closed_at or first_shipped_at or confirmed_at or created_at
        has_shipment = status in (OrderStatus.SHIPPED, OrderStatus.PARTIALLY_SHIPPED, OrderStatus.CLOSED)
        shipment_id = ident("shipment", n) if has_shipment else None
        if shipment_id is not None:
            shipment_rows.append(
                Shipment(
                    id=shipment_id, org_id=org.id, shipment_no=f"SH-2026-{len(shipment_rows) + 1:06d}", order_id=order_id,
                    shipped_at=first_shipped_at, shipped_by_user=user,
                )
            )
        order_rows.append(
            SalesOrder(
                id=order_id, org_id=org.id, order_no=f"SO-2026-{n:06d}", status=status,
                version={
                    OrderStatus.DRAFT: 1, OrderStatus.CONFIRMED: 2, OrderStatus.PARTIALLY_SHIPPED: 3,
                    OrderStatus.SHIPPED: 3, OrderStatus.CLOSED: 4,
                }[status],
                created_at=created_at, updated_at=updated_at, confirmed_at=confirmed_at, shipped_at=shipped_at,
                shipped_by_user=user if status == OrderStatus.SHIPPED else None,
                closed_at=closed_at, closed_by_user=user if status == OrderStatus.CLOSED else None,
            )
        )
        for position, (index, qty) in enumerate(planned, start=1):
            out = qty if status == OrderStatus.SHIPPED else shipped_plan[index]
            line_id = ident("line", f"{n}-{position}")
            line_rows.append(
                OrderLine(
                    id=line_id, org_id=org.id, order_id=order_id, product_id=product_ids[index], quantity=qty, position=position,
                    shipped_quantity=out,
                )
            )
            if status == OrderStatus.DRAFT:
                continue
            if out:
                shipment_line_rows.append(
                    ShipmentLine(id=ident("shipment-line", f"{n}-{position}"), org_id=org.id, shipment_id=shipment_id, order_line_id=line_id, quantity=out)
                )
            movements.append(
                StockMovement(
                    id=ident("movement-reserve", f"{n}-{position}"), org_id=org.id, product_id=product_ids[index],
                    type=MovementType.RESERVE, on_hand_delta=0, reserved_delta=qty, actor_user=user,
                    occurred_at=confirmed_at, order_line_id=line_id,
                )
            )
            if out:
                shipped[index] += out
                movements.append(
                    StockMovement(
                        id=ident("movement-ship", f"{n}-{position}"), org_id=org.id, product_id=product_ids[index],
                        type=MovementType.SHIP, on_hand_delta=-out, reserved_delta=-out, actor_user=user,
                        occurred_at=first_shipped_at, order_line_id=line_id, shipment_id=shipment_id,
                    )
                )
            rest = qty - out
            if rest and status == OrderStatus.CLOSED:
                # 잔량 취소: 잔량이 있는 품목에만 RELEASE(잔량 0인 품목에는 행이 없다).
                movements.append(
                    StockMovement(
                        id=ident("movement-release", f"{n}-{position}"), org_id=org.id, product_id=product_ids[index],
                        type=MovementType.RELEASE, on_hand_delta=0, reserved_delta=-rest, actor_user=user,
                        occurred_at=closed_at, order_line_id=line_id,
                    )
                )
            elif rest:
                reserved[index] += rest
    insert(SalesOrder, order_rows, timings, "주문")
    insert(Shipment, shipment_rows, timings, "출고 건")
    insert(OrderLine, line_rows, timings, "주문 품목")
    insert(ShipmentLine, shipment_line_rows, timings, "출고 품목")
    insert(StockMovement, movements, timings, "원장")

    insert(
        StockBalance,
        [
            StockBalance(org_id=org.id, product_id=pid, on_hand=receipt_qty[i] - shipped[i], reserved=reserved[i], updated_at=ORIGIN)
            for i, pid in enumerate(product_ids)
        ],
        timings,
        "잔고",
    )

    # 안전재고(2.0 기능 3, E2-28 측정용). 위 난수열을 건드리지 않도록 따로 만든 난수로 정한다(기존 데이터가 그대로 같다).
    # 60%는 사용 안 함(0), 30%는 판매 가능의 절반(충분), 10%는 판매 가능보다 1~500 큰 값(부족)이다.
    safety_rng = random.Random(SEED + 93)
    start = time.perf_counter()
    safety_rows = []
    for i, pid in enumerate(product_ids):
        available = receipt_qty[i] - shipped[i] - reserved[i]
        roll = safety_rng.random()
        if roll >= 0.9:
            safety_rows.append(Product(id=pid, safety_stock=available + safety_rng.randint(1, 500)))
        elif roll >= 0.6:
            safety_rows.append(Product(id=pid, safety_stock=max(1, available // 2)))
    Product.objects.bulk_update(safety_rows, ["safety_stock"], batch_size=BATCH)
    timings.append(("안전재고 갱신", len(safety_rows), time.perf_counter() - start))
    return timings, time.perf_counter() - started


def report_sizes():
    tables = [
        m._meta.db_table
        for m in (Product, StockBalance, Receipt, StockMovement, SalesOrder, OrderLine, Shipment, ShipmentLine)
    ]
    with connection.cursor() as cursor:
        # 지우고 다시 만든 직후의 죽은 튜플(bloat)을 정리하고 통계를 갱신한다. VACUUM은 트랜잭션 밖에서만 돈다.
        cursor.execute("VACUUM (ANALYZE) " + ", ".join(tables))
        print("테이블 행 수와 크기(조직 전체, 인덱스 포함):")
        for table in tables:
            cursor.execute(f"SELECT count(*) FROM {table} WHERE org_id = %s", [PERF_ORG_ID])
            rows = cursor.fetchone()[0]
            cursor.execute("SELECT pg_size_pretty(pg_total_relation_size(%s::regclass))", [table])
            print(f"  {table}: {rows} 행, {cursor.fetchone()[0]}")
        cursor.execute("SELECT type, count(*) FROM inventory_stockmovement WHERE org_id = %s GROUP BY type ORDER BY type", [PERF_ORG_ID])
        print("  원장 유형별:", dict(cursor.fetchall()))
        cursor.execute("SELECT status, count(*) FROM sales_salesorder WHERE org_id = %s GROUP BY status ORDER BY status", [PERF_ORG_ID])
        print("  주문 상태별:", dict(cursor.fetchall()))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--skus", type=int, default=10000)
    parser.add_argument("--orders", type=int, default=6000)
    args = parser.parse_args()

    timings, total = generate(args.skus, args.orders)
    print(f"성능 측정 데이터 준비 완료: 조직 {PERF_ORG_ID}, 계정 {PERF_USERNAME}, 총 {total:.1f}s")
    for label, count, seconds in timings:
        print(f"  {label}: {count}행 {seconds:.2f}s")
    report_sizes()


if __name__ == "__main__":
    main()
