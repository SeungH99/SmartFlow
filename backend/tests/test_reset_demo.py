"""이슈 #46 reset_demo 검증: 데모 조직 둘을 고정 시나리오로 되돌리되 다른 조직은 건드리지 않는다.

시나리오는 입고, 주문 작성, 확정, 출고를 도메인 서비스로 만들므로 장부(잔고와 원장)가 맞는지를
기존 assert_books_balance로 확인한다. 세션은 Django의 DB 세션 저장소를 쓴다.
"""

import datetime
import io
import uuid
from collections import Counter

import psycopg.errors
import pytest
from django.contrib.sessions.models import Session
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import OperationalError
from django.db.models import Count
from django.test import Client
from django.utils import timezone

from catalog.models import Product
from customers.models import Customer
from idempotency.models import IdempotencyRecord
from inventory import services as inventory_services
from inventory.models import MovementType, Receipt, StockBalance, StockMovement
from order_helpers import make_order
from organizations.management.commands import reset_demo
from organizations.models import Membership, Organization, Role, User
from purchasing import services as purchasing_services
from purchasing.models import PurchaseOrder, PurchaseOrderLine, Supplier
from sales.models import OrderLine, OrderReturn, OrderReturnLine, SalesOrder, Shipment, ShipmentLine

from test_auth import ORG_A_ID, ORG_B_ID, fast_password_hashing  # noqa: F401
from test_order_confirm import assert_books_balance

pytestmark = pytest.mark.django_db

PASSWORD = "LocalFixtureOnly-731!"

# (on_hand, reserved). 고정 시나리오의 기대 잔고다. 판매 가능 수량은 on_hand - reserved다.
BALANCES = {
    ORG_A_ID: {
        # 2.0 I-4: 일부 출고 주문(TWL 20 중 12 출고, PLW 10 예약)과 종결 주문(PLT 10 출고, PLW 3 출고, 잔량 5 해제)이 더해졌다.
        # 2.0 I-5: 반품 둘이 더해졌다(PLW 1개: 종결한 주문의 출고분, TWL 2개: 출고 완료 주문). 반품은 실재고만 올리고 예약은 그대로다.
        # 2.0 I-7: 부분 입고된 발주(PLW 50개 전부, TWL 100개 중 40개)의 연결 입고 둘이 더해졌다. 실재고만 올린다.
        "TWL-4080-GY": (160, 38),
        "MUG-350-CR": (70, 25),
        "PLW-5070-BG": (83, 10),
        "BSK-RTN-M": (10, 8),
        "PLT-26-WH": (38, 0),
        "RUG-120-NV": (0, 0),
    },
    ORG_B_ID: {
        "TWL-4080-GY": (50, 20),
        "CUP-200-WH": (28, 0),
        "MAT-6090-GR": (0, 0),
    },
}
# 1.0 기능 7(D8): 최근 일주일의 고정 시나리오 위에 지난 90일의 출고 이력(조직 a 60건, b 30건)이 있다. 이력은 상품마다 입고 합계와
# 출고 합계가 같아서 끝난 뒤의 기대 잔고(BALANCES)는 그대로다.
STATUS_COUNTS = {
    ORG_A_ID: {"SHIPPED": 62, "CONFIRMED": 2, "DRAFT": 2, "PARTIALLY_SHIPPED": 1, "CLOSED": 1},
    ORG_B_ID: {"SHIPPED": 31, "CONFIRMED": 1, "DRAFT": 1},
}
RECEIPT_COUNTS = {ORG_A_ID: 49, ORG_B_ID: 23}
MOVEMENT_COUNTS = {ORG_A_ID: 310, ORG_B_ID: 149}
RETURN_COUNTS = {ORG_A_ID: 2, ORG_B_ID: 1}
# 2.0 I-6, I-7, I-8: 공급처 수와 발주 상태별 수(승인 대기는 합계가 기준 금액 5,000,000원을 넘는 발주다).
SUPPLIER_COUNTS = {ORG_A_ID: 6, ORG_B_ID: 2}
PURCHASE_ORDER_COUNTS = {
    ORG_A_ID: {"ORDERED": 1, "PARTIALLY_RECEIVED": 1, "CANCELLED": 1, "PENDING_APPROVAL": 1, "DRAFT": 1},
    ORG_B_ID: {"ORDERED": 1, "PENDING_APPROVAL": 1, "DRAFT": 1},
}
APPROVAL_THRESHOLD = 5_000_000


@pytest.fixture(autouse=True)
def demo_password(monkeypatch):
    monkeypatch.setenv("DEMO_PASSWORD", PASSWORD)


def reset(*args):
    out = io.StringIO()
    call_command("reset_demo", *(args or ("--yes",)), stdout=out)
    return out.getvalue()


def balances_of(org_id):
    return {
        balance.product.sku: (balance.on_hand, balance.reserved)
        for balance in StockBalance.objects.filter(org_id=org_id).select_related("product")
    }


def expected_numbers(prefix, stamps):
    """시각 순서의 행마다 {prefix}-{UTC 연도}-{그 해의 순번 6자리}."""
    counts = Counter()
    numbers = []
    for stamp in stamps:
        year = stamp.astimezone(datetime.timezone.utc).year
        counts[year] += 1
        numbers.append(f"{prefix}-{year}-{counts[year]:06d}")
    return numbers


def fingerprint():
    """시각과 UUID를 뺀, 실행마다 같아야 하는 상태: 번호, 상태, 품목, 잔고, 행 수."""
    orders = [
        (
            order.org_id,
            order.order_no,
            order.status,
            order.version,
            tuple(
                (line.position, line.product.sku, line.quantity, line.unit_price)
                for line in order.lines.select_related("product").order_by("position")
            ),
        )
        for order in SalesOrder.objects.order_by("org_id", "order_no")
    ]
    receipts = [
        (r.org_id, r.receipt_no, r.product.sku, r.quantity, r.unit_cost)
        for r in Receipt.objects.select_related("product").order_by("org_id", "receipt_no")
    ]
    shipments = [
        (
            s.org_id,
            s.shipment_no,
            s.order.order_no,
            tuple(sorted((row.order_line.product.sku, row.quantity) for row in s.lines.select_related("order_line__product"))),
        )
        for s in Shipment.objects.select_related("order").order_by("org_id", "shipment_no")
    ]
    returns = [
        (
            r.org_id,
            r.return_no,
            r.order.order_no,
            r.reason,
            r.note,
            tuple(sorted((row.order_line.product.sku, row.quantity) for row in r.lines.select_related("order_line__product"))),
        )
        for r in OrderReturn.objects.select_related("order").order_by("org_id", "return_no")
    ]
    return {
        "orders": orders,
        "shipments": shipments,
        "returns": returns,
        "receipts": receipts,
        "suppliers": sorted(Supplier.objects.values_list("org_id", "name", "contact_name", "contact_memo", "is_active")),
        "purchase_orders": [
            (
                po.org_id,
                po.po_no,
                po.status,
                po.version,
                po.supplier.name,
                tuple((line.position, line.product.sku, line.quantity, line.unit_cost) for line in po.lines.select_related("product").order_by("position")),
            )
            for po in PurchaseOrder.objects.select_related("supplier").order_by("org_id", "po_no")
        ],
        "approval_thresholds": sorted(Organization.objects.filter(id__in=BALANCES).values_list("id", "purchase_approval_threshold")),
        "default_prices": sorted(Product.objects.values_list("org_id", "sku", "default_price", "default_cost", "safety_stock")),
        "balances": {org_id: balances_of(org_id) for org_id in BALANCES},
        "movement_types": sorted(
            Counter(StockMovement.objects.values_list("org_id", "type")).items(), key=lambda item: str(item)
        ),
        "idempotency": IdempotencyRecord.objects.count(),
    }


