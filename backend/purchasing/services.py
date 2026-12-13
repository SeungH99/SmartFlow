"""공급처와 발주 쓰기 서비스(2.0 기능 1, I-6). 모든 함수는 호출한 쪽이 연 트랜잭션 안에서 실행한다(idempotency.service.run_idempotent의 work).

이 모듈은 작성, 수정, 삭제, 확정(submit), 취소, 잔량 종료를 다룬다. 승인(I-8)은 없고 확정(submit)은 바로 ORDERED로 간다.
재고와 잔고, 원장은 건드리지 않는다. 연결 입고(I-7)가 만드는 PARTIALLY_RECEIVED, RECEIVED 전이는 purchasing.receiving이 inventory.services.receive 안에서 한다.

상태 전이(2.0 계획 E2-13, 허용되지 않은 전이는 저장되는 409 PO_STATE_CONFLICT):
    DRAFT -> ORDERED(submit) | (삭제)
    ORDERED -> CANCELLED(cancel, 입고가 하나도 없을 때)
    PARTIALLY_RECEIVED -> CLOSED(close, 잔량 종료)
    ORDERED -> PARTIALLY_RECEIVED | RECEIVED, PARTIALLY_RECEIVED -> RECEIVED 는 연결 입고(I-7, purchasing.receiving)가 한다.
ORDERED에서 잔량 종료는 입고가 없으므로 취소만 된다.

잠금 순서(2.0 계획 1절, E2-6): 키 행 -> 조직 행(번호를 만들거나 공급처 이름을 바꿀 때만) -> 발주 행(FOR UPDATE) -> 공급처 행 -> 상품 행(id 오름차순).
발주를 만드는 쓰기는 조직 행 -> 공급처 행 -> 상품 행이고, 발주 행을 잡는 쓰기는 발주 행 -> 공급처 행 -> 상품 행이다. 거꾸로 잡는 경로는 없다.
연결 입고는 조직 행 -> 발주 행 -> 발주 품목 행 -> 상품 행 -> 잔고 행이다. 취소와 잔량 종료도 발주 행을 잠그므로 입고와 겹치면 발주 행 잠금이 직렬화한다.
"""

from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.exceptions import NotFound

from config.api_exceptions import InvalidInput
from config.numbering import next_sequence_no
from idempotency.service import DeterministicConflict
from organizations.models import Organization
from purchasing.models import PurchaseOrder, PurchaseOrderLine, PurchaseOrderStatus, Supplier
from sales.services import ensure_products_in_organization

PURCHASE_ORDER_NO_PREFIX = "PO"
INACTIVE_SUPPLIER_MESSAGE = "사용 안 함 공급처는 고를 수 없습니다."

# update_purchase_order의 note 기본값: 본문에 없으면 그대로 둔다(None은 메모를 지운다).
UNCHANGED = object()

SUPPLIER_NAME_UNIQUE = "supplier_org_name_uniq"


# ---------- 공급처 ----------


def supplier_row(organization_id, supplier_id):
    """응답용 공급처 한 행. 현재 조직에 없으면 404."""
    row = Supplier.objects.filter(org_id=organization_id, id=supplier_id).first()
    if row is None:
        raise NotFound()
    return row


def ensure_supplier_name_free(organization_id, name, exclude_id=None):
    # 유일 제약(org, name)과 같은 식으로 견준다. 대소문자를 구별하므로 글자가 완전히 같을 때만 겹친다.
    taken = Supplier.objects.filter(org_id=organization_id, name=name)
    if exclude_id is not None:
        taken = taken.exclude(id=exclude_id)
    if taken.exists():
        raise DeterministicConflict("SUPPLIER_NAME_ALREADY_EXISTS")


