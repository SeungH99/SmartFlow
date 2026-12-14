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
# 반려 사유(필수)의 상한(글자 수, 2.0 I-8).
MAX_REJECT_NOTE = 200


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
    """발주 상태(2.0 계획 E2-13). PENDING_APPROVAL(승인 대기)과 REJECTED(반려)는 I-8이 더했다.

    PARTIALLY_RECEIVED(일부 입고)와 RECEIVED(입고 완료)는 연결 입고(I-7, POST receipts/의 purchase_order_line_id)가 만든다. 값과 제약은 I-6부터 있다.
    """

    DRAFT = "DRAFT"
    # 합계가 조직의 승인 기준을 넘어 승인을 기다리는 발주(I-8). 품목과 단가를 고칠 수 없고 입고도 받지 않는다.
    PENDING_APPROVAL = "PENDING_APPROVAL"
    # 승인자가 반려한 발주(I-8). 종결이다(고치지 않고 [다시 작성]으로 새 초안을 만든다).
    REJECTED = "REJECTED"
    ORDERED = "ORDERED"
    PARTIALLY_RECEIVED = "PARTIALLY_RECEIVED"
    RECEIVED = "RECEIVED"
    # 일부 입고 뒤 잔량을 종료한 발주(화면 "종결"). 입고분은 그대로 남는다.
    CLOSED = "CLOSED"
    # 입고가 하나도 없을 때 취소한 발주(화면 "취소됨").
    CANCELLED = "CANCELLED"


def _none(*names):
    """주어진 nullable 열이 모두 NULL이라는 조건."""
    return models.Q(**{f"{name}__isnull": True for name in names})


def _set(*names):
    """주어진 nullable 열이 모두 NULL이 아니라는 조건."""
    return models.Q(**{f"{name}__isnull": False for name in names})


_CANCEL = ("cancelled_at", "cancelled_by_user", "cancel_note")
_CLOSE = ("closed_at", "closed_by_user", "close_note")
_ORDERED = ("ordered_at", "ordered_by_user")
_APPROVED = ("approved_at", "approved_by_user")
_REJECTED = ("rejected_at", "rejected_by_user", "reject_note")
_SUBMITTED = ("submitted_at", "submitted_by_user")

# 상태별 열 조합(2.0 I-8이 승인 열을 더해 다시 썼다). note는 선택이라 어느 상태에서나 NULL일 수 있고, cancel_note와 close_note도 각 상태에서만 값을 가질 수 있다.
# - DRAFT: 요청한 적이 없다(철회하면 요청 열을 비운다). 확정, 승인, 반려, 취소, 종결 열이 모두 비어 있다.
# - PENDING_APPROVAL: 요청했고 승인이 필요하다(requires_approval = true). 확정, 승인, 반려, 취소, 종결 열이 비어 있다.
# - REJECTED: 요청했고 승인이 필요했고 반려 시각, 사람, 사유가 있다. 확정, 승인, 취소, 종결 열이 비어 있다.
# - ORDERED, PARTIALLY_RECEIVED, RECEIVED, CLOSED, CANCELLED: 요청하고 확정됐다. 승인이 필요했으면 승인 열이 있고(승인 = 확정, 두 시각과 사람이 같다) 필요하지 않았으면 비어 있다. 반려 열은 비어 있다.
#   CLOSED는 종결 시각과 사람이 있고 취소 열이 비어 있다. CANCELLED는 취소 시각과 사람이 있고 종결 열이 비어 있다. 나머지 셋은 둘 다 비어 있다.
# requires_approval에도 IS NOT NULL을 적는다(불리언 비교가 NULL이면 CHECK가 통과하므로).
_ORDERED_BRANCH = _set("requires_approval", *_SUBMITTED, *_ORDERED) & _none(*_REJECTED) & (
    (models.Q(requires_approval=True) & _set(*_APPROVED)) | (models.Q(requires_approval=False) & _none(*_APPROVED))
)
PURCHASE_ORDER_STATE_COLUMNS = (
    models.Q(
        status="DRAFT",
        requires_approval__isnull=True,
        approval_threshold__isnull=True,
    )
    & _none(*_SUBMITTED, *_ORDERED, *_APPROVED, *_REJECTED, *_CANCEL, *_CLOSE)
    | models.Q(status="PENDING_APPROVAL", requires_approval=True)
    & _set("requires_approval", *_SUBMITTED)
    & _none(*_ORDERED, *_APPROVED, *_REJECTED, *_CANCEL, *_CLOSE)
    | models.Q(status="REJECTED", requires_approval=True)
    & _set("requires_approval", "rejected_at", "rejected_by_user", "reject_note", *_SUBMITTED)
    & _none(*_ORDERED, *_APPROVED, *_CANCEL, *_CLOSE)
    | models.Q(status__in=["ORDERED", "PARTIALLY_RECEIVED", "RECEIVED"]) & _ORDERED_BRANCH & _none(*_CANCEL, *_CLOSE)
    | models.Q(status="CLOSED") & _ORDERED_BRANCH & _set("closed_at", "closed_by_user") & _none(*_CANCEL)
    | models.Q(status="CANCELLED") & _ORDERED_BRANCH & _set("cancelled_at", "cancelled_by_user") & _none(*_CLOSE)
)


class PurchaseOrder(models.Model):
    """발주(2.0 기능 1). 번호는 PO-{UTC 연도}-{6자리}이고 조직별, 해마다 1부터다(config.numbering). 번호를 만드는 쓰기는 조직 행을 먼저 잠근다.

    복합 FK는 마이그레이션의 RunSQL이 건다: (org_id, supplier_id) -> purchasing_supplier (org_id, id), 그리고 작성자·발주 확정자·취소한 사람·종결한 사람은
    (org_id, <열>_user_id) -> organizations_membership (org_id, user_id)다. 승인 요청자, 승인자, 반려한 사람(I-8)도 같다.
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
    # 승인(2.0 I-8). submit이 서버에서 판정하고 저장한다: requires_approval(합계가 기준을 초과했는가)와 그 때의 기준 금액(approval_threshold, 기준이 없었으면 NULL).
    # 이후 기준 금액을 바꿔도 이미 낸 요청은 바뀌지 않는다(계획 2-B). 철회로 DRAFT가 되면 이 여섯 열(submitted_*, requires_approval, approval_threshold)은 비운다.
    requires_approval = models.BooleanField(null=True)
    approval_threshold = models.BigIntegerField(null=True)
    submitted_at = models.DateTimeField(null=True)
    submitted_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    approved_at = models.DateTimeField(null=True)
    approved_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    rejected_at = models.DateTimeField(null=True)
    rejected_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    reject_note = models.CharField(max_length=MAX_REJECT_NOTE, null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["org", "po_no"], name="purchase_order_org_po_no_uniq"),
            # PurchaseOrderLine의 (org_id, purchase_order_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="purchase_order_org_id_uniq"),
            models.CheckConstraint(
                condition=models.Q(status__in=PurchaseOrderStatus.values), name="purchase_order_status_valid"
            ),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="purchase_order_version_positive"),
            # 상태별 시각과 사람 열의 조합(ERD 10절). 모든 nullable 열에 IS NULL/IS NOT NULL을 적어 NULL이 검사를 통과시키지 않게 한다. 규칙은 PURCHASE_ORDER_STATE_COLUMNS 위의 설명을 따른다.
            models.CheckConstraint(condition=PURCHASE_ORDER_STATE_COLUMNS, name="purchase_order_state_columns"),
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
