import django.db.models.deletion
from django.db import migrations, models

# 2.0 I-3 2단계(2.0 계획 E2-3): StockMovement.shipment(null 허용)와 복합 FK. 열 이름은 shipment_id이고 db_constraint=False라 Django는 단일 열 FK를
# 만들지 않는다. 대신 (org_id, shipment_id) -> sales_shipment (org_id, id) 복합 FK를 RunSQL로 건다(order_line_id와 같은 방식, inventory 0002).
# 기본 NO ACTION이고 열 일부가 NULL이면 검사하지 않는 기본(MATCH SIMPLE)이라 shipment_id가 빈 행(입고, 예약, 옛 코드가 쓴 출고)은 검사하지 않는다.
# SHIP 행에 출고 건이 꼭 있어야 한다는 CHECK는 걸지 않는다: 배포 스크립트가 DB를 되돌리지 않아, 되돌아간 옛 코드의 출고가 CHECK 위반(500)이 된다.
ADD_SHIPMENT_FK = (
    "ALTER TABLE inventory_stockmovement ADD CONSTRAINT stock_movement_org_shipment_fk "
    "FOREIGN KEY (org_id, shipment_id) REFERENCES sales_shipment (org_id, id)"
)
DROP_SHIPMENT_FK = "ALTER TABLE inventory_stockmovement DROP CONSTRAINT stock_movement_org_shipment_fk"


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0007_dashboard_indexes'),
        ('sales', '0006_shipment'),
    ]

    operations = [
        migrations.AddField(
            model_name='stockmovement',
            name='shipment',
            field=models.ForeignKey(db_constraint=False, db_index=False, null=True, on_delete=django.db.models.deletion.PROTECT, to='sales.shipment'),
        ),
        migrations.RunSQL(sql=ADD_SHIPMENT_FK, reverse_sql=DROP_SHIPMENT_FK),
        # 복합 FK를 받치는 인덱스. 출고 건 삭제(NO ACTION 검사, Django PROTECT)가 원장 전체를 읽지 않게 한다.
        migrations.AddIndex(
            model_name='stockmovement',
            index=models.Index(condition=models.Q(('shipment__isnull', False)), fields=['org', 'shipment'], name='stock_mv_org_shipment_idx'),
        ),
    ]
