import uuid

from django.db import models
from django.db.models.functions import Length, Lower, Now
from django.db.models.lookups import GreaterThanOrEqual, LessThanOrEqual

from catalog.models import Product
from customers.models import Customer
from organizations.models import Organization, User

# 주문 한 건의 품목 수 상한과 품목 수량 상한(ERD 3절).
MAX_LINES = 20
MAX_LINE_QUANTITY = 1000000


class OrderStatus(models.TextChoices):
    DRAFT = "DRAFT"
    CONFIRMED = "CONFIRMED"
    SHIPPED = "SHIPPED"
    # 1.0: 확정 취소로 끝난 주문(화면 "취소됨"). 되돌릴 수 없다. 같은 품목으로 새 초안을 만들 뿐이다.
    CANCELLED = "CANCELLED"
    # 2.0 기능 6(6-A): 일부 수량만 출고된 확정 주문(화면 "일부 출고"). 남은 수량의 예약은 그대로 남아 있다.
    PARTIALLY_SHIPPED = "PARTIALLY_SHIPPED"
    # 2.0 기능 6(6-D): 일부 출고된 주문의 남은 예약을 풀어 끝낸 주문(화면 "종결"). 되돌릴 수 없다.
    CLOSED = "CLOSED"


# 확정 취소와 잔량 취소의 사유 메모의 상한(글자 수).
MAX_CANCEL_NOTE = 200
MAX_CLOSE_NOTE = 200
# 2.0 기능 7: 반품 사유 메모의 상한(글자 수, 재고 조정 메모와 같다).
MAX_RETURN_NOTE = 200


class ReturnReason(models.TextChoices):
    """반품 사유(2.0 계획 7-C의 필수 선택 4가지). 화면 문구는 고객 변심, 불량·파손, 오배송, 기타다. 기타는 메모가 꼭 있다."""

    CHANGE_OF_MIND = "CHANGE_OF_MIND"
    DEFECT_DAMAGE = "DEFECT_DAMAGE"
    WRONG_DELIVERY = "WRONG_DELIVERY"
    OTHER = "OTHER"

# 2.0 기능 5: 원본 주문번호의 상한(글자 수, 2.0 계획 E2-19).
MAX_EXTERNAL_ORDER_NO = 64