def create_supplier(organization_id, name, contact_name, contact_memo):
    """공급처 한 건을 만든다. 같은 이름(대소문자 구별)이 이미 있으면 저장되는 409 SUPPLIER_NAME_ALREADY_EXISTS다.

    조직 행을 잠가 같은 조직의 이름 만들기와 바꾸기를 직렬화하므로 확인과 쓰기 사이에 같은 이름이 끼어들지 못한다.
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    ensure_supplier_name_free(organization_id, name)
    supplier = Supplier(org_id=organization_id, name=name, contact_name=contact_name, contact_memo=contact_memo)
    try:
        with transaction.atomic():
            supplier.save(force_insert=True)
    except IntegrityError as error:
        # 위의 잠금과 확인을 지나서도 유일 제약이 거절하면 같은 뜻이다.
        if SUPPLIER_NAME_UNIQUE in str(error):
            raise DeterministicConflict("SUPPLIER_NAME_ALREADY_EXISTS") from None
        raise
    return supplier


def update_supplier(organization_id, supplier_id, changes):
    """이름, 담당자, 연락처 메모, 사용 여부를 바꾼다. changes는 검증을 마친 {name?, contact_name?, contact_memo?, is_active?}다.

    이름이 다른 공급처의 이름이면 저장되는 409다. 사용 안 함으로 바꿔도 발주에 붙은 공급처는 그대로 남는다.
    """
    if "name" in changes:
        Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    supplier = Supplier.objects.select_for_update(no_key=True).filter(org_id=organization_id, id=supplier_id).first()
    if supplier is None:
        raise NotFound()

    update_fields = []
    if "name" in changes and changes["name"] != supplier.name:
        ensure_supplier_name_free(organization_id, changes["name"], exclude_id=supplier.id)
        supplier.name = changes["name"]
        update_fields.append("name")
    for field in ("contact_name", "contact_memo", "is_active"):
        if field in changes and changes[field] != getattr(supplier, field):
            setattr(supplier, field, changes[field])
            update_fields.append(field)
    if update_fields:
        try:
            with transaction.atomic():
                supplier.save(update_fields=update_fields)
        except IntegrityError as error:
            if SUPPLIER_NAME_UNIQUE in str(error):
                raise DeterministicConflict("SUPPLIER_NAME_ALREADY_EXISTS") from None
            raise
    return supplier


def resolve_po_supplier(organization_id, supplier_id, current_supplier_id=None):
    """발주에 붙일 공급처를 확인하고 잠가 돌려준다. 현재 조직에 없으면(다른 조직 포함) 404다.

    사용 안 함이면 400(/supplier_id)이다. 다만 그 발주에 이미 붙어 있는 공급처(current_supplier_id)는 사용 안 함이어도 그대로 둘 수 있다.
    FOR NO KEY UPDATE로 잠그므로 같은 공급처를 사용 안 함으로 바꾸는 요청과 동시에 와도 한쪽이 끝난 뒤에 다른 쪽이 본다.
    """
    supplier = Supplier.objects.select_for_update(no_key=True).filter(org_id=organization_id, id=supplier_id).first()
    if supplier is None:
        raise NotFound()
    if not supplier.is_active and supplier.id != current_supplier_id:
        raise InvalidInput([{"field": "/supplier_id", "message": INACTIVE_SUPPLIER_MESSAGE}])
    return supplier


# ---------- 발주 ----------


def next_po_no(organization_id, now):
    """조직별, UTC 연도별 순번으로 PO-{YYYY}-{6자리}를 만든다(규칙은 config.numbering이 정한다).

    호출하기 전에 Organization 행을 FOR NO KEY UPDATE로 잠가야 한다(같은 조직의 동시 생성을 직렬화한다).
    """
    return next_sequence_no(PurchaseOrder, "po_no", PURCHASE_ORDER_NO_PREFIX, organization_id, now)


def po_state_conflict(purchase_order, expected_status, provided_version):
    """상태나 버전이 맞지 않을 때의 저장되는 409 PO_STATE_CONFLICT. 본문은 주문의 ORDER_STATE_CONFLICT와 같은 모양이다.

    expected_status는 문자열 하나이거나 튜플이다. 응답의 expected_status는 항상 문자열 하나(튜플이면 첫 상태)이고,
    기대 상태가 둘 이상이면 expected_statuses가 전부를 배열로 더 담는다. current_status, provided_version, current_version은 서버의 지금 값이다.
    """
    expected = (expected_status,) if isinstance(expected_status, str) else tuple(expected_status)
    extra = {"expected_status": expected[0]}
    if len(expected) > 1:
        extra["expected_statuses"] = list(expected)
    extra.update(
        current_status=purchase_order.status,
        provided_version=provided_version,
        current_version=purchase_order.version,
    )
    return DeterministicConflict("PO_STATE_CONFLICT", extra=extra)


def lock_purchase_order(organization_id, purchase_order_id):
    """발주 행을 FOR UPDATE로 잠근다(조직 조건 포함). 현재 조직에 없으면(다른 조직 포함) 404다."""
    purchase_order = (
        PurchaseOrder.objects.select_for_update().filter(org_id=organization_id, id=purchase_order_id).first()
    )
    if purchase_order is None:
        raise NotFound()
    return purchase_order


def ensure_po_state(purchase_order, expected_status, version):
    """잠근 발주가 기대 상태(문자열 하나나 튜플)이고 제출한 version과 같은지 확인한다. 아니면 저장되는 409 PO_STATE_CONFLICT다."""
    expected = (expected_status,) if isinstance(expected_status, str) else tuple(expected_status)
    if purchase_order.status not in expected or purchase_order.version != version:
        raise po_state_conflict(purchase_order, expected_status, version)


def create_purchase_order(organization_id, membership, supplier_id, lines, note=None):
    """DRAFT 발주 한 건과 품목을 만든다. lines는 요청 순서의 (product_id, quantity, unit_cost) 목록이다.

    조직 행을 FOR NO KEY UPDATE로 잠근 뒤 공급처와 연결 상품을 잠가 확인한다(현재 조직에 없으면 404, 다른 조직도 같다. 사용 안 함 공급처는 400 /supplier_id).
    같은 잠금으로 발주 번호를 만든다. 잠금을 얻은 뒤 시각을 한 번 읽어 created_at, updated_at에 같이 쓴다.
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    resolve_po_supplier(organization_id, supplier_id)
    ensure_products_in_organization(organization_id, [product_id for product_id, _, _ in lines])
    now = timezone.now()
    purchase_order = PurchaseOrder.objects.create(
        org_id=organization_id,
        po_no=next_po_no(organization_id, now),
        supplier_id=supplier_id,
        status=PurchaseOrderStatus.DRAFT,
        version=1,
        note=note,
        created_by_user_id=membership.user_id,
        created_at=now,
        updated_at=now,
    )
    for position, (product_id, quantity, unit_cost) in enumerate(lines, start=1):
        PurchaseOrderLine.objects.create(
            org_id=organization_id,
            purchase_order=purchase_order,
            product_id=product_id,
            quantity=quantity,
            unit_cost=unit_cost,
            position=position,
        )
    return purchase_order


