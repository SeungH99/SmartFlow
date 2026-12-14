import uuid

from django.db import models
from django.db.models.functions import Now

from catalog.models import Product
from organizations.models import Organization, User

# 잔고와 수량의 저장 상한(PostgreSQL integer 최댓값). ERD 3절의 행 단위 검사 값이다.
STOCK_LIMIT = 2147483647

# 재고 조정 메모의 글자 수 상한(확정 취소 메모 sales.models.MAX_CANCEL_NOTE와 같다).
MAX_ADJUST_NOTE = 200


class StockBalance(models.Model):
    pk = models.CompositePrimaryKey("org_id", "product_id")
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    product = models.ForeignKey(Product, on_delete=models.PROTECT)
    # bigint로 두어 상한 위반이 정수 범위 오류가 아니라 이름 있는 CHECK 위반으로 거절되게 한다.
    on_hand = models.BigIntegerField(default=0)
    reserved = models.BigIntegerField(default=0)
    updated_at = models.DateTimeField(db_default=Now())

    class Meta:
        indexes = [
            # 대시보드 판매 불가 영역(판매 가능 0 = 실재고와 예약이 같다, 갱신이 최근인 순, 1.0 계획 Eng Review E4).
            models.Index(
                fields=["org", "-updated_at"],
                condition=models.Q(on_hand=models.F("reserved")),
                name="stock_balance_org_zero_idx",
            ),
        ]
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
    # 1.0 기능 7: 매입 단가(정수 원). 새 입고는 서비스와 API가 필수로 받는다. 기존 행은 NULL로 남는다.
    unit_cost = models.BigIntegerField(null=True)
    # 2.0 기능 1(I-7): 이 입고가 채운 발주 품목(발주 없는 입고는 NULL, 1-B). 열 이름은 purchase_order_line_id이고 db_constraint=False라 Django는 단일 열 FK를 만들지 않는다.
    # 무결성은 복합 FK receipt_org_product_po_line_fk(inventory 0013의 RunSQL)가 조직과 상품이 같은 품목만 가리키게 한다(MATCH SIMPLE이라 NULL이면 검사하지 않는다).
    purchase_order_line = models.ForeignKey(
        "purchasing.PurchaseOrderLine",
        null=True,
        on_delete=models.PROTECT,
        db_constraint=False,
        db_index=False,
        related_name="receipts",
    )

    class Meta:
        indexes = [
            # 발주 상세의 연결된 입고 목록과 복합 FK의 삭제 검사(발주 품목 삭제가 입고 전체를 읽지 않게 한다). 연결 입고만 담는다.
            models.Index(
                fields=["org", "purchase_order_line"],
                condition=models.Q(purchase_order_line__isnull=False),
                name="receipt_org_po_line_idx",
            ),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gte=1), name="receipt_quantity_positive"),
            models.CheckConstraint(
                condition=models.Q(unit_cost__isnull=True) | models.Q(unit_cost__gte=0),
                name="receipt_unit_cost_nonnegative",
            ),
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
    # 1.0 기능 3: 실사 수량으로 실재고를 맞춘다(실재고 ±n, 예약 0, 출처 없음). 사유와 메모가 이력에 남는다.
    ADJUST = "ADJUST"
    # 2.0 기능 7: 출고한 만큼 실재고로 되돌린다(실재고 +n, 예약 0, 출처는 주문 품목과 반품 건). 반품 건 안에서 품목 행당 하나(stock_movement_return_uniq).
    RETURN = "RETURN"


