"""주문 읽기 테스트용 ORM 직접 생성 보조 함수. 서비스 코드를 거치지 않고 상태 CHECK에 맞는 행을 만든다."""

import datetime
import uuid

from catalog.models import Product
from django.db import connection
from django.db.models import Sum
from django.utils import timezone

from config.numbering import next_sequence_no
from inventory.models import MovementType, Receipt, StockBalance, StockMovement
from inventory.services import next_receipt_no
from organizations.models import Membership, Role
from purchasing.models import PurchaseOrder, PurchaseOrderLine
from sales.models import OrderLine, OrderReturn, OrderReturnLine, OrderStatus, SalesOrder, Shipment, ShipmentLine

T_ORDER = datetime.datetime(2026, 12, 2, 9, 0, 0, tzinfo=datetime.timezone.utc)


def direct_receipt_no(org_id, at=None):
    """ORM으로 입고를 직접 만드는 테스트가 쓰는 다음 입고 번호(서비스와 같은 규칙, 잠금 없음)."""
    return next_receipt_no(org_id, at or timezone.now())


def make_order(
    org_id,
    lines,
    status="DRAFT",
    order_no=None,
    user=None,
    updated_at=None,
    created_at=T_ORDER,
    version=1,
    ledger=True,
    order_id=None,
    cancel_note=None,
    customer=None,
    unit_price=1000,
    shipments=True,
    external_order_no=None,
    shipped=None,
    close_note=None,
):
    """주문과 품목을 만든다.

    lines는 (sku, quantity) 목록이고 이 순서가 position 1..n이다. user는 User이고 없으면 조직의 ADMIN 멤버다
    (SHIPPED의 출고자). CONFIRMED는 확정 시각과 품목별 RESERVE 행, SHIPPED는 거기에 출고 시각과 품목별 SHIP 행을
    만들고, CANCELLED는 RESERVE에 품목별 RELEASE 행을 더하고 취소 시각(확정 20분 뒤)과 취소한 사용자(user)를 채운다.
    customer는 주문에 붙일 Customer(없으면 거래처 없음), external_order_no는 주문에 붙일 원본 주문번호(없으면 없음, 2.0 기능 5)다. unit_price는 모든 품목의 판매 단가(1.0 기능 7)이고 기본은 1,000원이다(None이면 단가 없음).
    lines의 항목이 (sku, quantity, unit_price) 세 값이면 그 품목만 그 단가다. ledger=True이면 원장이 말하는 순변화를 잔고에도 반영한다(CHECK를 지키도록 on_hand가 모자라면 올린다).
    정확한 잔고가 필요한 테스트는 호출 뒤에 직접 맞춘다. order_id를 주면 그 UUID가 주문 id다(id 순서를 정해야 할 때).
    PARTIALLY_SHIPPED와 CLOSED(2.0 I-4)는 shipped({sku: 이미 출고한 수량})가 필요하다: 출고 건 한 개(출고 시각은 확정 20분 뒤)에 shipped가 있는 품목마다 출고 품목,
    shipped_quantity, SHIP 원장 행을 만들고 shipped_at, shipped_by_user는 비워 둔다. CLOSED는 거기에 잔량이 있는 품목마다 잔량만큼 RELEASE 행(잔량 0인 품목은 없음)을 더하고
    종결 시각(확정 30분 뒤), 종결한 사용자(user), 사유 메모(close_note)를 채운다. 어느 쪽이든 shipped에 없는 품목은 출고 0이고 잔량이 하나는 있어야 한다.
    SHIPPED는 출고 건 한 개(번호는 서비스와 같은 규칙, 출고 시각의 UTC 연도), 품목마다 출고 품목 한 행, shipped_quantity = 수량,
    SHIP 원장 행의 shipment를 함께 만든다. shipments=False이면 출고 건 도입 전(백필 전)의 모양으로 만든다: SHIPPED여도 출고 건이 없고
    shipped_quantity는 0이며 SHIP 행의 shipment는 비어 있다.
    """
    status = OrderStatus(status)
    if user is None:
        user = Membership.objects.filter(org_id=org_id, role=Role.ADMIN, is_active=True).first().user
    updated_at = updated_at or created_at
    confirmed_at = created_at + datetime.timedelta(minutes=10) if status != OrderStatus.DRAFT else None
    shipped_at = created_at + datetime.timedelta(minutes=20) if status == OrderStatus.SHIPPED else None
    partial = status in (OrderStatus.PARTIALLY_SHIPPED, OrderStatus.CLOSED)
    first_shipped_at = created_at + datetime.timedelta(minutes=20)
    closed_at = created_at + datetime.timedelta(minutes=30) if status == OrderStatus.CLOSED else None
    shipped = shipped or {}
    if partial and not any(shipped.get(sku) for sku, *_ in lines):
        raise ValueError("PARTIALLY_SHIPPED, CLOSED needs shipped quantities")
    cancelled_at = created_at + datetime.timedelta(minutes=20) if status == OrderStatus.CANCELLED else None
    extra = {"id": order_id} if order_id is not None else {}
    order = SalesOrder.objects.create(
        **extra,
        org_id=org_id,
        order_no=order_no or f"SO-TEST-{uuid.uuid4().hex[:12].upper()}",
        status=status,
        version=version,
        created_at=created_at,
        updated_at=updated_at,
        confirmed_at=confirmed_at,
        shipped_at=shipped_at,
        shipped_by_user=user if status == OrderStatus.SHIPPED else None,
        cancelled_at=cancelled_at,
        cancelled_by_user=user if status == OrderStatus.CANCELLED else None,
        cancel_note=cancel_note if status == OrderStatus.CANCELLED else None,
        closed_at=closed_at,
        closed_by_user=user if status == OrderStatus.CLOSED else None,
        close_note=close_note if status == OrderStatus.CLOSED else None,
        customer=customer,
        external_order_no=external_order_no,
    )
    shipment = None
    if (status == OrderStatus.SHIPPED or partial) and shipments:
        shipment = Shipment.objects.create(
            org_id=org_id,
            shipment_no=next_sequence_no(Shipment, "shipment_no", "SH", org_id, shipped_at or first_shipped_at),
            order=order,
            shipped_at=shipped_at or first_shipped_at,
            shipped_by_user=user,
        )
    for position, (sku, quantity, *own_price) in enumerate(lines, start=1):
        product = Product.objects.get(org_id=org_id, sku=sku)
        line = OrderLine.objects.create(
            org_id=org_id,
            order=order,
            product=product,
            quantity=quantity,
            position=position,
            unit_price=own_price[0] if own_price else unit_price,
            shipped_quantity=(shipped.get(sku, 0) if partial else quantity) if shipment is not None else 0,
        )
        out = line.shipped_quantity
        if shipment is not None and out:
            ShipmentLine.objects.create(org_id=org_id, shipment=shipment, order_line=line, quantity=out)
        if status == OrderStatus.DRAFT or not ledger:
            continue
        add_movement(order, line, MovementType.RESERVE, 0, quantity, user, confirmed_at)
        balance = StockBalance.objects.get(org_id=org_id, product=product)
        balance.reserved += quantity
        balance.on_hand = max(balance.on_hand, balance.reserved)
        if status == OrderStatus.SHIPPED:
            add_movement(order, line, MovementType.SHIP, -quantity, -quantity, user, shipped_at, shipment=shipment)
            balance.reserved -= quantity
            balance.on_hand = max(balance.on_hand - quantity, balance.reserved)
        if partial:
            if out:
                add_movement(order, line, MovementType.SHIP, -out, -out, user, first_shipped_at, shipment=shipment)
                balance.reserved -= out
                balance.on_hand = max(balance.on_hand - out, balance.reserved)
            if status == OrderStatus.CLOSED and quantity > out:
                add_movement(order, line, MovementType.RELEASE, 0, out - quantity, user, closed_at)
                balance.reserved -= quantity - out
        if status == OrderStatus.CANCELLED:
            add_movement(order, line, MovementType.RELEASE, 0, -quantity, user, cancelled_at)
            balance.reserved -= quantity
        balance.save(update_fields=["on_hand", "reserved"])
    return order


