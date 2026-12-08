import django.db.models.deletion
from django.db import migrations, models

# StockMovement.order_line_id(UUIDField)를 order_line(FK)로 바꾼다. 열 이름과 데이터는 그대로이고
# 열과 기존 제약(CHECK, 부분 유일 인덱스)을 DB에서 건드리지 않는다. 그래서 SeparateDatabaseAndState로
# 상태만 바꾸고, DB에는 복합 FK 하나만 더한다. makemigrations가 만드는 RemoveField/AddField는 열을
# 지웠다 다시 만들므로 쓰지 않는다.
# 복합 FK는 기본 NO ACTION이고, 열 일부가 NULL이면 검사하지 않는 기본(MATCH SIMPLE)이라
# order_line_id가 빈 입고 원장 행은 이 FK를 검사하지 않는다.
ADD_ORDER_LINE_FK = (
    "ALTER TABLE inventory_stockmovement ADD CONSTRAINT stock_movement_org_product_order_line_fk "
    "FOREIGN KEY (org_id, product_id, order_line_id) REFERENCES sales_orderline (org_id, product_id, id)"
)
DROP_ORDER_LINE_FK = "ALTER TABLE inventory_stockmovement DROP CONSTRAINT stock_movement_org_product_order_line_fk"


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0001_initial'),
        ('sales', '0001_initial'),
    ]

    operations = [
        migrations.SeparateDatabaseAndState(
            state_operations=[
                migrations.RemoveConstraint(
                    model_name='stockmovement',
                    name='stock_movement_type_source_deltas',
                ),
                migrations.RemoveConstraint(
                    model_name='stockmovement',
                    name='stock_movement_order_line_type_uniq',
                ),
                migrations.RemoveField(
                    model_name='stockmovement',
                    name='order_line_id',
                ),
                migrations.AddField(
                    model_name='stockmovement',
                    name='order_line',
                    field=models.ForeignKey(db_constraint=False, db_index=False, null=True, on_delete=django.db.models.deletion.PROTECT, to='sales.orderline'),
                ),
                migrations.AddConstraint(
                    model_name='stockmovement',
                    constraint=models.CheckConstraint(condition=models.Q(models.Q(('on_hand_delta__gt', 0), ('order_line__isnull', True), ('receipt__isnull', False), ('reserved_delta', 0), ('type', 'RECEIPT')), models.Q(('on_hand_delta', 0), ('order_line__isnull', False), ('receipt__isnull', True), ('reserved_delta__gt', 0), ('type', 'RESERVE')), models.Q(('on_hand_delta__lt', 0), ('order_line__isnull', False), ('receipt__isnull', True), ('reserved_delta', models.F('on_hand_delta')), ('type', 'SHIP')), _connector='OR'), name='stock_movement_type_source_deltas'),
                ),
                migrations.AddConstraint(
                    model_name='stockmovement',
                    constraint=models.UniqueConstraint(condition=models.Q(('order_line__isnull', False)), fields=('org', 'order_line', 'type'), name='stock_movement_order_line_type_uniq'),
                ),
            ],
            database_operations=[
                migrations.RunSQL(sql=ADD_ORDER_LINE_FK, reverse_sql=DROP_ORDER_LINE_FK),
            ],
        ),
    ]