def update_purchase_order(organization_id, purchase_order_id, version, supplier_id, lines, note=UNCHANGED):
    """DRAFT 발주의 공급처와 품목을 요청 목록으로 완전히 바꾼다. note를 주면 메모도 바꾼다(None은 지운다, 생략하면 그대로).

    발주 행을 잠그고 상태와 버전(409, 저장됨)을 먼저 판정한 뒤 공급처와 연결 상품(404, 저장 안 됨)을 확인한다. 이미 붙어 있는 공급처는 사용 안 함이어도
    그대로 둘 수 있고 다른 공급처로 바꿀 때는 사용 중이어야 한다. 같은 상품의 품목은 id를 유지하고 수량, 단가, position만 바꾸고
    빠진 상품의 품목은 지우고 새 상품은 새 품목으로 만든다. 성공하면 내용이 같아도 version을 1 올린다.
    """
    purchase_order = lock_purchase_order(organization_id, purchase_order_id)
    ensure_po_state(purchase_order, PurchaseOrderStatus.DRAFT, version)

    resolve_po_supplier(organization_id, supplier_id, purchase_order.supplier_id)
    ensure_products_in_organization(organization_id, [product_id for product_id, _, _ in lines])
    now = timezone.now()

    existing = {
        line.product_id: line for line in PurchaseOrderLine.objects.filter(org_id=organization_id, purchase_order=purchase_order)
    }
    kept = {product_id for product_id, _, _ in lines}
    PurchaseOrderLine.objects.filter(
        org_id=organization_id, id__in=[line.id for product_id, line in existing.items() if product_id not in kept]
    ).delete()
    for position, (product_id, quantity, unit_cost) in enumerate(lines, start=1):
        line = existing.get(product_id)
        if line is None:
            PurchaseOrderLine.objects.create(
                org_id=organization_id,
                purchase_order=purchase_order,
                product_id=product_id,
                quantity=quantity,
                unit_cost=unit_cost,
                position=position,
            )
        else:
            line.quantity = quantity
            line.unit_cost = unit_cost
            line.position = position
            line.save(update_fields=["quantity", "unit_cost", "position"])

    update_fields = ["version", "updated_at"]
    if supplier_id != purchase_order.supplier_id:
        purchase_order.supplier_id = supplier_id
        update_fields.append("supplier")
    if note is not UNCHANGED and note != purchase_order.note:
        purchase_order.note = note
        update_fields.append("note")
    purchase_order.version += 1
    purchase_order.updated_at = now
    purchase_order.save(update_fields=update_fields)
    return purchase_order