def make_outsider():
    """데모가 아닌 조직과 사용자. 데모와 같은 SKU의 상품, 주문, 입고, 원장, 멱등 키, 세션을 갖는다."""
    org = Organization.objects.create(name="가상 외부 조직")
    user = User.objects.create_user("outsider", password="OutsiderOnly-100!")
    membership = Membership.objects.create(org=org, user=user, role=Role.ADMIN)
    products = [Product.objects.create(org=org, sku=sku, name=sku) for sku in ("TWL-4080-GY", "OUT-1")]
    for product in products:
        StockBalance.objects.create(org=org, product=product)
    inventory_services.receive(org.id, membership, products[0].id, 40, 1000)
    make_order(org.id, [("TWL-4080-GY", 3)], status="CONFIRMED", user=user)
    make_order(org.id, [("OUT-1", 2)], status="DRAFT", user=user)
    IdempotencyRecord.objects.create(
        org=org, user=user, operation="orders.create", target_key="collection", key=uuid.uuid4(), request_hash="x" * 64
    )
    client = Client()
    client.force_login(user)
    return org, user


def outsider_snapshot(org):
    def rows(queryset):
        return list(queryset.order_by("pk").values())

    return {
        "org": rows(Organization.objects.filter(pk=org.pk)),
        "users": rows(User.objects.filter(username="outsider")),
        "memberships": rows(Membership.objects.filter(org=org)),
        "products": rows(Product.objects.filter(org=org)),
        "balances": rows(StockBalance.objects.filter(org=org)),
        "receipts": rows(Receipt.objects.filter(org=org)),
        "movements": rows(StockMovement.objects.filter(org=org)),
        "orders": rows(SalesOrder.objects.filter(org=org)),
        "lines": rows(OrderLine.objects.filter(org=org)),
        "shipments": rows(Shipment.objects.filter(org=org)),
        "shipment_lines": rows(ShipmentLine.objects.filter(org=org)),
        "returns": rows(OrderReturn.objects.filter(org=org)),
        "return_lines": rows(OrderReturnLine.objects.filter(org=org)),
        "keys": rows(IdempotencyRecord.objects.filter(org=org)),
        "sessions": sorted(Session.objects.values_list("session_key", flat=True)),
    }


def test_builds_the_fixed_scenario_with_balanced_books(evidence):
    output = reset()

    for org_id in BALANCES:
        assert balances_of(org_id) == BALANCES[org_id]
        statuses = Counter(SalesOrder.objects.filter(org_id=org_id).values_list("status", flat=True))
        assert dict(statuses) == STATUS_COUNTS[org_id]
        assert Receipt.objects.filter(org_id=org_id).count() == RECEIPT_COUNTS[org_id]
        assert StockMovement.objects.filter(org_id=org_id).count() == MOVEMENT_COUNTS[org_id]
        # 재고 없는 상품이 있고, 전량 예약돼 판매할 수 없는 상품은 없다(판매 가능 수량이 음수인 행도 없다).
        assert any(on_hand == 0 for on_hand, _ in balances_of(org_id).values())
        assert all(on_hand >= reserved >= 0 for on_hand, reserved in balances_of(org_id).values())
    assert_books_balance()
    # 출고한 주문의 품목마다 SHIP 한 행, 출고하지 않은 주문에는 SHIP이 없다.
    for line in OrderLine.objects.select_related("order"):
        ships = StockMovement.objects.filter(order_line=line, type=MovementType.SHIP).count()
        # 일부 출고(I-4)한 품목은 출고 건마다 SHIP 한 행이다(시나리오는 품목마다 출고를 한 번만 한다).
        assert ships == (1 if line.shipped_quantity > 0 else 0)
        released = StockMovement.objects.filter(order_line=line, type=MovementType.RELEASE).count()
        assert released == (1 if line.order.status == "CLOSED" and line.shipped_quantity < line.quantity else 0)
    shipped = SalesOrder.objects.filter(status="SHIPPED")
    assert all(order.shipped_by_user_id and order.shipped_at for order in shipped)
    # 2.0 I-3: 출고한 주문마다 출고 건이 정확히 하나이고(서비스가 만든다) 출고하지 않은 주문에는 없다. 번호는 조직별, 연도별로 이어진다.
    assert shipped.count() == sum(counts["SHIPPED"] for counts in STATUS_COUNTS.values())
    started = sum(counts.get("PARTIALLY_SHIPPED", 0) + counts.get("CLOSED", 0) for counts in STATUS_COUNTS.values())
    assert Shipment.objects.count() == shipped.count() + started
    assert not Shipment.objects.exclude(order__status__in=["SHIPPED", "PARTIALLY_SHIPPED", "CLOSED"]).exists()
    # 일부 출고와 종결 주문은 shipped_at이 비어 있다(완료 출고의 시각이 아니다). 종결은 종결 시각과 종결한 사람이 있다.
    for order in SalesOrder.objects.filter(status__in=["PARTIALLY_SHIPPED", "CLOSED"]):
        assert order.shipped_at is None and order.shipped_by_user_id is None, order
        assert (order.closed_at is not None) == (order.status == "CLOSED"), order
    for order in shipped:
        shipment = Shipment.objects.get(order=order)
        assert (shipment.shipped_at, shipment.shipped_by_user_id) == (order.shipped_at, order.shipped_by_user_id)
    for org_id in STATUS_COUNTS:
        shipments = Shipment.objects.filter(org_id=org_id).order_by("shipped_at", "shipment_no")
        assert [s.shipment_no for s in shipments] == expected_numbers("SH", [s.shipped_at for s in shipments])

    # 번호의 연도는 실행 시각이 아니라 행의 시각(UTC)이 정한다. 시나리오는 과거 시각으로 만들므로 연초에는 해가 갈린다.
    # 번호는 조직마다 연도별로 1부터 이어진다(서비스의 번호 규칙).
    for org_id in RECEIPT_COUNTS:
        receipts = Receipt.objects.filter(org_id=org_id).order_by("received_at", "receipt_no")
        assert [r.receipt_no for r in receipts] == expected_numbers("RC", [r.received_at for r in receipts])
    orders_a = list(SalesOrder.objects.filter(org_id=ORG_A_ID).order_by("created_at", "order_no"))
    assert [order.order_no for order in orders_a] == expected_numbers("SO", [o.created_at for o in orders_a])
    # 지난 90일의 출고 이력 60건 뒤에 최근 일주일의 고정 시나리오가 온다.
    assert [order.status for order in orders_a] == ["SHIPPED"] * 60 + [
        "PARTIALLY_SHIPPED", "CLOSED", "SHIPPED", "SHIPPED", "CONFIRMED", "CONFIRMED", "DRAFT", "DRAFT",
    ]

    assert "Demo organizations reset to the fixed scenario." in output
    assert "Org a: orders 68 (DRAFT 2, CONFIRMED 2, SHIPPED 62, CANCELLED 0, PARTIALLY_SHIPPED 1, CLOSED 1), receipts 49, movements 310, products 6 (1 out of stock)." in output
    evidence(
        "A1",
        "reset_demo가 입고, 주문, 확정, 출고를 서비스로 쌓아도 상품별 원장 합계가 잔고와 같다",
        "조직 a 68건(출고 62 확정 2 초안 2 일부 출고 1 종결 1) 잔고 6개, 조직 b 33건(31 1 1) 잔고 3개, 원장 310행과 149행, 장부 일치",
        f"조직 a {SalesOrder.objects.filter(org_id=ORG_A_ID).count()}건"
        f"(출고 {STATUS_COUNTS[ORG_A_ID]['SHIPPED']} 확정 {STATUS_COUNTS[ORG_A_ID]['CONFIRMED']} "
        f"초안 {STATUS_COUNTS[ORG_A_ID]['DRAFT']} 일부 출고 {STATUS_COUNTS[ORG_A_ID]['PARTIALLY_SHIPPED']} "
        f"종결 {STATUS_COUNTS[ORG_A_ID]['CLOSED']}) 잔고 {len(balances_of(ORG_A_ID))}개, "
        f"조직 b {SalesOrder.objects.filter(org_id=ORG_B_ID).count()}건"
        f"({STATUS_COUNTS[ORG_B_ID]['SHIPPED']} {STATUS_COUNTS[ORG_B_ID]['CONFIRMED']} "
        f"{STATUS_COUNTS[ORG_B_ID]['DRAFT']}) 잔고 {len(balances_of(ORG_B_ID))}개, "
        f"원장 {StockMovement.objects.filter(org_id=ORG_A_ID).count()}행과 "
        f"{StockMovement.objects.filter(org_id=ORG_B_ID).count()}행, 장부 일치",
    )


