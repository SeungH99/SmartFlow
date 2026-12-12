from django.db import migrations, models

# 2.0 I-3 4단계(2.0 계획 E2-3, E2-4): SHIP 유일 제약을 출고 건 단위로 바꾼다. 이 마이그레이션은 데이터를 바꾸지 않는다.
# stock_movement_order_line_type_uniq는 이름을 그대로 두고 RESERVE와 RELEASE만 막도록 좁히고, SHIP은 (org, order_line, shipment)로 유일하게 한다.
# NULLS NOT DISTINCT라 출고 건이 없는 SHIP 행(배포 창의 옛 코드가 쓴 행)도 품목당 하나뿐이다(옛 제약이 막던 이중 출고를 계속 막는다).
# 같은 마이그레이션(한 트랜잭션)에서 지우고 다시 만들기 때문에 유일 인덱스가 없는 틈이 없다.
# 되돌릴 때는 옛 정의(품목 행당 한 행)를 다시 만들어야 하므로, 같은 품목에 SHIP 원장이 둘 이상 있으면(부분 출고가 이미 있으면)
# 아무것도 바꾸지 않고 RuntimeError로 멈춘다. 이 검사는 operations의 맨 끝에 있어 되돌릴 때 가장 먼저 실행된다.

DUPLICATE_SHIP_ROWS = """
    SELECT l.order_id, m.order_line_id, count(*)
    FROM inventory_stockmovement m
    JOIN sales_orderline l ON l.org_id = m.org_id AND l.id = m.order_line_id
    WHERE m.type = 'SHIP'
    GROUP BY l.order_id, m.order_line_id
    HAVING count(*) > 1
    ORDER BY l.order_id, m.order_line_id
    LIMIT 10
"""


def refuse_reverse_while_lines_have_several_ship_rows(apps, schema_editor):
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(DUPLICATE_SHIP_ROWS)
        found = cursor.fetchall()
    if found:
        listed = ", ".join(f"order={order_id} line={line_id} ships={count}" for order_id, line_id, count in found)
        raise RuntimeError(
            "같은 주문 품목에 SHIP 원장이 둘 이상이라 옛 유일 제약(품목 행당 한 행)을 다시 만들 수 없습니다. "
            f"아무것도 바꾸지 않았습니다(SHIP 중복: {listed})."
        )


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0009_backfill_shipments'),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name='stockmovement',
            name='stock_movement_order_line_type_uniq',
        ),
        migrations.AddConstraint(
            model_name='stockmovement',
            constraint=models.UniqueConstraint(condition=models.Q(('type__in', ['RESERVE', 'RELEASE'])), fields=('org', 'order_line', 'type'), name='stock_movement_order_line_type_uniq'),
        ),
        migrations.AddConstraint(
            model_name='stockmovement',
            constraint=models.UniqueConstraint(condition=models.Q(('type', 'SHIP')), fields=('org', 'order_line', 'shipment'), name='stock_movement_ship_uniq', nulls_distinct=False),
        ),
        migrations.RunPython(migrations.RunPython.noop, refuse_reverse_while_lines_have_several_ship_rows),
    ]