def make_return(order, returned, reason="CHANGE_OF_MIND", note=None, user=None, at=None):
    """출고된 주문의 반품 한 건을 ORM으로 직접 만든다(서비스 없이). returned는 {sku: 수량}이다.

    반품 건(번호는 서비스와 같은 규칙), 반품 품목, RETURN 원장 행, 품목의 returned_quantity와 잔고 on_hand를 함께 올린다. 주문 상태와 version은 건드리지 않는다.
    at이 없으면 주문의 갱신 시각 1시간 뒤다.
    """
    if user is None:
        user = Membership.objects.filter(org_id=order.org_id, role=Role.ADMIN, is_active=True).first().user
    at = at or order.updated_at + datetime.timedelta(hours=1)
    order_return = OrderReturn.objects.create(
        org_id=order.org_id,
        return_no=next_sequence_no(OrderReturn, "return_no", "RT", order.org_id, at),
        order=order,
        reason=reason,
        note=note,
        created_by_user=user,
        created_at=at,
    )
    for sku, quantity in returned.items():
        line = OrderLine.objects.get(order=order, product__sku=sku)
        OrderReturnLine.objects.create(org_id=order.org_id, order_return=order_return, order_line=line, quantity=quantity)
        StockMovement.objects.create(
            org_id=order.org_id,
            product_id=line.product_id,
            type=MovementType.RETURN,
            on_hand_delta=quantity,
            reserved_delta=0,
            actor_user=user,
            occurred_at=at,
            order_line=line,
            return_record=order_return,
        )
        OrderLine.objects.filter(id=line.id).update(returned_quantity=line.returned_quantity + quantity)
        balance = StockBalance.objects.get(org_id=order.org_id, product_id=line.product_id)
        balance.on_hand += quantity
        balance.save(update_fields=["on_hand"])
    return order_return