class SalesOrder(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    order_no = models.CharField(max_length=32)
    # 열 길이는 PARTIALLY_SHIPPED(17자)가 들어가도록 32다(2.0 계획 E2-2).
    status = models.CharField(max_length=32, choices=OrderStatus.choices)
    version = models.IntegerField(default=1)
    created_at = models.DateTimeField(db_default=Now())
    updated_at = models.DateTimeField(db_default=Now())
    confirmed_at = models.DateTimeField(null=True)
    shipped_at = models.DateTimeField(null=True)
    # (org_id, shipped_by_user_id) -> Membership 복합 FK는 마이그레이션의 RunSQL이 건다.
    shipped_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT)
    # 1.0 확정 취소. cancelled_by_user도 (org_id, cancelled_by_user_id) -> Membership 복합 FK를 마이그레이션의 RunSQL이 건다.
    # 사유 메모는 선택이라 CANCELLED여도 비어 있을 수 있고, 다른 상태에서는 항상 NULL이다.
    cancelled_at = models.DateTimeField(null=True)
    cancelled_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    cancel_note = models.CharField(max_length=MAX_CANCEL_NOTE, null=True)
    # 1.0 기능 4: 거래처는 선택 항목이다(NULL이면 거래처 없음). (org_id, customer_id) -> customers_customer (org_id, id) 복합 FK를
    # 마이그레이션의 RunSQL이 걸어 다른 조직의 거래처를 DB가 막는다. 기본 NO ACTION이고 customer_id가 NULL이면 검사하지 않는다.
    customer = models.ForeignKey(Customer, null=True, on_delete=models.PROTECT, related_name="+")
    # 2.0 기능 6(6-D, E2-8): 잔량 취소로 CLOSED가 된 주문의 종결 시각, 종결한 사람, 선택 사유 메모. CLOSED에서만 값이 있다(취소 열과 같은 규칙).
    # closed_by_user는 (org_id, closed_by_user_id) -> Membership 복합 FK를 마이그레이션의 RunSQL이 건다.
    closed_at = models.DateTimeField(null=True)
    closed_by_user = models.ForeignKey(User, null=True, on_delete=models.PROTECT, related_name="+")
    close_note = models.CharField(max_length=MAX_CLOSE_NOTE, null=True)
    # 2.0 기능 5: 외부(쇼핑몰, 거래처)에서 온 주문 번호. 선택 항목이고 앞뒤 공백을 지운 값을 입력한 표기 그대로 저장한다(빈 값은 NULL).
    # 같은 조직에서 취소되지 않은 주문끼리 대소문자 무시로 유일하다(아래 sales_order_org_external_no_uniq). 새 열이 NULL 허용이라 배포 창의 옛 코드와 호환된다.
    external_order_no = models.CharField(max_length=MAX_EXTERNAL_ORDER_NO, null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["org", "order_no"], name="sales_order_org_order_no_uniq"),
            # OrderLine의 (org_id, order_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="sales_order_org_id_uniq"),
            models.CheckConstraint(condition=models.Q(status__in=OrderStatus.values), name="sales_order_status_valid"),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="sales_order_version_positive"),
            # 2.0 기능 5: 원본 주문번호는 NULL이거나 1~MAX_EXTERNAL_ORDER_NO자다(빈 문자열은 NULL로 저장한다).
            models.CheckConstraint(
                condition=models.Q(external_order_no__isnull=True)
                | models.Q(
                    GreaterThanOrEqual(Length("external_order_no"), 1),
                    LessThanOrEqual(Length("external_order_no"), MAX_EXTERNAL_ORDER_NO),
                ),
                name="sales_order_external_no_length",
            ),
            # 2.0 기능 5(5-A, 5-B, 5-C): 같은 조직에서 취소되지 않은 주문끼리 원본 주문번호가 대소문자만 달라도 같으면 막는다.
            # 취소된 주문의 번호는 풀리고(다시 작성이 같은 번호를 쓴다), 삭제된 초안은 행이 없어 풀린다. 중복은 서비스가 IntegrityError를
            # 저장되는 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS로 바꾼다(sales.services.EXTERNAL_ORDER_NO_UNIQUE).
            models.UniqueConstraint(
                "org",
                Lower("external_order_no"),
                condition=models.Q(external_order_no__isnull=False) & ~models.Q(status="CANCELLED"),
                name="sales_order_org_external_no_uniq",
            ),
            # ERD 3절: 상태별 시각과 출고자 열의 조합. 모든 nullable 열에 IS NULL/IS NOT NULL을 적어 NULL이 검사를 통과시키지 않게 한다.
            # 1.0: CANCELLED는 확정된 적이 있고(confirmed_at) 출고된 적이 없으며(shipped_*) 취소 시각과 취소한 사람이 있다.
            # cancel_note는 선택이라 CANCELLED에서만 값을 가질 수 있다.
            # 2.0: PARTIALLY_SHIPPED는 확정된 적이 있고 아직 완료 출고가 없어 shipped_*가 비어 있다(6-E: shipped_*는 마지막 출고 시각과 사람이라 SHIPPED에서만 값이 있다).
            # CLOSED는 확정된 적이 있고 shipped_*와 취소 열이 비어 있으며 종결 시각과 종결한 사람이 있다(close_note는 선택). 옛 코드가 쓰는 네 상태의 행은
            # closed_* 열이 새 열이라 항상 NULL이므로 이 조건을 그대로 만족한다(배포 창 호환).
            models.CheckConstraint(
                condition=(
                    models.Q(
                        status="DRAFT",
                        confirmed_at__isnull=True,
                        shipped_at__isnull=True,
                        shipped_by_user__isnull=True,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                    | models.Q(
                        status="CONFIRMED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=True,
                        shipped_by_user__isnull=True,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                    | models.Q(
                        status="PARTIALLY_SHIPPED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=True,
                        shipped_by_user__isnull=True,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                    | models.Q(
                        status="SHIPPED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=False,
                        shipped_by_user__isnull=False,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                    | models.Q(
                        status="CLOSED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=True,
                        shipped_by_user__isnull=True,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                        closed_at__isnull=False,
                        closed_by_user__isnull=False,
                    )
                    | models.Q(
                        status="CANCELLED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=True,
                        shipped_by_user__isnull=True,
                        cancelled_at__isnull=False,
                        cancelled_by_user__isnull=False,
                        closed_at__isnull=True,
                        closed_by_user__isnull=True,
                        close_note__isnull=True,
                    )
                ),
                name="sales_order_state_columns",
            ),
        ]
        indexes = [
            models.Index(fields=["org", "-updated_at", "-id"], name="sales_order_org_upd_idx"),
            models.Index(fields=["org", "status", "-updated_at", "-id"], name="sales_order_org_st_upd_idx"),
            # 대시보드 출고 대기 영역(확정이 오래된 순, 1.0 계획 Eng Review E4).
            models.Index(fields=["org", "status", "confirmed_at", "id"], name="sales_order_org_st_conf_idx"),
        ]


class OrderLine(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="lines")
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.IntegerField()
    # 요청 lines 배열의 1부터 센 위치이고 표시 순서다(사용자 결정 2026-12-08). 수정 중 순서를 바꾸면
    # 중간 상태에서 충돌하므로 유일 제약은 두지 않는다.
    position = models.PositiveSmallIntegerField()
    # 1.0 기능 7: 판매 단가(정수 원). 초안은 비어도 저장되고(NULL) 확정은 모든 품목에 단가가 있어야 한다. 확정 뒤에는 품목이 바뀌지 않는다.
    unit_price = models.BigIntegerField(null=True)
    # 2.0 기능 6: 지금까지 출고한 수량. 출고 건 쓰기(주문 행 잠금 아래)만 올린다. 잔량은 quantity - shipped_quantity다.
    # 열 기본값(db_default)이 있어야 배포 창에 새 열을 모르는 옛 코드가 품목을 써도 실패하지 않는다(2.0 계획 E2-3).
    shipped_quantity = models.IntegerField(default=0, db_default=0)
    # 2.0 기능 7: 지금까지 반품한 수량. 반품 건 쓰기(주문 행 잠금 아래)만 올린다. 반품 가능 수량은 shipped_quantity - returned_quantity다.
    # 열 기본값(db_default)이 있어 배포 창에 새 열을 모르는 옛 코드가 품목을 써도 실패하지 않는다.
    returned_quantity = models.IntegerField(default=0, db_default=0)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(unit_price__isnull=True) | models.Q(unit_price__gte=0),
                name="order_line_unit_price_nonnegative",
            ),
            models.CheckConstraint(
                condition=models.Q(shipped_quantity__gte=0) & models.Q(shipped_quantity__lte=models.F("quantity")),
                name="order_line_shipped_quantity_range",
            ),
            models.CheckConstraint(
                condition=models.Q(returned_quantity__gte=0) & models.Q(returned_quantity__lte=models.F("shipped_quantity")),
                name="order_line_returned_quantity_range",
            ),
            models.CheckConstraint(
                condition=models.Q(quantity__gte=1) & models.Q(quantity__lte=MAX_LINE_QUANTITY),
                name="order_line_quantity_range",
            ),
            models.CheckConstraint(
                condition=models.Q(position__gte=1) & models.Q(position__lte=MAX_LINES),
                name="order_line_position_range",
            ),
            models.UniqueConstraint(fields=["org", "order", "product"], name="order_line_order_product_uniq"),
            # StockMovement의 (org_id, product_id, order_line_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "product", "id"], name="order_line_org_product_id_uniq"),
            # ShipmentLine과 OrderReturnLine의 (org_id, order_line_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="order_line_org_id_uniq"),
        ]


class Shipment(models.Model):
    """출고 건(2.0 기능 6). 주문의 출고 한 번이다. 지금은 전량 출고가 주문마다 한 건을 만든다.

    번호는 SH-{UTC 연도}-{6자리}이고 조직별, 해마다 1부터다(config.numbering). 번호를 만드는 쓰기는 조직 행을 먼저 잠근다.
    (org_id, order_id) -> sales_salesorder (org_id, id), (org_id, shipped_by_user_id) -> Membership 복합 FK는 마이그레이션의 RunSQL이 건다.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    shipment_no = models.CharField(max_length=32)
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="shipments")
    shipped_at = models.DateTimeField()
    shipped_by_user = models.ForeignKey(User, on_delete=models.PROTECT, related_name="+")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["org", "shipment_no"], name="shipment_org_shipment_no_uniq"),
            # ShipmentLine과 StockMovement의 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="shipment_org_id_uniq"),
        ]


class ShipmentLine(models.Model):
    """출고 품목: 출고 건 하나가 주문 품목 하나에서 내보낸 수량(1 이상). 한 출고 건에 같은 주문 품목은 한 번이다.

    출고 품목이 출고 건과 같은 주문의 품목이라는 것은 서비스와 원장 불변식 테스트(assert_books_balance)가 지킨다(2.0 계획 E2-4).
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    shipment = models.ForeignKey(Shipment, on_delete=models.PROTECT, related_name="lines")
    order_line = models.ForeignKey(OrderLine, on_delete=models.PROTECT, related_name="shipment_lines")
    quantity = models.IntegerField()

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gte=1), name="shipment_line_quantity_positive"),
            models.UniqueConstraint(fields=["shipment", "order_line"], name="shipment_line_shipment_order_line_uniq"),
        ]


