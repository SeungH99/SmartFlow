import django.db.models.deletion
from django.db import migrations, models

# 2.0 I-5 2단계(2.0 계획 E2-3, E2-4): StockMovement.return_record(null 허용)와 복합 FK, 원장 유형 RETURN. 열 이름은 return_record_id이고 db_constraint=False라
# Django는 단일 열 FK를 만들지 않는다. 대신 (org_id, return_record_id) -> sales_orderreturn (org_id, id) 복합 FK를 RunSQL로 건다(shipment_id와 같은 방식, inventory 0008).
# 기본 NO ACTION이고 열 일부가 NULL이면 검사하지 않는 기본(MATCH SIMPLE)이라 return_record_id가 빈 행(RETURN 말고 모든 행, 옛 코드가 쓰는 행)은 검사하지 않는다.
# type 열 길이 7에 RETURN(6자)이 들어가므로 열 정의는 그대로고 AlterField는 choices만 바꾼다(SQL 없음). 제약은 다음 마이그레이션(0012)이 건다.
ADD_RETURN_RECORD_FK = (
    "ALTER TABLE inventory_stockmovement ADD CONSTRAINT stock_movement_org_return_record_fk "
    "FOREIGN KEY (org_id, return_record_id) REFERENCES sales_orderreturn (org_id, id)"
)
DROP_RETURN_RECORD_FK = "ALTER TABLE inventory_stockmovement DROP CONSTRAINT stock_movement_org_return_record_fk"


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0010_shipment_unique_constraints'),
        ('sales', '0009_order_return'),
    ]

    operations = [
        migrations.AddField(
            model_name='stockmovement',
            name='return_record',
            field=models.ForeignKey(db_constraint=False, db_index=False, null=True, on_delete=django.db.models.deletion.PROTECT, to='sales.orderreturn'),
        ),
        migrations.AlterField(
            model_name='stockmovement',
            name='type',
            field=models.CharField(choices=[('RECEIPT', 'Receipt'), ('RESERVE', 'Reserve'), ('SHIP', 'Ship'), ('RELEASE', 'Release'), ('ADJUST', 'Adjust'), ('RETURN', 'Return')], max_length=7),
        ),
        migrations.RunSQL(sql=ADD_RETURN_RECORD_FK, reverse_sql=DROP_RETURN_RECORD_FK),
        # 복합 FK를 받치는 인덱스. 반품 건 삭제(NO ACTION 검사, Django PROTECT)가 원장 전체를 읽지 않게 한다.
        migrations.AddIndex(
            model_name='stockmovement',
            index=models.Index(condition=models.Q(('return_record__isnull', False)), fields=['org', 'return_record'], name='stock_mv_org_return_idx'),
        ),
    ]