def test_the_scenario_has_returns_made_by_the_service_including_one_on_the_closed_order(evidence):
    """2.0 I-5(E2-24): 반품도 실제 서비스(return_order)가 만든다. 종결한 주문의 출고분 반품(기타 + 메모)이 있어 E2-8이 시연된다."""
    reset()

    for org_id, count in RETURN_COUNTS.items():
        returns = OrderReturn.objects.filter(org_id=org_id).order_by("created_at", "return_no")
        assert returns.count() == count
        assert [r.return_no for r in returns] == expected_numbers("RT", [r.created_at for r in returns])
        assert StockMovement.objects.filter(org_id=org_id, type=MovementType.RETURN).count() == OrderReturnLine.objects.filter(org_id=org_id).count()
        for record in returns:
            # 기타는 메모가 있다. 반품한 주문의 상태와 출고 수량은 그대로다(반품은 상태를 바꾸지 않는다).
            assert (record.reason == "OTHER") == (record.note is not None)
            assert record.order.status in ("SHIPPED", "CLOSED")
    closed_return = OrderReturn.objects.get(order__status="CLOSED")
    assert closed_return.reason == "OTHER" and closed_return.note
    # 반품 가능 수량이 남아 있어 데모 방문자가 [반품 등록]을 바로 시연할 수 있다.
    assert all(line.returned_quantity < line.shipped_quantity for line in OrderLine.objects.filter(order=closed_return.order, shipped_quantity__gt=0))
    assert_books_balance()
    evidence(
        "I5m",
        "reset_demo가 반품을 서비스로 만든다(종결한 주문의 반품 포함)",
        "반품 건 3개(조직 a 2, b 1), RETURN 원장 3행, 종결 주문 반품 1, 장부 일치",
        f"반품 건 {OrderReturn.objects.count()}개(조직 a {OrderReturn.objects.filter(org_id=ORG_A_ID).count()}, b {OrderReturn.objects.filter(org_id=ORG_B_ID).count()}), "
        f"RETURN 원장 {StockMovement.objects.filter(type=MovementType.RETURN).count()}행, 종결 주문 반품 {OrderReturn.objects.filter(order__status='CLOSED').count()}, 장부 일치",
    )


def customer_view(org_id):
    return {
        row.name: (row.contact_name, row.contact_memo, row.is_active)
        for row in Customer.objects.filter(org_id=org_id)
    }


def test_scenario_orders_carry_demo_customers_and_some_have_none(evidence):
    reset()

    for org_id, key in ((ORG_A_ID, "a"), (ORG_B_ID, "b")):
        names = [name for name, _, _, _ in reset_demo.DEMO_CUSTOMERS[key]]
        assert sorted(customer_view(org_id)) == sorted(names)
        orders = list(SalesOrder.objects.filter(org_id=org_id).order_by("created_at", "order_no").select_related("customer"))
        # 지난 90일의 이력 주문 뒤에 최근 일주일의 고정 시나리오가 온다.
        recent = orders[-len(reset_demo.ORDERS[key]):]
        assert [order.customer.name if order.customer else None for order in recent] == [row[5] for row in reset_demo.ORDERS[key]]
    with_customer = SalesOrder.objects.filter(customer__isnull=False).count()
    without_customer = SalesOrder.objects.filter(customer__isnull=True).count()
    assert with_customer > 0 and without_customer > 0
    # 사용 안 함 거래처도 하나 둔다(목록의 배지와 선택 모달에서 빠지는 모양을 보이기 위해).
    assert Customer.objects.filter(org_id=ORG_A_ID, is_active=False).count() == 1
    assert_books_balance()
    evidence(
        "A14",
        "reset_demo의 주문 시나리오는 데모 거래처를 일부 주문에 붙이고 거래처 없는 주문도 남기며 잔고 기대값은 그대로다",
        "거래처 있는 주문 80건, 없는 주문 21건, 조직 a 거래처 6곳 중 사용 안 함 1곳, 잔고 기대값 그대로",
        f"거래처 있는 주문 {with_customer}건, 없는 주문 {without_customer}건, 조직 a 거래처 {len(customer_view(ORG_A_ID))}곳 중 사용 안 함 "
        f"{Customer.objects.filter(org_id=ORG_A_ID, is_active=False).count()}곳, 잔고 기대값 "
        f"{'그대로' if all(balances_of(org) == BALANCES[org] for org in BALANCES) else '바뀜'}",
    )


