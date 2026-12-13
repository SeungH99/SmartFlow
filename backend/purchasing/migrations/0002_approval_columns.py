# 2.0 I-8(발주 승인): 승인 열을 더하고 상태 CHECK 둘을 걷어 낸다(새 CHECK는 0004가 건다). 순서가 이렇게 셋으로 나뉜 까닭(2.0 계획 E2-3):
# PostgreSQL은 같은 트랜잭션에서 행을 바꾼 뒤 같은 테이블을 ALTER하면 "pending trigger events"로 실패한다. 그래서 스키마(0002), 데이터(0003), 제약(0004)을 따로 적용한다.
# 새 열은 모두 NULL 허용이라 옛 코드가 이 열을 이름 짓지 않고 INSERT해도 통과한다. 발주 테이블은 I-6이 만든 새 테이블이라 main(purchasing을 모르는 코드)과도 충돌하지 않는다.
# 행위자 열(승인 요청자, 승인자, 반려한 사람)은 작성자와 같은 (org_id, user_id) -> organizations_membership 복합 FK를 RunSQL로 건다(NULL이면 검사하지 않는 기본).
from django.conf import settings
import django.db.models.deletion
from django.db import migrations, models

COMPOSITE_FOREIGN_KEYS = [
    ("po_org_submitted_by_membership_fk", "(org_id, submitted_by_user_id)"),
    ("po_org_approved_by_membership_fk", "(org_id, approved_by_user_id)"),
    ("po_org_rejected_by_membership_fk", "(org_id, rejected_by_user_id)"),
]


def add_sql():
    return [
        f"ALTER TABLE purchasing_purchaseorder ADD CONSTRAINT {name} FOREIGN KEY {columns} "
        "REFERENCES organizations_membership (org_id, user_id)"
        for name, columns in COMPOSITE_FOREIGN_KEYS
    ]


def drop_sql():
    return [f"ALTER TABLE purchasing_purchaseorder DROP CONSTRAINT {name}" for name, _ in reversed(COMPOSITE_FOREIGN_KEYS)]


class Migration(migrations.Migration):

    dependencies = [
        ('purchasing', '0001_initial'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name='purchaseorder',
            name='purchase_order_status_valid',
        ),
        migrations.RemoveConstraint(
            model_name='purchaseorder',
            name='purchase_order_state_columns',
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='approval_threshold',
            field=models.BigIntegerField(null=True),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='approved_at',
            field=models.DateTimeField(null=True),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='approved_by_user',
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='reject_note',
            field=models.CharField(max_length=200, null=True),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='rejected_at',
            field=models.DateTimeField(null=True),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='rejected_by_user',
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='requires_approval',
            field=models.BooleanField(null=True),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='submitted_at',
            field=models.DateTimeField(null=True),
        ),
        migrations.AddField(
            model_name='purchaseorder',
            name='submitted_by_user',
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AlterField(
            model_name='purchaseorder',
            name='status',
            field=models.CharField(choices=[('DRAFT', 'Draft'), ('PENDING_APPROVAL', 'Pending Approval'), ('REJECTED', 'Rejected'), ('ORDERED', 'Ordered'), ('PARTIALLY_RECEIVED', 'Partially Received'), ('RECEIVED', 'Received'), ('CLOSED', 'Closed'), ('CANCELLED', 'Cancelled')], max_length=24),
        ),
        migrations.RunSQL(sql=add_sql(), reverse_sql=drop_sql()),
    ]
