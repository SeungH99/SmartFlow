import uuid

from django.db import models
from django.db.models.functions import Upper

from organizations.models import Organization


def normalize_sku(value):
    """SKU의 모든 공백을 지우고 대문자로 바꾼다. 모델 저장 경로와 시드가 함께 쓴다."""
    return "".join(value.split()).upper()


class Product(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    sku = models.CharField(max_length=64)
    name = models.CharField(max_length=200)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["org", "sku"], name="product_org_sku_uniq"),
            # 복합 FK(StockBalance, Receipt, StockMovement, OrderLine)의 참조 대상이다.
            models.UniqueConstraint(fields=["org", "id"], name="product_org_id_uniq"),
            models.CheckConstraint(
                condition=models.Q(sku=Upper("sku")) & models.Q(sku__regex=r"^\S+$"),
                name="product_sku_normalized",
            ),
        ]

    def save(self, *args, **kwargs):
        self.sku = normalize_sku(self.sku)
        # update_fields에 sku가 있으면 정규화한 값이 저장된다. 없으면 sku는 저장하지 않으므로 그대로 둔다.
        super().save(*args, **kwargs)