def test_reset_restores_demo_customers_and_removes_visitor_customers():
    reset()
    first = {org: customer_view(org) for org in (ORG_A_ID, ORG_B_ID)}

    # 방문자가 남길 수 있는 흔적: 거래처 만들기, 이름과 내용 바꾸기, 사용 여부 바꾸기.
    Customer.objects.create(org_id=ORG_A_ID, name="방문자 거래처")
    Customer.objects.filter(org_id=ORG_A_ID, name="해든유통(가상)").update(name="바뀐 거래처", contact_memo="바뀐 메모")
    Customer.objects.filter(org_id=ORG_A_ID, name="모아마트 본점(가상)").update(is_active=False, contact_name="")
    Customer.objects.filter(org_id=ORG_A_ID, name="우리집 인테리어(가상)").update(is_active=True)
    make_order(ORG_A_ID, [("MUG-350-CR", 1)], customer=Customer.objects.get(org_id=ORG_A_ID, name="방문자 거래처"))
    assert {org: customer_view(org) for org in first} != first

    reset()

    assert {org: customer_view(org) for org in first} == first
    assert not Customer.objects.filter(name__in=["방문자 거래처", "바뀐 거래처"]).exists()
    assert_books_balance()


def test_scenario_timestamps_are_in_the_past_and_spread_over_90_days():
    started = timezone.now()
    reset()

    stamps = [order.created_at for order in SalesOrder.objects.all()]
    stamps += [movement.occurred_at for movement in StockMovement.objects.all()]
    stamps += [receipt.received_at for receipt in Receipt.objects.all()]
    assert max(stamps) <= started
    # 1.0 기능 7(D8): 지난 90일 안에서 퍼져 있고(실행 시각 기준 상대 날짜), 가장 이른 것은 90일 가까이 앞이다.
    assert min(stamps) >= started - datetime.timedelta(days=90)
    assert min(stamps) <= started - datetime.timedelta(days=85)
    assert len({stamp.date() for stamp in stamps}) >= 60
    shipped_at = [movement.occurred_at for movement in StockMovement.objects.filter(type=MovementType.SHIP)]
    assert min(shipped_at) <= started - datetime.timedelta(days=80)
    for order in SalesOrder.objects.all():
        assert order.created_at <= order.updated_at
        if order.confirmed_at:
            assert order.created_at < order.confirmed_at
        if order.shipped_at:
            assert order.confirmed_at < order.shipped_at
    # 조직마다 첫 입고가 첫 주문보다 앞서고, 최근 시나리오의 입고도 최근 주문보다 앞선다.
    for org_id in (ORG_A_ID, ORG_B_ID):
        assert min(r.received_at for r in Receipt.objects.filter(org_id=org_id)) < min(
            o.created_at for o in SalesOrder.objects.filter(org_id=org_id)
        )
        recent_start = started - datetime.timedelta(days=8)
        # 발주에 연결된 입고(2.0 I-7)는 주문보다 늦게 들어오는 것이 자연스러워 뺀다: 이 검사는 주문이 팔 재고가 먼저 있었다는 것이다.
        recent_receipts = Receipt.objects.filter(org_id=org_id, received_at__gte=recent_start, purchase_order_line__isnull=True)
        recent_orders = SalesOrder.objects.filter(org_id=org_id, created_at__gte=recent_start)
        assert max(r.received_at for r in recent_receipts) < min(o.created_at for o in recent_orders)


def test_second_run_gives_the_same_counts_and_balances_and_removes_leftovers(evidence):
    reset()
    first = fingerprint()

    # 공개 데모에서 방문자가 남길 수 있는 흔적을 만든다: 주문, 입고, 멱등 키, 상품, 바뀐 잔고와 이름.
    make_order(ORG_A_ID, [("MUG-350-CR", 1)], status="CONFIRMED")
    admin_b = Membership.objects.get(org_id=ORG_B_ID, user__username="admin-b")
    inventory_services.receive(
        admin_b.org_id, admin_b, Product.objects.get(org_id=ORG_B_ID, sku="MAT-6090-GR").id, 9, 1000
    )
    extra = Product.objects.create(org_id=ORG_A_ID, sku="EXTRA-1", name="방문자 상품")
    StockBalance.objects.create(org_id=ORG_A_ID, product=extra, on_hand=5)
    Product.objects.filter(org_id=ORG_A_ID, sku="TWL-4080-GY").update(name="바뀐 이름")
    Organization.objects.filter(pk=ORG_B_ID).update(name="바뀐 조직")
    # 방문자가 만든 공급처와 발주, 이름을 바꾸고 사용 안 함으로 돌려 둔 공급처도 지워진다.
    stock_a = Membership.objects.get(org_id=ORG_A_ID, user__username="warehouse-a")
    visitor_supplier = Supplier.objects.create(org_id=ORG_A_ID, name="방문자 공급처")
    purchasing_services.create_purchase_order(
        ORG_A_ID, stock_a, visitor_supplier.id, [(Product.objects.get(org_id=ORG_A_ID, sku="PLT-26-WH").id, 3, 100)]
    )
    Supplier.objects.filter(org_id=ORG_A_ID, name="다온패브릭(가상)").update(name="바뀐 공급처", is_active=False)
    IdempotencyRecord.objects.create(
        org_id=ORG_A_ID,
        user=User.objects.get(username="sales-a"),
        operation="orders.create",
        target_key="collection",
        key=uuid.uuid4(),
        request_hash="y" * 64,
    )
    assert fingerprint() != first

    reset()

    assert fingerprint() == first
    assert not Product.objects.filter(sku="EXTRA-1").exists()
    assert Product.objects.get(org_id=ORG_A_ID, sku="TWL-4080-GY").name == "극세사 수건 40×80 그레이"
    assert Organization.objects.get(pk=ORG_B_ID).name == "한빛유통"
    assert_books_balance()
    evidence(
        "A1",
        "reset_demo를 두 번 실행하면 방문자가 남긴 주문, 입고, 멱등 키, 상품이 지워지고 같은 건수와 잔고가 된다",
        "주문 101, 입고 72, 원장 459, 멱등 키 0, 첫 실행과 같은 번호, 상태, 잔고",
        f"주문 {SalesOrder.objects.count()}, 입고 {Receipt.objects.count()}, 원장 {StockMovement.objects.count()}, "
        f"멱등 키 {IdempotencyRecord.objects.count()}, "
        f"{'첫 실행과 같은 번호, 상태, 잔고' if fingerprint() == first else '첫 실행과 다름'}",
    )


def test_non_demo_organization_and_users_are_untouched(evidence):
    reset()
    org, user = make_outsider()
    before = outsider_snapshot(org)
    assert before["sessions"]

    reset()

    assert outsider_snapshot(org) == before
    assert User.objects.get(username="outsider").check_password("OutsiderOnly-100!")
    assert Organization.objects.count() == 3
    assert_books_balance()
    evidence(
        "A5",
        "reset_demo는 데모 조직만 바꾸고 다른 조직의 상품, 주문, 입고, 원장, 잔고, 멱등 키, 사용자, 세션은 그대로 둔다",
        "다른 조직 행 변화 0, 비밀번호와 세션 유지",
        "다른 조직 행 변화 0, 비밀번호와 세션 유지"
        if outsider_snapshot(org) == before and User.objects.get(username="outsider").check_password("OutsiderOnly-100!")
        else "다른 조직 행이 바뀜",
    )


