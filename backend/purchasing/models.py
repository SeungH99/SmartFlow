import uuid

from django.db import models
from django.db.models.functions import Length, Now
from django.db.models.lookups import GreaterThanOrEqual, LessThanOrEqual

from catalog.models import Product
from config.money import MAX_UNIT_AMOUNT
from organizations.models import Organization, User
from sales.models import MAX_LINE_QUANTITY, MAX_LINES

MAX_SUPPLIER_NAME_LENGTH = 200
MAX_CONTACT_NAME_LENGTH = 100
MAX_CONTACT_MEMO_LENGTH = 500
# 발주 메모와 취소·잔량 종료 사유 메모의 상한(글자 수, 주문의 취소 메모와 같다).
MAX_PO_NOTE = 200
MAX_CANCEL_NOTE = 200
MAX_CLOSE_NOTE = 200


class Supplier(models.Model):
    """공급처(2.0 기능 1, 1-A). 발주를 받을 거래 상대이고 거래처(customers.Customer)와 같은 모양이다. 지우는 기능은 없고 사용 안 함으로 바꾼다.

    사용 안 함 공급처는 발주 초안에서 새로 고를 수 없다. 이미 발주에 붙은 공급처는 그대로 남는다.
    담당자와 연락처 메모는 비어 있을 수 있어 빈 문자열로 둔다(API도 빈 문자열로 돌려준다).
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    name = models.CharField(max_length=MAX_SUPPLIER_NAME_LENGTH)
    contact_name = models.CharField(max_length=MAX_CONTACT_NAME_LENGTH, blank=True, default="", db_default="")
    contact_memo = models.CharField(max_length=MAX_CONTACT_MEMO_LENGTH, blank=True, default="", db_default="")
    is_active = models.BooleanField(default=True, db_default=True)
    created_at = models.DateTimeField(db_default=Now())

    class Meta:
        indexes = [
            # 공급처 화면과 발주의 선택 칸의 최신순 목록(keyset created_at DESC, id DESC).
            models.Index(fields=["org", "-created_at", "-id"], name="supplier_org_created_idx"),
        ]
        constraints = [
            # 이름은 조직 안에서 하나뿐이다. 대소문자를 구별한다(거래처와 같은 규칙).
            models.UniqueConstraint(fields=["org", "name"], name="supplier_org_name_uniq"),
            # PurchaseOrder의 (org_id, supplier_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="supplier_org_id_uniq"),
            models.CheckConstraint(condition=~models.Q(name=""), name="supplier_name_not_blank"),
        ]


class PurchaseOrderStatus(models.TextChoices):
    """발주 상태(2.0 계획 E2-13). I-6은 승인 전 여섯 값만 쓴다. PENDING_APPROVAL(승인 대기)과 REJECTED(반려)는 I-8이 더한다.

    PARTIALLY_RECEIVED(일부 입고)와 RECEIVED(입고 완료)는 연결 입고(I-7, POST receipts/의 purchase_order_line_id)가 만든다. 값과 제약은 I-6부터 있다.
    """

    DRAFT = "DRAFT"
    ORDERED = "ORDERED"
    PARTIALLY_RECEIVED = "PARTIALLY_RECEIVED"
    RECEIVED = "RECEIVED"
    # 일부 입고 뒤 잔량을 종료한 발주(화면 "종결"). 입고분은 그대로 남는다.
    CLOSED = "CLOSED"
    # 입고가 하나도 없을 때 취소한 발주(화면 "취소됨").
    CANCELLED = "CANCELLED"


class PurchaseOrder(models.Model):
    """발주(2.0 기능 1). 번호는 PO-{UTC 연도}-{6자리}이고 조직별, 해마다 1부터다(config.numbering). 번호를 만드는 쓰기는 조직 행을 먼저 잠근다.

    복합 FK는 마이그레이션의 RunSQL이 건다: (org_id, supplier_id) -> purchasing_supplier (org_id, id), 그리고 작성자·발주 확정자·취소한 사람·종결한 사람은
    (org_id, <열>_user_id) -> organizations_membership (org_id, user_id)다.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    po_no = models.CharField(max_length=32)
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="+")
    # 열 길이는 PARTIALLY_RECEIVED(18자)와 I-8의 PENDING_APPROVAL(16자)이 들어가도록 24다(2.0 계획 E2-2).
    status = models.CharField(max_length=24, choices=PurchaseOrderStatus.choices)
    version = models.IntegerField(default=1)
    note = models.CharField(max_length=MAX_PO_NOTE, null=True)
    created_by_user = models.ForeignKey(User, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(db_default=Now())
    updated_at = models.DateTimeField(db_default=Now())
    # 발주 확정(DRAFT -> ORDERED)의 시각과 사람. 확정된 적이 있는 상태(ORDERED 이후)에서만 값이 있다.
    ordered_at = models.DateTimeField(null=True)
    ordered_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    # 취소(입고 0건)와 잔량 종료(일부 입고 뒤)의 시각, 사람, 선택 사유 메모. 각 상태에서만 값이 있다.
    cancelled_at = models.DateTimeField(null=True)
    cancelled_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    cancel_note = models.CharField(max_length=MAX_CANCEL_NOTE, null=True)
    closed_at = models.DateTimeField(null=True)
    closed_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    close_note = models.CharField(max_length=MAX_CLOSE_NOTE, null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["org", "po_no"], name="purchase_order_org_po_no_uniq"),
            # PurchaseOrderLine의 (org_id, purchase_order_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="purchase_order_org_id_uniq"),
            models.CheckConstraint(
                condition=models.Q(status__in=PurchaseOrderStatus.values), name="purchase_order_status_valid"
            ),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="purchase_order_version_positive"),
            # 상태별 시각과 사람 열의 조합(ERD 10절). 모든 nullable 열에 IS NULL/IS NOT NULL을 적어 NULL이 검사를 통과시키지 않게 한다.
            # DRAFT는 확정된 적이 없다. ORDERED, PARTIALLY_RECEIVED, RECEIVED는 확정됐고 종료 열이 비어 있다.
            # CLOSED는 확정됐고 종결 시각과 사람이 있고 취소 열이 비어 있다. CANCELLED는 확정됐고(취소는 ORDERED에서만 한다) 취소 시각과 사람이 있고 종결 열이 비어 있다.
            # note는 선택이라 어느 상태에서나 NULL일 수 있고, cancel_note와 close_note도 선택이라 각 상태에서만 값을 가질 수 있다.
            # I-8이 PENDING_APPROVAL, REJECTED와 승인 열을 더하면서 이 제약을 다시 쓴다.
            models.CheckConstraint(
                condition=(
                    models.Q(
                        status="DRAFT",
                        ordered_at__isnull=True,
                        ordered_by_user__isnull=True,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                    | models.Q(
                        status__in=["ORDERED", "PARTIALLY_RECEIVED", "RECEIVED"],
                        ordered_at__isnull=False,
                        ordered_by_user__isnull=False,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                    | models.Q(
                        status="CLOSED",
                        ordered_at__isnull=False,
                        ordered_by_user__isnull=False,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=False,
                        closed_by_user__isnull=False,
                    )
                    | models.Q(
                        status="CANCELLED",
                        ordered_at__isnull=False,
                        ordered_by_user__isnull=False,
                        cancelled_at__isnull=False,
                        cancelled_by_user__isnull=False,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                ),
                name="purchase_order_state_columns",
            ),
            models.CheckConstraint(
                condition=models.Q(note__isnull=True) | models.Q(GreaterThanOrEqual(Length("note"), 1)),
                name="purchase_order_note_not_blank",
            ),
        ]
        indexes = [
            # 발주 목록(최근 변경 순)과 상태 필터 목록.
            models.Index(fields=["org", "-updated_at", "-id"], name="po_org_upd_idx"),
            models.Index(fields=["org", "status", "-updated_at", "-id"], name="po_org_st_upd_idx"),
        ]


class PurchaseOrderLine(models.Model):
    """발주 품목. 같은 발주에 같은 상품은 한 번이고 position이 표시 순서다.

    received_quantity는 연결 입고(I-7)가 올리는 중복 저장된 값이다(0 <= 입고 누계 <= 발주 수량). 불변식: 그 품목에 연결된 입고 수량의 합과 같다.
    (org_id, purchase_order_id) -> purchasing_purchaseorder (org_id, id), (org_id, product_id) -> catalog_product (org_id, id) 복합 FK는 마이그레이션의 RunSQL이 건다.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.PROTECT, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="+")
    quantity = models.IntegerField()
    # 발주 단가(정수 원). 1-E: 단가는 필수이고 초안에서도 비울 수 없다.
    unit_cost = models.BigIntegerField()
    position = models.PositiveSmallIntegerField()
    received_quantity = models.IntegerField(default=0, db_default=0)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(quantity__gte=1) & models.Q(quantity__lte=MAX_LINE_QUANTITY),
                name="po_line_quantity_range",
            ),
            models.CheckConstraint(
                condition=models.Q(unit_cost__gte=0) & models.Q(unit_cost__lte=MAX_UNIT_AMOUNT),
                name="po_line_unit_cost_range",
            ),
            models.CheckConstraint(
                condition=models.Q(position__gte=1) & models.Q(position__lte=MAX_LINES),
                name="po_line_position_range",
            ),
            models.CheckConstraint(
                condition=models.Q(received_quantity__gte=0) & models.Q(received_quantity__lte=models.F("quantity")),
                name="po_line_received_quantity_range",
            ),
            models.UniqueConstraint(fields=["org", "purchase_order", "product"], name="po_line_order_product_uniq"),
            # I-7: Receipt의 (org_id, product_id, purchase_order_line_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "product", "id"], name="po_line_org_product_id_uniq"),
        ]
