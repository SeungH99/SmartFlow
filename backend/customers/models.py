import uuid

from django.db import models
from django.db.models.functions import Now

from organizations.models import Organization

MAX_NAME_LENGTH = 200
MAX_CONTACT_NAME_LENGTH = 100
MAX_CONTACT_MEMO_LENGTH = 500


class Customer(models.Model):
    """거래처(1.0 기능 4). 주문에 붙이는 선택 항목이다. 지우는 기능은 없고 사용 안 함으로 바꾼다.

    사용 안 함 거래처는 주문 초안에서 새로 고를 수 없다. 이미 주문에 붙은 거래처는 그대로 남는다.
    담당자와 연락처 메모는 비어 있을 수 있어 빈 문자열로 둔다(API도 빈 문자열로 돌려준다).
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    name = models.CharField(max_length=MAX_NAME_LENGTH)
    contact_name = models.CharField(max_length=MAX_CONTACT_NAME_LENGTH, blank=True, default="", db_default="")
    contact_memo = models.CharField(max_length=MAX_CONTACT_MEMO_LENGTH, blank=True, default="", db_default="")
    is_active = models.BooleanField(default=True, db_default=True)
    created_at = models.DateTimeField(db_default=Now())

    class Meta:
        indexes = [
            # 거래처 화면과 선택 모달의 최신순 목록(keyset created_at DESC, id DESC).
            models.Index(fields=["org", "-created_at", "-id"], name="customer_org_created_idx"),
        ]
        constraints = [
            # 이름은 조직 안에서 하나뿐이다. 대소문자를 구별한다(ABC상사와 abc상사는 다른 이름, 2026-12-11 사용자 결정).
            models.UniqueConstraint(fields=["org", "name"], name="customer_org_name_uniq"),
            # SalesOrder의 (org_id, customer_id) 복합 FK가 참조한다.
            models.UniqueConstraint(fields=["org", "id"], name="customer_org_id_uniq"),
            models.CheckConstraint(condition=~models.Q(name=""), name="customer_name_not_blank"),
        ]
