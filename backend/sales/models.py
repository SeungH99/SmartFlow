import uuid

from django.db import models
from django.db.models.functions import Now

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


# 확정 취소 사유 메모의 상한(글자 수).
MAX_CANCEL_NOTE = 200


class SalesOrder(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    order_no = models.CharField(max_length=32)
    status = models.CharField(max_length=9, choices=OrderStatus.choices)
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

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["org", "order_no"], name="sales_order_org_order_no_uniq"),
            # OrderLine의 (org_id, order_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="sales_order_org_id_uniq"),
            models.CheckConstraint(condition=models.Q(status__in=OrderStatus.values), name="sales_order_status_valid"),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="sales_order_version_positive"),
            # ERD 3절: 상태별 시각과 출고자 열의 조합. 모든 nullable 열에 IS NULL/IS NOT NULL을 적어 NULL이 검사를 통과시키지 않게 한다.
            # 1.0: CANCELLED는 확정된 적이 있고(confirmed_at) 출고된 적이 없으며(shipped_*) 취소 시각과 취소한 사람이 있다.
            # cancel_note는 선택이라 CANCELLED에서만 값을 가질 수 있다.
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
                    )
                    | models.Q(
                        status="CONFIRMED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=True,
                        shipped_by_user__isnull=True,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                    )
                    | models.Q(
                        status="SHIPPED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=False,
                        shipped_by_user__isnull=False,
                        cancelled_at__isnull=True,
                        cancelled_by_user__isnull=True,
                        cancel_note__isnull=True,
                    )
                    | models.Q(
                        status="CANCELLED",
                        confirmed_at__isnull=False,
                        shipped_at__isnull=True,
                        shipped_by_user__isnull=True,
                        cancelled_at__isnull=False,
                        cancelled_by_user__isnull=False,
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

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(unit_price__isnull=True) | models.Q(unit_price__gte=0),
                name="order_line_unit_price_nonnegative",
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
        ]