class OrderReturn(models.Model):
    """반품 건(2.0 기능 7). 출고된 주문의 반품 한 번이다. 등록한 반품은 취소하지 않는다(7-G, 잘못 올린 재고는 재고 조정).

    번호는 RT-{UTC 연도}-{6자리}이고 조직별, 해마다 1부터다(config.numbering). 번호를 만드는 쓰기는 조직 행을 먼저 잠근다.
    (org_id, order_id) -> sales_salesorder (org_id, id), (org_id, created_by_user_id) -> Membership 복합 FK는 마이그레이션의 RunSQL이 건다.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    return_no = models.CharField(max_length=32)
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="returns")
    reason = models.CharField(max_length=16, choices=ReturnReason.choices)
    note = models.CharField(max_length=MAX_RETURN_NOTE, null=True)
    created_by_user = models.ForeignKey(User, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["org", "return_no"], name="order_return_org_return_no_uniq"),
            # OrderReturnLine과 StockMovement의 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="order_return_org_id_uniq"),
            models.CheckConstraint(condition=models.Q(reason__in=ReturnReason.values), name="order_return_reason_valid"),
            # 사유 「기타」는 메모가 있다. 메모는 있다면 1자 이상이다(빈 메모는 NULL로 저장한다).
            models.CheckConstraint(
                condition=(models.Q(reason="OTHER", note__isnull=False) | ~models.Q(reason="OTHER"))
                & (models.Q(note__isnull=True) | models.Q(GreaterThanOrEqual(Length("note"), 1))),
                name="order_return_note_rules",
            ),
        ]
        indexes = [
            models.Index(fields=["org", "order", "created_at"], name="order_return_org_order_idx"),
        ]


class OrderReturnLine(models.Model):
    """반품 품목: 반품 건 하나가 주문 품목 하나에서 되돌린 수량(1 이상). 한 반품 건에 같은 주문 품목은 한 번이다.

    반품 품목이 반품 건과 같은 주문의 품목이라는 것은 서비스와 원장 불변식 테스트(assert_books_balance)가 지킨다(출고 품목과 같다).
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    order_return = models.ForeignKey(OrderReturn, on_delete=models.PROTECT, related_name="lines")
    order_line = models.ForeignKey(OrderLine, on_delete=models.PROTECT, related_name="return_lines")
    quantity = models.IntegerField()

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gte=1), name="order_return_line_quantity_positive"),
            models.UniqueConstraint(fields=["order_return", "order_line"], name="order_return_line_return_order_line_uniq"),
        ]
