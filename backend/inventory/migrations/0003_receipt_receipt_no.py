import datetime

from django.db import migrations, models

# Receipt.receipt_no를 더한다. 세 단계다: 빈 문자열 기본값으로 열을 만들고(기본값은 상태에 남기지 않는다),
# 기존 행에 번호를 채우고, (org_id, receipt_no) 유일 제약을 건다. 유일 제약을 마지막에 걸어야
# 채우기 전에 모든 행이 같은 빈 값을 갖는 순간이 제약에 걸리지 않는다.
# 번호 규칙은 inventory.services.next_receipt_no와 같다: RC-{UTC 연도}-{6자리}, 조직별, 해마다 1부터.
# 기존 행은 received_at, id 순서(생성 순서)로 채운다. 되돌릴 때는 열과 제약만 지우므로 채우기는 되돌릴 일이 없다.
PREFIX = "RC"
DIGITS = 6
MAX_SEQUENCE = 999999


def fill_receipt_numbers(apps, schema_editor):
    Receipt = apps.get_model("inventory", "Receipt")
    database = schema_editor.connection.alias
    counters = {}
    rows = Receipt.objects.using(database).order_by("org_id", "received_at", "id").values_list("id", "org_id", "received_at")
    for receipt_id, org_id, received_at in rows.iterator():
        year = received_at.astimezone(datetime.timezone.utc).year
        sequence = counters.get((org_id, year), 0) + 1
        if sequence > MAX_SEQUENCE:
            raise RuntimeError(f"receipt_no_sequence_exhausted org={org_id} year={year}")
        counters[(org_id, year)] = sequence
        Receipt.objects.using(database).filter(id=receipt_id).update(
            receipt_no=f"{PREFIX}-{year:04d}-{sequence:0{DIGITS}d}"
        )


class Migration(migrations.Migration):

    dependencies = [
        ("inventory", "0002_stockmovement_order_line_fk"),
    ]

    operations = [
        migrations.AddField(
            model_name="receipt",
            name="receipt_no",
            field=models.CharField(default="", max_length=32),
            preserve_default=False,
        ),
        migrations.RunPython(fill_receipt_numbers, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="receipt",
            constraint=models.UniqueConstraint(fields=("org", "receipt_no"), name="receipt_org_receipt_no_uniq"),
        ),
    ]