def delete_purchase_order(organization_id, purchase_order_id, version):
    """DRAFT 발주와 그 품목을 지운다. 발주 행을 잠그고 상태와 버전을 확인한 뒤 품목, 발주 순서로 지운다. 돌려주는 값은 지운 발주의 (id, po_no)다."""
    purchase_order = lock_purchase_order(organization_id, purchase_order_id)
    ensure_po_state(purchase_order, PurchaseOrderStatus.DRAFT, version)
    deleted = (purchase_order.id, purchase_order.po_no)
    PurchaseOrderLine.objects.filter(org_id=organization_id, purchase_order=purchase_order).delete()
    purchase_order.delete()
    return deleted


def submit_purchase_order(organization_id, membership, purchase_order_id, version):
    """DRAFT 발주를 확정한다(I-6: 승인이 없으므로 바로 ORDERED). 품목이 하나도 없는 초안은 만들 수 없으므로 따로 검사하지 않는다."""
    purchase_order = lock_purchase_order(organization_id, purchase_order_id)
    ensure_po_state(purchase_order, PurchaseOrderStatus.DRAFT, version)
    now = timezone.now()
    purchase_order.status = PurchaseOrderStatus.ORDERED
    purchase_order.version += 1
    purchase_order.ordered_at = now
    purchase_order.ordered_by_user_id = membership.user_id
    purchase_order.updated_at = now
    purchase_order.save(update_fields=["status", "version", "ordered_at", "ordered_by_user", "updated_at"])
    return purchase_order


def cancel_purchase_order(organization_id, membership, purchase_order_id, version, note):
    """ORDERED 발주를 취소한다(입고가 하나도 없을 때만: 첫 입고가 PARTIALLY_RECEIVED나 RECEIVED로 바꾸므로 ORDERED이면 입고가 없다)."""
    purchase_order = lock_purchase_order(organization_id, purchase_order_id)
    ensure_po_state(purchase_order, PurchaseOrderStatus.ORDERED, version)
    now = timezone.now()
    purchase_order.status = PurchaseOrderStatus.CANCELLED
    purchase_order.version += 1
    purchase_order.cancelled_at = now
    purchase_order.cancelled_by_user_id = membership.user_id
    purchase_order.cancel_note = note
    purchase_order.updated_at = now
    purchase_order.save(
        update_fields=["status", "version", "cancelled_at", "cancelled_by_user", "cancel_note", "updated_at"]
    )
    return purchase_order


def close_purchase_order(organization_id, membership, purchase_order_id, version, note):
    """PARTIALLY_RECEIVED 발주의 잔량을 종료한다. 입고분은 그대로 남는다. ORDERED(입고 0건)에서는 취소만 된다."""
    purchase_order = lock_purchase_order(organization_id, purchase_order_id)
    ensure_po_state(purchase_order, PurchaseOrderStatus.PARTIALLY_RECEIVED, version)
    now = timezone.now()
    purchase_order.status = PurchaseOrderStatus.CLOSED
    purchase_order.version += 1
    purchase_order.closed_at = now
    purchase_order.closed_by_user_id = membership.user_id
    purchase_order.close_note = note
    purchase_order.updated_at = now
    purchase_order.save(update_fields=["status", "version", "closed_at", "closed_by_user", "close_note", "updated_at"])
    return purchase_order
