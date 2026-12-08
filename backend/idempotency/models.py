import uuid

from django.db import models
from django.db.models.functions import Now

from organizations.models import Organization, User


class IdempotencyRecord(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    user = models.ForeignKey(User, on_delete=models.PROTECT)
    operation = models.CharField(max_length=64)
    # 생성 명령은 고정값 "collection", 편집과 확정과 출고는 정규화한 주문 UUID 문자열이다.
    target_key = models.CharField(max_length=64)
    key = models.UUIDField()
    request_hash = models.CharField(max_length=64)
    # 두 응답 열은 키를 선점한 트랜잭션 안에서만 함께 비어 있을 수 있다.
    response_status = models.PositiveSmallIntegerField(null=True)
    response_body = models.JSONField(null=True)
    created_at = models.DateTimeField(db_default=Now())

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["org", "user", "operation", "target_key", "key"],
                name="idempotency_scope_uniq",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(response_status__isnull=True, response_body__isnull=True)
                    # response_status가 NULL이면 IN이 NULL이 되어 CHECK가 통과하므로 isnull=False를 함께 둔다.
                    | models.Q(
                        response_status__isnull=False,
                        response_status__in=[200, 201, 409],
                        response_body__isnull=False,
                    )
                ),
                name="idempotency_response_together",
            ),
        ]