def test_demo_passwords_are_reset_and_only_demo_sessions_are_deleted():
    call_command("seed_demo", stdout=io.StringIO())
    admin = User.objects.get(username="admin-a")
    admin.set_password("ChangedByVisitor-1!")
    admin.is_active = False
    admin.save()
    Membership.objects.filter(org_id=ORG_A_ID, user=admin).update(role=Role.WAREHOUSE, is_active=False)
    outsider = User.objects.create_user("outsider", password="OutsiderOnly-100!")
    demo_clients = []
    for username in ("sales-a", "multi", "no-org"):
        client = Client()
        client.force_login(User.objects.get(username=username))
        demo_clients.append(client)
    outsider_client = Client()
    outsider_client.force_login(outsider)
    outsider_key = outsider_client.session.session_key
    assert Session.objects.count() == 4

    output = reset()

    assert list(Session.objects.values_list("session_key", flat=True)) == [outsider_key]
    assert "Demo sessions deleted: 3." in output
    for client in demo_clients:
        assert "_auth_user_id" not in client.session
    for username in ("admin-a", "sales-a", "warehouse-a", "admin-b", "multi", "no-org"):
        assert Client().login(username=username, password=PASSWORD), username
    membership = Membership.objects.get(org_id=ORG_A_ID, user__username="admin-a")
    assert (membership.role, membership.is_active) == (Role.ADMIN, True)
    assert Client().login(username="outsider", password="OutsiderOnly-100!")


def test_refuses_without_yes_and_changes_nothing():
    reset()
    before = fingerprint()
    make_order(ORG_A_ID, [("PLT-26-WH", 1)], status="DRAFT")
    dirty = fingerprint()
    session_client = Client()
    session_client.force_login(User.objects.get(username="admin-a"))

    with pytest.raises(CommandError, match="--yes"):
        call_command("reset_demo", stdout=io.StringIO())

    assert fingerprint() == dirty != before
    assert Session.objects.count() == 1


def test_requires_demo_password(monkeypatch):
    reset()
    dirty = make_order(ORG_A_ID, [("PLT-26-WH", 1)], status="DRAFT")
    monkeypatch.setenv("DEMO_PASSWORD", "  ")

    with pytest.raises(CommandError, match="DEMO_PASSWORD"):
        reset()
    monkeypatch.delenv("DEMO_PASSWORD")
    with pytest.raises(CommandError, match="DEMO_PASSWORD"):
        reset()

    assert SalesOrder.objects.filter(pk=dirty.pk).exists()


def test_failure_in_the_scenario_rolls_the_whole_reset_back(monkeypatch):
    reset()
    dirty = make_order(ORG_A_ID, [("PLT-26-WH", 1)], status="DRAFT")
    before = fingerprint()
    # 재고보다 많이 확정하는 주문을 시나리오 끝에 더하면 확정이 409로 거절돼 명령이 실패한다.
    impossible = (*reset_demo.ORDERS["a"], ("CONFIRMED", (("PLT-26-WH", 999),), 1, 1, None, None))
    monkeypatch.setitem(reset_demo.ORDERS, "a", impossible)

    with pytest.raises(Exception, match="INSUFFICIENT_STOCK"):
        reset()

    assert fingerprint() == before
    assert SalesOrder.objects.filter(pk=dirty.pk).exists()


def deadlock(message="deadlock detected"):
    """Django가 감싸는 모양 그대로의 오류: django.db.OperationalError, 원인은 psycopg의 DeadlockDetected(40P01)."""
    error = OperationalError(message)
    error.__cause__ = psycopg.errors.DeadlockDetected(message)
    return error


def fail_first_attempts(monkeypatch, failures, error):
    """reset_demo의 한 시도를 처음 failures번 오류로 끝낸다. 시도마다 진짜 삭제를 하고 난 뒤라 되돌림도 확인된다."""
    sleeps = []
    attempts = []
    original = reset_demo.Command.reset

    def flaky(self, password):
        attempts.append(1)
        result = original(self, password)
        if len(attempts) <= failures:
            raise error
        return result

    monkeypatch.setattr(reset_demo.Command, "reset", flaky)
    monkeypatch.setattr(reset_demo.time, "sleep", sleeps.append)
    return attempts, sleeps


def test_deadlock_retries_the_whole_reset_and_ends_in_the_fixed_scenario(monkeypatch):
    reset()
    expected = fingerprint()
    make_order(ORG_A_ID, [("MUG-350-CR", 1)], status="CONFIRMED")
    attempts, sleeps = fail_first_attempts(monkeypatch, 2, deadlock())

    errors = io.StringIO()
    call_command("reset_demo", "--yes", stdout=io.StringIO(), stderr=errors)

    assert len(attempts) == 3
    assert sleeps == [1.0, 2.0]
    assert "retrying (1/3)" in errors.getvalue() and "retrying (2/3)" in errors.getvalue()
    assert fingerprint() == expected
    assert_books_balance()


def test_deadlock_gives_up_after_the_last_attempt(monkeypatch):
    reset()
    dirty = make_order(ORG_A_ID, [("MUG-350-CR", 1)], status="CONFIRMED")
    attempts, sleeps = fail_first_attempts(monkeypatch, 99, deadlock())

    with pytest.raises(OperationalError, match="deadlock"):
        reset()

    assert len(attempts) == reset_demo.MAX_ATTEMPTS
    assert len(sleeps) == reset_demo.MAX_ATTEMPTS - 1
    # 끊긴 시도는 모두 되돌아가 방문자의 주문이 그대로 있다.
    assert SalesOrder.objects.filter(pk=dirty.pk).exists()


def test_other_database_errors_are_not_retried(monkeypatch):
    reset()
    attempts, sleeps = fail_first_attempts(monkeypatch, 99, OperationalError("connection lost"))

    with pytest.raises(OperationalError, match="connection lost"):
        reset()

    assert len(attempts) == 1
    assert sleeps == []


def test_reset_keeps_demo_accounts_free_of_the_password_change_flag(evidence):
    # 방문자가 데모 관리자로 비밀번호를 재설정해 두면 그 계정은 must_change_password가 켜진 채 비밀번호가 바뀐다.
    # reset_demo는 둘 다 되돌려야 공개 데모 로그인 흐름이 그대로다(1.0 기능 5).
    call_command("seed_demo", stdout=io.StringIO())
    User.objects.filter(username__in=["sales-a", "admin-a", "multi"]).update(must_change_password=True)
    visitor_session = Client()
    visitor_session.force_login(User.objects.get(username="sales-a"))

    reset()

    flags = dict(User.objects.filter(username__in=reset_demo.DEMO_ACCOUNTS).values_list("username", "must_change_password"))
    assert set(flags.values()) == {False}
    assert "_auth_user_id" not in visitor_session.session
    client = Client(enforce_csrf_checks=True)
    token = client.get("/api/v1/auth/csrf/").json()["csrf_token"]
    response = client.post(
        "/api/v1/auth/login/",
        {"username": "sales-a", "password": PASSWORD},
        content_type="application/json",
        headers={"X-CSRFToken": token, "Origin": "http://testserver"},
    )
    assert response.status_code == 200 and response.json()["must_change_password"] is False
    evidence(
        "A15",
        "reset_demo는 데모 계정의 must_change_password를 꺼 두어 공개 데모 로그인이 임시 비밀번호 흐름으로 바뀌지 않는다",
        "데모 계정 6개 모두 꺼짐, 열려 있던 세션 삭제, 로그인 200 must_change_password false",
        "데모 계정 {}개 모두 {}, 열려 있던 세션 삭제, 로그인 {} must_change_password {}".format(
            len(flags),
            "꺼짐" if set(flags.values()) == {False} else "켜진 계정 있음",
            response.status_code,
            str(response.json()["must_change_password"]).lower(),
        ),
    )


