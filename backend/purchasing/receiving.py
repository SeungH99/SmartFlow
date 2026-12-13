"""발주 연결 입고의 발주 쪽 쓰기(2.0 기능 1, I-7). inventory.services.receive가 연결 경로에서만 부른다.

모델만 읽는 모듈이다(purchasing.services는 sales.services를 거쳐 inventory.services를 다시 불러 순환하므로 여기에 따로 둔다).

잠금 순서(2.0 계획 E2-6, E2-13): 키 행 -> 조직 행(입고 번호를 만드므로) -> 발주 행(FOR UPDATE) -> 발주 품목 행 -> 상품 행 -> 잔고 행.
발주를 취소하거나 잔량을 종료하는 쓰기(purchasing.services)도 발주 행을 잠그므로 입고와 겹치면 발주 행 잠금이 직렬화한다.
"""

from django.db.models import F
from rest_framework.exceptions import NotFound

from config.api_exceptions import InvalidInput
from idempotency.service import DeterministicConflict
from purchasing.models import PurchaseOrder, PurchaseOrderLine, PurchaseOrderStatus

RECEIVABLE_STATUSES = (PurchaseOrderStatus.ORDERED, PurchaseOrderStatus.PARTIALLY_RECEIVED)


def lock_line_for_receipt(organization_id, line_id, product_id, quantity):
    """입고할 발주 품목과 그 발주를 잠가 확인하고 (발주, 품목)을 돌려준다. 조직 행을 먼저 잠근 뒤에 불러야 한다.

    - 현재 조직에 없는 품목은 404(다른 조직의 품목도 같다, 아무것도 저장하지 않는다).
    - 요청한 상품이 품목의 상품과 다르면 400(/product_id)이다(저장하지 않는다).
    - 발주가 ORDERED, PARTIALLY_RECEIVED가 아니면 저장되는 409 PO_STATE_CONFLICT다.
    - 수량이 잔량(발주 수량 - 입고 누계)보다 많으면 저장되는 409 PO_RECEIPT_EXCEEDS_REMAINING이고 응답에 remaining을 담는다(1-C).
    """
    # 발주 행을 잠그려면 품목이 어느 발주에 속하는지 먼저 알아야 한다. 이 읽기는 잠그지 않고, 잠근 뒤에 품목을 다시 읽는다(품목은 DRAFT에서만 바뀐다).
    purchase_order_id = (
        PurchaseOrderLine.objects.filter(org_id=organization_id, id=line_id)
        .values_list("purchase_order_id", flat=True)
        .first()
    )
    if purchase_order_id is None:
        raise NotFound()
    purchase_order = (
        PurchaseOrder.objects.select_for_update().filter(org_id=organization_id, id=purchase_order_id).first()
    )
    line = (
        PurchaseOrderLine.objects.select_for_update()
        .filter(org_id=organization_id, purchase_order_id=purchase_order_id, id=line_id)
        .first()
    )
    if purchase_order is None or line is None:
        # 읽은 뒤 잠그기 전에 발주가 지워졌다(초안 삭제). 지워진 것과 없는 것은 같다.
        raise NotFound()
    if line.product_id != product_id:
        raise InvalidInput([{"field": "/product_id", "message": "선택한 발주 품목의 상품과 다릅니다."}])
    if purchase_order.status not in RECEIVABLE_STATUSES:
        # 요청에 version이 없으므로 provided_version은 담지 않는다. 화면은 현재 상태를 다시 읽는다.
        raise DeterministicConflict(
            "PO_STATE_CONFLICT",
            extra={
                "expected_status": PurchaseOrderStatus.ORDERED,
                "expected_statuses": list(RECEIVABLE_STATUSES),
                "current_status": purchase_order.status,
                "current_version": purchase_order.version,
            },
        )
    remaining = line.quantity - line.received_quantity
    if quantity > remaining:
        raise DeterministicConflict("PO_RECEIPT_EXCEEDS_REMAINING", extra={"remaining": remaining})
    return purchase_order, line


def apply_receipt(organization_id, purchase_order, line, quantity, now):
    """입고 수량을 품목의 입고 누계에 더하고 발주 상태를 바꾼다. 발주와 품목은 lock_line_for_receipt가 잠근 행이다.

    모든 품목의 입고 누계가 발주 수량과 같아지면 RECEIVED, 아니면 PARTIALLY_RECEIVED다. version을 1 올리고 updated_at을 입고 시각으로 한다.
    """
    line.received_quantity += quantity
    PurchaseOrderLine.objects.filter(org_id=organization_id, id=line.id).update(received_quantity=line.received_quantity)
    unfilled = (
        PurchaseOrderLine.objects.filter(org_id=organization_id, purchase_order_id=purchase_order.id)
        .exclude(received_quantity=F("quantity"))
        .exists()
    )
    purchase_order.status = PurchaseOrderStatus.PARTIALLY_RECEIVED if unfilled else PurchaseOrderStatus.RECEIVED
    purchase_order.version += 1
    purchase_order.updated_at = now
    PurchaseOrder.objects.filter(org_id=organization_id, id=purchase_order.id).update(
        status=purchase_order.status, version=purchase_order.version, updated_at=now
    )
