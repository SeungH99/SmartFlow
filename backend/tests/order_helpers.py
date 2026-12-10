"""주문 읽기 테스트용 ORM 직접 생성 보조 함수. 서비스 코드를 거치지 않고 상태 CHECK에 맞는 행을 만든다."""

import datetime
import uuid

from catalog.models import Product
from django.utils import timezone

from inventory.models import MovementType, StockBalance, StockMovement
from inventory.services import next_receipt_no
from organizations.models import Membership, Role
from sales.models import OrderLine, OrderStatus, SalesOrder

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
):
    """주문과 품목을 만든다.

    lines는 (sku, quantity) 목록이고 이 순서가 position 1..n이다. user는 User이고 없으면 조직의 ADMIN 멤버다
    (SHIPPED의 출고자). CONFIRMED는 확정 시각과 품목별 RESERVE 행, SHIPPED는 거기에 출고 시각과 품목별 SHIP 행을
    만들고, CANCELLED는 RESERVE에 품목별 RELEASE 행을 더하고 취소 시각(확정 20분 뒤)과 취소한 사용자(user)를 채운다.
    customer는 주문에 붙일 Customer(없으면 거래처 없음)다. unit_price는 모든 품목의 판매 단가(1.0 기능 7)이고 기본은 1,000원이다(None이면 단가 없음).
    lines의 항목이 (sku, quantity, unit_price) 세 값이면 그 품목만 그 단가다. ledger=True이면 원장이 말하는 순변화를 잔고에도 반영한다(CHECK를 지키도록 on_hand가 모자라면 올린다).
    정확한 잔고가 필요한 테스트는 호출 뒤에 직접 맞춘다. order_id를 주면 그 UUID가 주문 id다(id 순서를 정해야 할 때).
    """
    status = OrderStatus(status)
    if user is None:
        user = Membership.objects.filter(org_id=org_id, role=Role.ADMIN, is_active=True).first().user
    updated_at = updated_at or created_at
    confirmed_at = created_at + datetime.timedelta(minutes=10) if status != OrderStatus.DRAFT else None
    shipped_at = created_at + datetime.timedelta(minutes=20) if status == OrderStatus.SHIPPED else None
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
        customer=customer,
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
        )
        if status == OrderStatus.DRAFT or not ledger:
            continue
        add_movement(order, line, MovementType.RESERVE, 0, quantity, user, confirmed_at)
        balance = StockBalance.objects.get(org_id=org_id, product=product)
        balance.reserved += quantity
        balance.on_hand = max(balance.on_hand, balance.reserved)
        if status == OrderStatus.SHIPPED:
            add_movement(order, line, MovementType.SHIP, -quantity, -quantity, user, shipped_at)
            balance.reserved -= quantity
            balance.on_hand = max(balance.on_hand - quantity, balance.reserved)
        if status == OrderStatus.CANCELLED:
            add_movement(order, line, MovementType.RELEASE, 0, -quantity, user, cancelled_at)
            balance.reserved -= quantity
        balance.save(update_fields=["on_hand", "reserved"])
    return order


def add_movement(order, line, movement_type, on_hand_delta, reserved_delta, user, occurred_at):
    return StockMovement.objects.create(
        org_id=order.org_id,
        product_id=line.product_id,
        type=movement_type,
        on_hand_delta=on_hand_delta,
        reserved_delta=reserved_delta,
        actor_user=user,
        occurred_at=occurred_at,
        order_line=line,
    )
