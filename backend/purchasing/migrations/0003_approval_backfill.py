# 2.0 I-8: 이미 확정된 발주(I-6이 승인 없이 ORDERED로 보낸 행)에 요청 열을 채운다. 승인이 필요하지 않았던 것으로 본다(requires_approval = false).
# 요청 시각과 사람은 확정 시각과 사람이고 기준 금액은 없었으므로 NULL이다. 데이터만 바꾸고 테이블 구조는 건드리지 않는다(0002 설명 참고).
# 되돌리기: 열을 지우는 0002가 처리하므로 여기서는 하지 않는다. 다만 승인 대기나 반려 행이 있으면 그 상태를 옛 CHECK가 받지 못하므로 이유를 알리고 멈춘다.
from django.db import migrations


def refuse_if_approval_rows_exist(apps, schema_editor):
    PurchaseOrder = apps.get_model("purchasing", "PurchaseOrder")
    count = PurchaseOrder.objects.filter(status__in=["PENDING_APPROVAL", "REJECTED"]).count()
    if count:
        raise RuntimeError(
            f"승인 대기나 반려 상태의 발주가 {count}건 있어 되돌릴 수 없습니다. 먼저 처리하거나 지운 뒤 다시 시도하세요."
        )


class Migration(migrations.Migration):

    dependencies = [
        ('purchasing', '0002_approval_columns'),
    ]

    operations = [
        migrations.RunPython(migrations.RunPython.noop, reverse_code=refuse_if_approval_rows_exist),
        migrations.RunSQL(
            sql=(
                "UPDATE purchasing_purchaseorder SET requires_approval = false, submitted_at = ordered_at, "
                "submitted_by_user_id = ordered_by_user_id WHERE ordered_at IS NOT NULL"
            ),
            reverse_sql=migrations.RunSQL.noop,
        ),
    ]
