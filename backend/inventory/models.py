import uuid

from django.db import models
from django.db.models.functions import Now

from catalog.models import Product
from organizations.models import Organization, User

# 잔고와 수량의 저장 상한(PostgreSQL integer 최댓값). ERD 3절의 행 단위 검사 값이다.
STOCK_LIMIT = 2147483647


class StockBalance(models.Model):
    pk = models.CompositePrimaryKey("org_id", "product_id")
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    # bigint로 두어 상한 위반이 정수 범위 오류가 아니라 이름 있는 CHECK 위반으로 거절되게 한다.
    on_hand = models.BigIntegerField(default=0)
    reserved = models.BigIntegerField(default=0)
    updated_at = models.DateTimeField(db_default=Now())

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(reserved__gte=0)
                & models.Q(reserved__lte=models.F("on_hand"))
                & models.Q(on_hand__lte=STOCK_LIMIT),
                name="stock_balance_bounds",
            ),
        ]


class Receipt(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    # RC-{UTC 연도}-{6자리}. 조직별, 해마다 1부터(inventory.services.next_receipt_no).
    receipt_no = models.CharField(max_length=32)
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    quantity = models.IntegerField()
    received_by_user = models.ForeignKey(User, on_delete=models.PROTECT)
    received_at = models.DateTimeField(db_default=Now())

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gte=1), name="receipt_quantity_positive"),
            models.UniqueConstraint(fields=["org", "receipt_no"], name="receipt_org_receipt_no_uniq"),
            # StockMovement의 (org_id, product_id, receipt_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "product", "id"], name="receipt_org_product_id_uniq"),
        ]


class MovementType(models.TextChoices):
    RECEIPT = "RECEIPT"
    RESERVE = "RESERVE"
    SHIP = "SHIP"
    # 1.0: 확정 취소가 품목마다 예약을 푼다(예약 -n, 실재고 0). 품목 행당 하나(stock_movement_order_line_type_uniq).
    RELEASE = "RELEASE"


class StockMovement(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    type = models.CharField(max_length=7, choices=MovementType.choices)
    on_hand_delta = models.IntegerField()
    reserved_delta = models.IntegerField()
    actor_user = models.ForeignKey(User, on_delete=models.PROTECT)
    occurred_at = models.DateTimeField(db_default=Now())
    receipt = models.ForeignKey(Receipt, null=True, on_delete=models.PROTECT)
    # 열 이름은 order_line_id다. db_constraint=False라 Django는 단일 열 FK를 만들지 않고,
    # 무결성은 복합 FK stock_movement_org_product_order_line_fk(inventory 0002의 RunSQL)가 맡는다.
    # 단일 열 인덱스도 만들지 않는다(조회는 부분 유일 인덱스 (org_id, order_line_id, type)가 맡는다).
    # db_index=False를 적어 마이그레이션 상태와 실제 DB가 같게 한다.
    order_line = models.ForeignKey(
        "sales.OrderLine", null=True, on_delete=models.PROTECT, db_constraint=False, db_index=False
    )

    class Meta:
        constraints = [
            # ERD 3절 원장 유형 표: 출처와 두 변화량의 조합.
            models.CheckConstraint(
                condition=(
                    models.Q(
                        type="RECEIPT",
                        receipt__isnull=False,
                        order_line__isnull=True,
                        on_hand_delta__gt=0,
                        reserved_delta=0,
                    )
                    | models.Q(
                        type="RESERVE",
                        receipt__isnull=True,
                        order_line__isnull=False,
                        on_hand_delta=0,
                        reserved_delta__gt=0,
                    )
                    | models.Q(
                        type="SHIP",
                        receipt__isnull=True,
                        order_line__isnull=False,
                        on_hand_delta__lt=0,
                        reserved_delta=models.F("on_hand_delta"),
                    )
                    | models.Q(
                        type="RELEASE",
                        receipt__isnull=True,
                        order_line__isnull=False,
                        on_hand_delta=0,
                        reserved_delta__lt=0,
                    )
                ),
                name="stock_movement_type_source_deltas",
            ),
            models.UniqueConstraint(
                fields=["org", "receipt", "type"],
                condition=models.Q(receipt__isnull=False),
                name="stock_movement_receipt_type_uniq",
            ),
            models.UniqueConstraint(
                fields=["org", "order_line", "type"],
                condition=models.Q(order_line__isnull=False),
                name="stock_movement_order_line_type_uniq",
            ),
        ]
        indexes = [
            models.Index(fields=["org", "-occurred_at", "-id"], name="stock_mv_org_time_idx"),
            models.Index(
                fields=["org", "product", "-occurred_at", "-id"], name="stock_mv_org_product_time_idx"
            ),
        ]