def ledger_has_return_column():
    """원장 표에 return_record_id 열이 있는가. 마이그레이션 시험이 inventory 0011 아래로 내려가 옛 스키마에서 행을 만들 때 false다."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT 1 FROM information_schema.columns WHERE table_name = 'inventory_stockmovement' AND column_name = 'return_record_id'"
        )
        return cursor.fetchone() is not None


def add_movement(order, line, movement_type, on_hand_delta, reserved_delta, user, occurred_at, shipment=None):
    if not ledger_has_return_column():
        # 옛 스키마(inventory 0011 아래)에서는 ORM이 모르는 열을 읽고 쓰지 않도록 그때의 열만 SQL로 넣는다(2.0 I-5 마이그레이션 시험).
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO inventory_stockmovement (id, org_id, product_id, type, on_hand_delta, reserved_delta, actor_user_id, occurred_at, "
                "order_line_id, shipment_id) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                [uuid.uuid4(), order.org_id, line.product_id, movement_type, on_hand_delta, reserved_delta, user.id, occurred_at, line.id,
                 shipment.id if shipment else None],
            )
        return None
    return StockMovement.objects.create(
        org_id=order.org_id,
        product_id=line.product_id,
        type=movement_type,
        on_hand_delta=on_hand_delta,
        reserved_delta=reserved_delta,
        actor_user=user,
        occurred_at=occurred_at,
        order_line=line,
        shipment=shipment,
    )


def assert_books_balance(org_id=None):
    """재고 쓰기 시나리오의 끝에서 부르는 원장 불변식(2.0 계획 E2-26). org_id가 없으면 모든 조직을 본다.

    1. 상품마다 잔고 on_hand, reserved = 원장 변화량 합계.
    2. 주문 품목마다 RESERVE는 DRAFT가 아니면 정확히 1행(DRAFT는 0행)이고 RESERVE = SHIP + RELEASE + 남은 예약이다.
       남은 예약은 CONFIRMED, PARTIALLY_SHIPPED에서 quantity - shipped_quantity, 그 밖의 상태는 0이다.
    3. shipped_quantity = SHIP 합계 = 그 품목의 출고 품목 수량 합계이고, SHIPPED 주문은 모든 품목이 전량 출고돼 있다.
    4. RETURN 합계는 SHIP 합계를 넘지 않고 returned_quantity = RETURN 합계 = 그 품목의 반품 품목 수량 합계다. 반품 건마다 RETURN 원장 합계 = 반품 품목 수량이고
       반품 품목은 반품 건과 같은 주문의 품목이다. RETURN 행은 반품 건이 있고 예약을 바꾸지 않는다.
    5. SHIP 원장 행은 출고 건이 있고, (품목, 출고 건)마다 출고 품목 수량 = SHIP -on_hand_delta 합계이며 출고 품목은 출고 건과 같은 주문의 품목이다.
    6. 출고 건은 출고 품목이 하나 이상 있다.
    7. 발주 품목마다 입고 누계(received_quantity) = 그 품목에 연결된 입고 수량 합계 = 연결된 입고의 원장 입고 합계이고 발주 수량을 넘지 않는다(2.0 I-7).
       발주 상태가 그 합과 맞는다: DRAFT, ORDERED, CANCELLED는 모든 품목의 입고 누계가 0, PARTIALLY_RECEIVED는 일부만 입고(0보다 큰 품목이 있고 다 찬 것은 아닌 발주),
       RECEIVED는 모든 품목이 다 찼고, CLOSED는 입고가 하나 이상 있고 다 찬 것은 아니다. 연결된 입고는 발주 품목과 같은 상품이다.
    """
    scope = {} if org_id is None else {"org_id": org_id}
    for balance in StockBalance.objects.filter(**scope):
        total = StockMovement.objects.filter(org_id=balance.org_id, product_id=balance.product_id).aggregate(
            on_hand=Sum("on_hand_delta"), reserved=Sum("reserved_delta")
        )
        assert (balance.on_hand, balance.reserved) == (total["on_hand"] or 0, total["reserved"] or 0), balance

    for line in OrderLine.objects.filter(**scope).select_related("order"):
        rows = StockMovement.objects.filter(order_line=line)

        def total(movement_type, column):
            return rows.filter(type=movement_type).aggregate(total=Sum(column))["total"] or 0

        reserve_rows = rows.filter(type=MovementType.RESERVE).count()
        reserved = total(MovementType.RESERVE, "reserved_delta")
        shipped = -total(MovementType.SHIP, "on_hand_delta")
        released = -total(MovementType.RELEASE, "reserved_delta")
        returned = total("RETURN", "on_hand_delta")
        line_returns = OrderReturnLine.objects.filter(order_line=line).aggregate(total=Sum("quantity"))["total"] or 0
        line_shipments = ShipmentLine.objects.filter(order_line=line).aggregate(total=Sum("quantity"))["total"] or 0
        status = line.order.status
        assert reserve_rows == (0 if status == OrderStatus.DRAFT else 1), line
        remaining = line.quantity - line.shipped_quantity if status in ("CONFIRMED", "PARTIALLY_SHIPPED") else 0
        assert reserved == shipped + released + remaining, (line, reserved, shipped, released, remaining)
        assert line.shipped_quantity == shipped == line_shipments, (line, line.shipped_quantity, shipped, line_shipments)
        if status == OrderStatus.SHIPPED:
            assert line.shipped_quantity == line.quantity, line
        assert returned <= shipped, line
        assert line.returned_quantity == returned == line_returns, (line, line.returned_quantity, returned, line_returns)

    for movement in StockMovement.objects.filter(type=MovementType.SHIP, **scope):
        assert movement.shipment_id is not None, movement
    pairs = (
        StockMovement.objects.filter(type=MovementType.SHIP, **scope)
        .values("order_line_id", "shipment_id")
        .annotate(total=Sum("on_hand_delta"))
    )
    ledger_by_pair = {(row["order_line_id"], row["shipment_id"]): -row["total"] for row in pairs}
    shipment_by_pair = {
        (row.order_line_id, row.shipment_id): row.quantity for row in ShipmentLine.objects.filter(**scope)
    }
    assert shipment_by_pair == ledger_by_pair

    for shipment in Shipment.objects.filter(**scope).prefetch_related("lines__order_line"):
        lines = list(shipment.lines.all())
        assert lines, shipment
        assert all(item.order_line.order_id == shipment.order_id for item in lines), shipment

    for movement in StockMovement.objects.filter(type=MovementType.RETURN, **scope):
        assert movement.return_record_id is not None and movement.reserved_delta == 0 and movement.on_hand_delta > 0, movement
    return_pairs = (
        StockMovement.objects.filter(type=MovementType.RETURN, **scope)
        .values("order_line_id", "return_record_id")
        .annotate(total=Sum("on_hand_delta"))
    )
    ledger_by_return = {(row["order_line_id"], row["return_record_id"]): row["total"] for row in return_pairs}
    lines_by_return = {
        (row.order_line_id, row.order_return_id): row.quantity for row in OrderReturnLine.objects.filter(**scope)
    }
    assert lines_by_return == ledger_by_return

    for order_return in OrderReturn.objects.filter(**scope).prefetch_related("lines__order_line"):
        lines = list(order_return.lines.all())
        assert lines, order_return
        assert all(item.order_line.order_id == order_return.order_id for item in lines), order_return

    for line in PurchaseOrderLine.objects.filter(**scope):
        linked = Receipt.objects.filter(purchase_order_line=line)
        linked_total = linked.aggregate(total=Sum("quantity"))["total"] or 0
        ledger_total = (
            StockMovement.objects.filter(type=MovementType.RECEIPT, receipt__purchase_order_line=line).aggregate(
                total=Sum("on_hand_delta")
            )["total"]
            or 0
        )
        assert line.received_quantity == linked_total == ledger_total, (line, line.received_quantity, linked_total, ledger_total)
        assert 0 <= line.received_quantity <= line.quantity, line
        assert all(receipt.product_id == line.product_id and receipt.org_id == line.org_id for receipt in linked), line

    for purchase_order in PurchaseOrder.objects.filter(**scope).prefetch_related("lines"):
        lines = list(purchase_order.lines.all())
        total_received = sum(line.received_quantity for line in lines)
        filled = all(line.received_quantity == line.quantity for line in lines)
        status = purchase_order.status
        if status in ("DRAFT", "ORDERED", "CANCELLED"):
            assert total_received == 0, purchase_order
        elif status == "PARTIALLY_RECEIVED":
            assert total_received > 0 and not filled, purchase_order
        elif status == "RECEIVED":
            assert lines and filled, purchase_order
        elif status == "CLOSED":
            assert total_received > 0 and not filled, purchase_order