def test_reset_removes_members_visitors_added_but_keeps_accounts_of_other_organizations():
    call_command("seed_demo", stdout=io.StringIO())
    visitor = User.objects.create_user("visitor.added", password="VisitorOnly-100!", first_name="방문자")
    Membership.objects.create(org_id=ORG_A_ID, user=visitor, role=Role.SALES)
    shared = User.objects.create_user("visitor.shared", password="VisitorOnly-100!")
    Membership.objects.create(org_id=ORG_A_ID, user=shared, role=Role.SALES)
    other_org = Organization.objects.create(name="데모가 아닌 회사")
    Membership.objects.create(org=other_org, user=shared, role=Role.ADMIN)
    bystander = User.objects.create_user("bystander", password="OutsiderOnly-100!")
    Membership.objects.create(org=other_org, user=bystander, role=Role.SALES)
    visitor_client = Client()
    visitor_client.force_login(visitor)

    reset()

    assert not User.objects.filter(username="visitor.added").exists()
    assert "_auth_user_id" not in visitor_client.session
    # 다른 조직에도 속한 사용자는 계정을 남기고 데모 조직 소속만 지운다. 다른 조직의 구성원은 건드리지 않는다.
    assert User.objects.filter(username="visitor.shared").exists()
    assert not Membership.objects.filter(org_id=ORG_A_ID, user=shared).exists()
    assert Membership.objects.filter(org=other_org, user=shared, role=Role.ADMIN).exists()
    assert Membership.objects.filter(org=other_org, user=bystander).exists()
    assert set(Membership.objects.filter(org_id=ORG_A_ID).values_list("user__username", flat=True)) == {
        "admin-a", "sales-a", "warehouse-a", "multi"
    }


# ---------- 단가(1.0 기능 7, Eng Review 2 D8) ----------


def test_every_shipment_and_receipt_has_a_price_and_only_one_draft_line_has_none():
    reset()

    # 모든 입고에 매입 단가가 있고, 확정 이상의 주문은 모든 품목에 판매 단가가 있다(확정이 단가를 요구하므로).
    assert not Receipt.objects.filter(unit_cost__isnull=True).exists()
    assert not OrderLine.objects.exclude(order__status="DRAFT").filter(unit_price__isnull=True).exists()
    # 방문자가 확정 때 「단가를 입력하세요.」를 볼 수 있도록 가장 늦은 초안 하나만 단가 없이 둔다.
    unpriced = list(OrderLine.objects.filter(unit_price__isnull=True).select_related("order", "product"))
    assert [(str(line.order.org_id), line.order.status, line.product.sku) for line in unpriced] == [(ORG_A_ID, "DRAFT", "PLT-26-WH")]
    # 금액은 출고한 품목의 수량 x 단가이고 모두 정수 원이다. 이력의 협의가는 기본 판매가에서 200원 안에서만 벗어난다.
    for line in OrderLine.objects.filter(order__status="SHIPPED").select_related("product"):
        assert abs(line.unit_price - reset_demo.DEMO_PRICES[line.product.sku][0]) <= 200
    # 상품의 기본 판매가는 seed_demo 값이다.
    for product in Product.objects.all():
        assert product.default_price == reset_demo.DEMO_PRICES[product.sku][0]
        # 기본 매입가도 시드 값이고 판매가보다 낮다(데모의 매입이 판매가보다 비싸게 보이지 않게).
        assert product.default_cost == reset_demo.DEMO_PRICES[product.sku][1] < product.default_price


def test_history_nets_to_zero_per_product_so_the_end_balances_stay_the_fixed_ones():
    started = timezone.now()
    reset()
    recent_start = started - datetime.timedelta(hours=reset_demo.HISTORY_LAST_HOURS - 20)
    for org_id in (ORG_A_ID, ORG_B_ID):
        for balance in StockBalance.objects.filter(org_id=org_id).select_related("product"):
            received = sum(
                r.quantity for r in Receipt.objects.filter(org_id=org_id, product=balance.product, received_at__lt=recent_start)
            )
            shipped = -sum(
                m.on_hand_delta
                for m in StockMovement.objects.filter(
                    org_id=org_id, product=balance.product, type=MovementType.SHIP, occurred_at__lt=recent_start
                )
            )
            assert received == shipped and received > 0, (org_id, balance.product.sku)
    # 재고 없는 상품(RUG, MAT)도 이력이 있고 끝난 뒤 0이다.
    assert balances_of(ORG_A_ID)["RUG-120-NV"] == (0, 0)
    assert balances_of(ORG_B_ID)["MAT-6090-GR"] == (0, 0)


def test_reset_restores_the_default_prices_a_visitor_changed():
    reset()
    Product.objects.filter(org_id=ORG_A_ID, sku="TWL-4080-GY").update(default_price=1)
    Product.objects.filter(org_id=ORG_A_ID, sku="MUG-350-CR").update(default_price=None)

    reset()

    assert Product.objects.get(org_id=ORG_A_ID, sku="TWL-4080-GY").default_price == 8900
    assert Product.objects.get(org_id=ORG_A_ID, sku="MUG-350-CR").default_price == 7500


def test_reset_restores_the_default_costs_a_visitor_changed():
    reset()
    Product.objects.filter(org_id=ORG_A_ID, sku="TWL-4080-GY").update(default_cost=1)
    Product.objects.filter(org_id=ORG_A_ID, sku="MUG-350-CR").update(default_cost=None)

    reset()

    assert Product.objects.get(org_id=ORG_A_ID, sku="TWL-4080-GY").default_cost == 5600
    assert Product.objects.get(org_id=ORG_A_ID, sku="MUG-350-CR").default_cost == 4700


def test_reset_restores_the_safety_stocks_a_visitor_changed(evidence):
    reset()
    Product.objects.filter(org_id=ORG_A_ID, sku="MUG-350-CR").update(safety_stock=0)
    Product.objects.filter(org_id=ORG_A_ID, sku="TWL-4080-GY").update(safety_stock=9999)
    Product.objects.filter(org_id=ORG_B_ID, sku="MAT-6090-GR").update(safety_stock=1)

    reset()

    seeded = {
        (org_id, product.sku): product.safety_stock
        for org_id in (ORG_A_ID, ORG_B_ID)
        for product in Product.objects.filter(org_id=org_id)
    }
    for key, org_id in (("a", ORG_A_ID), ("b", ORG_B_ID)):
        for sku, _ in reset_demo.DEMO_PRODUCTS[key]:
            assert seeded[(org_id, sku)] == reset_demo.DEMO_SAFETY_STOCK[key].get(sku, 0)
    evidence(
        "I2h",
        "reset_demo는 방문자가 바꾼 안전재고를 시드 값으로 되돌린다",
        "MUG-350-CR 50, TWL-4080-GY 50, MAT-6090-GR(b) 10",
        f"MUG-350-CR {seeded[(ORG_A_ID, 'MUG-350-CR')]}, TWL-4080-GY {seeded[(ORG_A_ID, 'TWL-4080-GY')]}, "
        f"MAT-6090-GR(b) {seeded[(ORG_B_ID, 'MAT-6090-GR')]}",
    )


