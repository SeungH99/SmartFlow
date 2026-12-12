import uuid

from django.db import models
from django.db.models.functions import Now, Upper

from organizations.models import Organization


def normalize_sku(value):
    """SKU의 모든 공백을 지우고 대문자로 바꾼다. 모델 저장 경로와 시드가 함께 쓴다."""
    return "".join(value.split()).upper()


class Product(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    sku = models.CharField(max_length=64)
    name = models.CharField(max_length=200)
    # 1.0 기능 2: 사용 안 함 상품은 SKU 선택, 재고 기본 목록에서 빠지고 확정이 막힌다(409 PRODUCT_INACTIVE). 예약이 남은 상품은 끌 수 없다.
    is_active = models.BooleanField(default=True, db_default=True)
    created_at = models.DateTimeField(db_default=Now())
    # 1.0 기능 7: 기본 판매가(정수 원, 선택). 주문 초안에서 SKU를 고를 때 품목 단가의 시작값으로만 쓰이고 이미 저장된 단가를 바꾸지 않는다.
    default_price = models.BigIntegerField(null=True)
    # 기본 매입가(정수 원, 선택). 입고에서 매입 단가를 생략하면 이 값을 쓴다. 기본 판매가와 따로 둔다(판매가로 매입을 채우면 매출과 매입 비교가 틀어진다).
    default_cost = models.BigIntegerField(null=True)
    # 2.0 기능 3: 안전재고(개). 0이면 재고 부족 알림을 쓰지 않는다. 판매 가능(on_hand - reserved)이 이 값보다 작으면 부족이다.
    # db_default 0: 배포 중 이전 코드가 이 열을 모른 채 상품을 만들어도 INSERT가 통한다(배포 스크립트는 DB를 되돌리지 않는다).
    safety_stock = models.IntegerField(default=0, db_default=0)

    class Meta:
        indexes = [
            # 상품 화면의 최신순 목록(keyset created_at DESC, id DESC).
            models.Index(fields=["org", "-created_at", "-id"], name="product_org_created_idx"),
        ]
        constraints = [
            models.UniqueConstraint(fields=["org", "sku"], name="product_org_sku_uniq"),
            # 복합 FK(StockBalance, Receipt, StockMovement, OrderLine)의 참조 대상이다.
            models.UniqueConstraint(fields=["org", "id"], name="product_org_id_uniq"),
            models.CheckConstraint(
                condition=models.Q(sku=Upper("sku")) & models.Q(sku__regex=r"^\S+$"),
                name="product_sku_normalized",
            ),
            # NULL이면 검사하지 않는다(기본 판매가 없음). 값이 있으면 0 이상이다.
            models.CheckConstraint(
                condition=models.Q(default_price__isnull=True) | models.Q(default_price__gte=0),
                name="product_default_price_nonnegative",
            ),
            # 기본 매입가도 같다: NULL이면 검사하지 않고, 값이 있으면 0 이상이다.
            models.CheckConstraint(
                condition=models.Q(default_cost__isnull=True) | models.Q(default_cost__gte=0),
                name="product_default_cost_nonnegative",
            ),
            # 안전재고는 0 이상이고 재고 수량 상한(inventory.models.STOCK_LIMIT, int4 최댓값)을 넘지 않는다.
            models.CheckConstraint(
                condition=models.Q(safety_stock__gte=0) & models.Q(safety_stock__lte=2147483647),
                name="product_safety_stock_range",
            ),
        ]

    def save(self, *args, **kwargs):
        self.sku = normalize_sku(self.sku)
        # update_fields에 sku가 있으면 정규화한 값이 저장된다. 없으면 sku는 저장하지 않으므로 그대로 둔다.
        super().save(*args, **kwargs)