class AdjustReason(models.TextChoices):
    """재고 조정 사유(1.0 계획 3-D의 필수 선택 4가지). 화면 문구는 기초재고, 실사 차이, 파손·분실, 기타다."""

    OPENING_STOCK = "OPENING_STOCK"
    COUNT_DIFF = "COUNT_DIFF"
    DAMAGE_LOSS = "DAMAGE_LOSS"
    OTHER = "OTHER"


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
    # 2.0 기능 6: SHIP 행이 속한 출고 건. 열은 shipment_id이고 db_constraint=False라 Django는 단일 열 FK를 만들지 않는다.
    # 무결성은 복합 FK stock_movement_org_shipment_fk(inventory 0008의 RunSQL)가 조직 격리까지 맡는다.
    # SHIP은 출고 건이 있다는 CHECK(stock_movement_ship_has_shipment)는 I-5(반품)가 건다(2.0 계획 E2-3): I-3 이후 코드는 모든 SHIP 행에 출고 건을 쓴다.
    shipment = models.ForeignKey(
        "sales.Shipment", null=True, on_delete=models.PROTECT, db_constraint=False, db_index=False
    )
    # 2.0 기능 7: RETURN 행이 속한 반품 건(RETURN에만 있다, stock_movement_return_record_matches_type). 열은 return_record_id이고 db_constraint=False라
    # Django는 단일 열 FK를 만들지 않는다. 무결성은 복합 FK stock_movement_org_return_record_fk(inventory 0011의 RunSQL)가 조직 격리까지 맡는다.
    return_record = models.ForeignKey(
        "sales.OrderReturn", null=True, on_delete=models.PROTECT, db_constraint=False, db_index=False
    )
    # ADJUST에만 있다(stock_movement_adjust_detail). 사유 「기타」는 메모가 꼭 있다.
    adjust_reason = models.CharField(max_length=16, null=True)
    adjust_note = models.CharField(max_length=MAX_ADJUST_NOTE, null=True)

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
                    | models.Q(
                        type="RETURN",
                        receipt__isnull=True,
                        order_line__isnull=False,
                        on_hand_delta__gt=0,
                        reserved_delta=0,
                    )
                    | (
                        models.Q(
                            type="ADJUST",
                            receipt__isnull=True,
                            order_line__isnull=True,
                            reserved_delta=0,
                        )
                        & (models.Q(on_hand_delta__lt=0) | models.Q(on_hand_delta__gt=0))
                    )
                ),
                name="stock_movement_type_source_deltas",
            ),
            # 사유와 메모는 ADJUST에만 있고, ADJUST는 사유가 있다. 사유 「기타」는 메모가 있다.
            models.CheckConstraint(
                condition=(
                    models.Q(
                        type="ADJUST",
                        adjust_reason__isnull=False,
                        adjust_reason__in=AdjustReason.values,
                    )
                    & (~models.Q(adjust_reason="OTHER") | models.Q(adjust_note__isnull=False))
                )
                | (~models.Q(type="ADJUST") & models.Q(adjust_reason__isnull=True, adjust_note__isnull=True)),
                name="stock_movement_adjust_detail",
            ),
            # 2.0 I-5(E2-3 5단계): SHIP은 출고 건이 있다. I-3 이후 코드(배포 창에 돌 수 있는 이전 main 포함)는 모든 SHIP 행에 shipment_id를 쓴다.
            models.CheckConstraint(
                condition=~models.Q(type="SHIP") | models.Q(shipment__isnull=False),
                name="stock_movement_ship_has_shipment",
            ),
            # 2.0 기능 7: RETURN은 반품 건이 있고, 다른 유형은 반품 건이 없다. 옛 코드가 쓰는 다섯 유형은 return_record_id 열을 모르므로 항상 NULL이다.
            models.CheckConstraint(
                condition=models.Q(type="RETURN", return_record__isnull=False)
                | (~models.Q(type="RETURN") & models.Q(return_record__isnull=True)),
                name="stock_movement_return_record_matches_type",
            ),
            models.UniqueConstraint(
                fields=["org", "receipt", "type"],
                condition=models.Q(receipt__isnull=False),
                name="stock_movement_receipt_type_uniq",
            ),
            # RESERVE와 RELEASE는 품목 행당 하나다. SHIP은 출고 건마다 하나라서 아래 유일 제약이 따로 맡는다(2.0 계획 E2-4).
            models.UniqueConstraint(
                fields=["org", "order_line", "type"],
                condition=models.Q(type__in=["RESERVE", "RELEASE"]),
                name="stock_movement_order_line_type_uniq",
            ),
            models.UniqueConstraint(
                fields=["org", "order_line", "shipment"],
                condition=models.Q(type="SHIP"),
                name="stock_movement_ship_uniq",
                # 출고 건이 없는 SHIP 행(옛 코드가 쓴 행)도 품목당 하나만 허용한다. 옛 유일 제약이 막던 이중 출고를 계속 막는다.
                nulls_distinct=False,
            ),
            # 같은 품목에 반품이 여러 번 있을 수 있으므로 RETURN은 반품 건마다 품목당 하나다(2.0 계획 E2-4).
            models.UniqueConstraint(
                fields=["org", "order_line", "return_record"],
                condition=models.Q(type="RETURN"),
                name="stock_movement_return_uniq",
            ),
        ]
        indexes = [
            models.Index(fields=["org", "-occurred_at", "-id"], name="stock_mv_org_time_idx"),
            models.Index(
                fields=["org", "product", "-occurred_at", "-id"], name="stock_mv_org_product_time_idx"
            ),
            # 복합 FK stock_movement_org_shipment_fk를 받치는 인덱스(출고 건 삭제와 PROTECT 검사가 원장 전체를 읽지 않게).
            models.Index(
                fields=["org", "shipment"],
                condition=models.Q(shipment__isnull=False),
                name="stock_mv_org_shipment_idx",
            ),
            # 복합 FK stock_movement_org_return_record_fk를 받치는 인덱스(같은 이유).
            models.Index(
                fields=["org", "return_record"],
                condition=models.Q(return_record__isnull=False),
                name="stock_mv_org_return_idx",
            ),
        ]