def test_the_demo_scenario_ends_with_low_stock_rows_to_show():
    """시나리오가 끝난 잔고에서 재고 부족 영역과 S03의 [부족] 토글이 비지 않는다(판매 불가 RUG, MAT는 부족 영역이 아니라 판매 불가 영역이 맡는다)."""
    from dashboard import services as dashboard_services

    reset()

    low_a = dashboard_services.low_stock(ORG_A_ID)
    low_b = dashboard_services.low_stock(ORG_B_ID)
    assert [(row["product"]["sku"], row["available"], row["safety_stock"]) for row in low_a["rows"]] == [
        ("BSK-RTN-M", 2, 5),
        ("MUG-350-CR", 45, 50),
    ]
    assert [(row["product"]["sku"], row["available"], row["safety_stock"]) for row in low_b["rows"]] == [("TWL-4080-GY", 30, 40)]
    flagged = {
        balance.product.sku
        for balance in StockBalance.objects.filter(org_id=ORG_A_ID, product__safety_stock__gt=0).select_related("product")
        if balance.on_hand - balance.reserved < balance.product.safety_stock
    }
    assert flagged == {"BSK-RTN-M", "MUG-350-CR", "RUG-120-NV"}


def test_seed_demo_fills_only_missing_default_prices_and_makes_no_transactions():
    call_command("seed_demo", stdout=io.StringIO())
    Product.objects.filter(org_id=ORG_A_ID, sku="TWL-4080-GY").update(default_price=None, default_cost=None)
    Product.objects.filter(org_id=ORG_A_ID, sku="MUG-350-CR").update(default_price=123, default_cost=77)

    call_command("seed_demo", stdout=io.StringIO())

    # 비어 있던 값만 채우고, 방문자나 관리자가 고친 값은 그대로 둔다. 거래는 만들지 않는다(A7의 기대 잔고가 그대로다).
    assert Product.objects.get(org_id=ORG_A_ID, sku="TWL-4080-GY").default_price == 8900
    assert Product.objects.get(org_id=ORG_A_ID, sku="MUG-350-CR").default_price == 123
    assert Product.objects.get(org_id=ORG_A_ID, sku="TWL-4080-GY").default_cost == 5600
    assert Product.objects.get(org_id=ORG_A_ID, sku="MUG-350-CR").default_cost == 77
    assert not Receipt.objects.exists() and not StockMovement.objects.exists() and not SalesOrder.objects.exists()


def test_reset_succeeds_and_restores_a_product_a_visitor_switched_off():
    """방문자가 데모 상품을 사용 안 함으로 바꿔 둬도(재고 없는 RUG, MAT 포함) 초기화가 PRODUCT_INACTIVE로 막히지 않고 사용으로 되돌린다."""
    reset()
    Product.objects.filter(org_id=ORG_A_ID, sku__in=["RUG-120-NV", "TWL-4080-GY"]).update(is_active=False)
    Product.objects.filter(org_id=ORG_B_ID, sku="MAT-6090-GR").update(is_active=False)

    reset()

    assert not Product.objects.filter(is_active=False, org_id__in=[ORG_A_ID, ORG_B_ID]).exists()
    for org_id in BALANCES:
        assert balances_of(org_id) == BALANCES[org_id]
    assert_books_balance()


def test_scenario_has_a_partially_shipped_order_and_a_closed_one_made_by_the_real_services():
    """2.0 I-4: 일부 출고 주문(남은 예약이 있다)과 잔량 취소로 종결한 주문(잔량 0 품목에는 RELEASE가 없다)이 조직 a에 있고 장부가 맞다."""
    reset()

    partial = SalesOrder.objects.get(org_id=ORG_A_ID, status="PARTIALLY_SHIPPED")
    closed = SalesOrder.objects.get(org_id=ORG_A_ID, status="CLOSED")
    assert not SalesOrder.objects.filter(org_id=ORG_B_ID, status__in=["PARTIALLY_SHIPPED", "CLOSED"]).exists()
    by_sku = lambda order: {  # noqa: E731
        line.product.sku: (line.quantity, line.shipped_quantity)
        for line in OrderLine.objects.filter(order=order).select_related("product")
    }
    assert by_sku(partial) == {"TWL-4080-GY": (20, 12), "PLW-5070-BG": (10, 0)}
    assert by_sku(closed) == {"PLT-26-WH": (10, 10), "PLW-5070-BG": (8, 3)}
    assert partial.shipped_at is None and partial.closed_at is None and partial.version == 3
    assert closed.shipped_at is None and closed.closed_at is not None and closed.closed_by_user_id and closed.version == 5  # 종결 뒤 반품 하나가 version을 올렸다(3 확정 -> 출고 -> 잔량 취소 -> 반품)
    # 잔량이 있는 품목에만 RELEASE가 있고 그 수량은 잔량(8 - 3)이다.
    releases = StockMovement.objects.filter(type=MovementType.RELEASE, order_line__order=closed)
    assert [(m.order_line.product.sku, m.reserved_delta) for m in releases] == [("PLW-5070-BG", -5)]
    assert not StockMovement.objects.filter(type=MovementType.RELEASE, order_line__order=partial).exists()
    # 번호는 서비스가 시각 순서로 붙였다(출고 건 둘, 일부 출고 주문의 출고 건이 먼저).
    shipments = list(Shipment.objects.filter(order__in=[partial, closed]).order_by("shipped_at"))
    assert [shipment.order_id for shipment in shipments] == [partial.id, closed.id]
    assert_books_balance()


def test_scenario_has_suppliers_and_purchase_orders_made_by_the_real_services(evidence):
    """2.0 I-6: 공급처와 발주(초안, 발주됨, 취소됨)가 서비스로 만들어지고 번호, 시각, 합계가 맞으며 재고는 건드리지 않는다."""
    reset()

    for org_id in (ORG_A_ID, ORG_B_ID):
        assert Supplier.objects.filter(org_id=org_id).count() == SUPPLIER_COUNTS[org_id]
        statuses = PurchaseOrder.objects.filter(org_id=org_id).values_list("status").annotate(count=Count("id"))
        assert dict(statuses) == PURCHASE_ORDER_COUNTS[org_id]
    assert Supplier.objects.filter(org_id=ORG_A_ID, is_active=False).values_list("name", flat=True).get() == "제일포장(가상)"

    orders = list(PurchaseOrder.objects.filter(org_id=ORG_A_ID).order_by("created_at"))
    assert [po.po_no for po in orders] == expected_numbers("PO", [po.created_at for po in orders])
    cancelled = next(po for po in orders if po.status == "CANCELLED")
    assert cancelled.created_at < cancelled.ordered_at < cancelled.cancelled_at < timezone.now()
    assert cancelled.version == 3 and cancelled.cancelled_by_user.username == "warehouse-a"
    assert all(po.created_at < timezone.now() for po in PurchaseOrder.objects.all())
    # 초안, 발주됨, 취소됨 발주는 재고를 예약하거나 늘리지 않는다: 잔고가 늘어난 곳은 아래 부분 입고 발주의 연결 입고뿐이다(BALANCES).
    assert {org_id: balances_of(org_id) for org_id in BALANCES} == BALANCES
    assert_books_balance()
    evidence(
        "I6o",
        "reset_demo가 공급처와 발주(초안, 발주됨, 취소됨, 일부 입고)를 서비스로 만들고 번호와 시각 순서가 맞다",
        "공급처 8곳, 발주 8건(발주됨 2, 일부 입고 1, 승인 대기 2, 취소됨 1, 초안 2), 잔고는 고정 시나리오와 같음",
        f"공급처 {Supplier.objects.count()}곳, 발주 {PurchaseOrder.objects.count()}건"
        f"(발주됨 {PurchaseOrder.objects.filter(status='ORDERED').count()}, 일부 입고 {PurchaseOrder.objects.filter(status='PARTIALLY_RECEIVED').count()}, "
        f"승인 대기 {PurchaseOrder.objects.filter(status='PENDING_APPROVAL').count()}, "
        f"취소됨 {PurchaseOrder.objects.filter(status='CANCELLED').count()}, 초안 {PurchaseOrder.objects.filter(status='DRAFT').count()}), "
        f"잔고는 고정 시나리오와 {'같음' if {org_id: balances_of(org_id) for org_id in BALANCES} == BALANCES else '다름'}",
    )


def test_scenario_has_pending_approval_requests_over_the_restored_threshold_and_they_wait_for_the_admin(evidence):
    """2.0 I-8: 방문자가 바꿔 둔 승인 기준 금액을 시드 값(5,000,000원)으로 되돌리고, 그 기준을 넘는 승인 대기 발주가 실제 submit 서비스로 만들어진다."""
    Organization.objects.filter(id=ORG_A_ID).update(purchase_approval_threshold=1)
    Organization.objects.filter(id=ORG_B_ID).update(purchase_approval_threshold=None)
    reset()

    assert {str(org_id): value for org_id, value in Organization.objects.filter(id__in=(ORG_A_ID, ORG_B_ID)).values_list("id", "purchase_approval_threshold")} == {
        ORG_A_ID: APPROVAL_THRESHOLD,
        ORG_B_ID: APPROVAL_THRESHOLD,
    }
    pending = list(PurchaseOrder.objects.filter(status="PENDING_APPROVAL").select_related("submitted_by_user").order_by("org_id"))
    assert len(pending) == 2
    for po in pending:
        total = sum(line.quantity * line.unit_cost for line in po.lines.all())
        assert total > APPROVAL_THRESHOLD
        assert (po.requires_approval, po.approval_threshold, po.version) == (True, APPROVAL_THRESHOLD, 2)
        assert po.created_at < po.submitted_at < timezone.now()
        assert po.ordered_at is None and po.approved_at is None and po.rejected_at is None
    assert [(str(po.org_id), po.submitted_by_user.username) for po in pending] == [(str(ORG_A_ID), "warehouse-a"), (str(ORG_B_ID), "multi")]
    # 승인 대기 발주는 확정된 것이 아니라 입고도 재고도 건드리지 않는다. 확정된 발주(기준 이하)는 승인 없이 바로 확정됐다.
    assert all(po.requires_approval is False and po.approved_at is None for po in PurchaseOrder.objects.filter(status__in=("ORDERED", "PARTIALLY_RECEIVED", "CANCELLED")))
    assert_books_balance()
    evidence(
        "I8o",
        "reset_demo가 방문자가 바꾼 승인 기준을 5,000,000원으로 되돌리고 기준을 넘는 승인 대기 발주를 조직마다 한 건씩 서비스로 만든다",
        "기준 5,000,000원 · 5,000,000원, 승인 대기 2건(합계가 기준 초과)",
        f"기준 {' · '.join(f'{v:,}원' for _, v in sorted(Organization.objects.filter(id__in=(ORG_A_ID, ORG_B_ID)).values_list('id', 'purchase_approval_threshold')))}, "
        f"승인 대기 {len(pending)}건(합계가 기준 {'초과' if all(sum(l.quantity * l.unit_cost for l in po.lines.all()) > APPROVAL_THRESHOLD for po in pending) else '이하'})",
    )


def test_scenario_has_a_partially_received_purchase_order_made_by_linked_receipts(evidence):
    """2.0 I-7: 부분 입고된 발주가 연결 입고로 만들어지고 입고 누계, 상태, 연결된 입고가 원장과 맞는다."""
    reset()

    po = PurchaseOrder.objects.get(org_id=ORG_A_ID, status="PARTIALLY_RECEIVED")
    assert po.supplier.name == "다온패브릭(가상)" and po.version == 4  # 작성 1, 확정 2, 입고 둘 3, 4
    lines = {line.product.sku: line for line in po.lines.select_related("product")}
    assert {sku: (line.quantity, line.received_quantity) for sku, line in lines.items()} == {
        "PLW-5070-BG": (50, 50),
        "TWL-4080-GY": (100, 40),
    }
    linked = list(Receipt.objects.filter(purchase_order_line__purchase_order=po).order_by("received_at"))
    assert [(r.product.sku, r.quantity, r.unit_cost) for r in linked] == [
        ("PLW-5070-BG", 50, reset_demo.DEMO_PRICES["PLW-5070-BG"][1]),
        ("TWL-4080-GY", 40, reset_demo.DEMO_PRICES["TWL-4080-GY"][1]),
    ]
    assert po.ordered_at < linked[0].received_at < linked[1].received_at == po.updated_at
    assert Receipt.objects.exclude(purchase_order_line=None).count() == 2
    receipts = list(Receipt.objects.filter(org_id=ORG_A_ID).order_by("received_at", "receipt_no"))
    assert [r.receipt_no for r in receipts] == expected_numbers("RC", [r.received_at for r in receipts])
    assert_books_balance()
    evidence(
        "I7j",
        "reset_demo가 부분 입고된 발주(PLW 전부, TWL 100개 중 40개)를 연결 입고로 만들고 입고 누계, 상태, 원장이 맞는다",
        "일부 입고 v4, PLW 50/50, TWL 40/100, 연결된 입고 2건",
        f"일부 입고 v{po.version}, PLW {lines['PLW-5070-BG'].received_quantity}/{lines['PLW-5070-BG'].quantity}, "
        f"TWL {lines['TWL-4080-GY'].received_quantity}/{lines['TWL-4080-GY'].quantity}, 연결된 입고 {len(linked)}건",
    )
