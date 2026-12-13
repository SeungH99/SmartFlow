from django.db import migrations, models

# 2.0 I-5 3단계(2.0 계획 E2-3 5단계, E2-4): 원장 제약. 이 마이그레이션은 데이터를 바꾸지 않는다.
#
# - stock_movement_type_source_deltas에 RETURN 한 항(출처 주문 품목 있음, 입고 없음, on_hand_delta > 0, reserved_delta = 0)을 더해 다시 만든다.
#   기존 다섯 유형의 항은 그대로라서 옛 코드가 쓰는 모든 행을 계속 받는다.
# - stock_movement_ship_has_shipment: SHIP은 출고 건이 있다. I-3 이후 코드는 모든 SHIP 행에 출고 건을 쓰고, 이전 main(e8c672b)도 같다. I-3 배포의
#   after_release 백필이 배포 창의 옛 행을 채웠다고 가정하므로, 걸기 전에 출고 건이 없는 SHIP 행이 있으면 행 목록을 담은 RuntimeError로 멈춘다(아무것도 바꾸지 않는다).
#   그런 행이 있으면 `python manage.py backfill_shipments`를 먼저 실행한다. 되돌리기는 이 CHECK를 지운다(RunPython 없음, 제약 제거만).
# - stock_movement_return_record_matches_type, stock_movement_return_uniq: RETURN 행만 반품 건이 있고, 반품 건마다 품목당 하나다.
# 되돌릴 때 옛 정의(RETURN 없음)로 다시 걸어야 하므로 RETURN 행이 있으면 아무것도 바꾸지 않고 RuntimeError로 멈춘다. 이 검사는 operations의 맨 끝에 있어
# 되돌릴 때 가장 먼저 실행된다. preflight는 맨 앞에 있어 만들 때 가장 먼저 실행된다.

SHIP_ROWS_WITHOUT_SHIPMENT = """
    SELECT m.id, l.order_id, m.order_line_id, m.occurred_at
    FROM inventory_stockmovement m
    LEFT JOIN sales_orderline l ON l.org_id = m.org_id AND l.id = m.order_line_id
    WHERE m.type = 'SHIP' AND m.shipment_id IS NULL
    ORDER BY m.occurred_at, m.id
    LIMIT 10
"""

RETURN_ROWS = "SELECT count(*) FROM inventory_stockmovement WHERE type = 'RETURN'"


def refuse_ship_rows_without_shipment(apps, schema_editor):
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(SHIP_ROWS_WITHOUT_SHIPMENT)
        found = cursor.fetchall()
    if found:
        listed = ", ".join(f"movement={movement_id} order={order_id} line={line_id} at={at:%Y-%m-%dT%H:%M:%SZ}" for movement_id, order_id, line_id, at in found)
        raise RuntimeError(
            "출고 건이 없는 SHIP 원장 행이 있어 'SHIP은 출고 건이 있다' CHECK(stock_movement_ship_has_shipment)를 걸 수 없습니다. "
            "먼저 `python manage.py backfill_shipments`를 실행하세요. 아무것도 바꾸지 않았습니다"
            f"(처음 {len(found)}행: {listed})."
        )


def refuse_reverse_while_return_rows_exist(apps, schema_editor):
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(RETURN_ROWS)
        (count,) = cursor.fetchone()
    if count:
        raise RuntimeError(
            f"RETURN 원장 행이 {count}개 있어 RETURN이 없는 옛 CHECK(stock_movement_type_source_deltas)를 다시 만들 수 없습니다. "
            "아무것도 바꾸지 않았습니다(반품 기록은 되돌리지 않는다)."
        )


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0011_stockmovement_return_record'),
    ]

    operations = [
        migrations.RunPython(refuse_ship_rows_without_shipment, migrations.RunPython.noop),
        migrations.RemoveConstraint(
            model_name='stockmovement',
            name='stock_movement_type_source_deltas',
        ),
        migrations.AddConstraint(
            model_name='stockmovement',
            constraint=models.CheckConstraint(condition=models.Q(models.Q(('on_hand_delta__gt', 0), ('order_line__isnull', True), ('receipt__isnull', False), ('reserved_delta', 0), ('type', 'RECEIPT')), models.Q(('on_hand_delta', 0), ('order_line__isnull', False), ('receipt__isnull', True), ('reserved_delta__gt', 0), ('type', 'RESERVE')), models.Q(('on_hand_delta__lt', 0), ('order_line__isnull', False), ('receipt__isnull', True), ('reserved_delta', models.F('on_hand_delta')), ('type', 'SHIP')), models.Q(('on_hand_delta', 0), ('order_line__isnull', False), ('receipt__isnull', True), ('reserved_delta__lt', 0), ('type', 'RELEASE')), models.Q(('on_hand_delta__gt', 0), ('order_line__isnull', False), ('receipt__isnull', True), ('reserved_delta', 0), ('type', 'RETURN')), models.Q(('order_line__isnull', True), ('receipt__isnull', True), ('reserved_delta', 0), ('type', 'ADJUST'), models.Q(('on_hand_delta__lt', 0), ('on_hand_delta__gt', 0), _connector='OR')), _connector='OR'), name='stock_movement_type_source_deltas'),
        ),
        migrations.AddConstraint(
            model_name='stockmovement',
            constraint=models.CheckConstraint(condition=models.Q(models.Q(('type', 'SHIP'), _negated=True), ('shipment__isnull', False), _connector='OR'), name='stock_movement_ship_has_shipment'),
        ),
        migrations.AddConstraint(
            model_name='stockmovement',
            constraint=models.CheckConstraint(condition=models.Q(models.Q(('return_record__isnull', False), ('type', 'RETURN')), models.Q(models.Q(('type', 'RETURN'), _negated=True), ('return_record__isnull', True)), _connector='OR'), name='stock_movement_return_record_matches_type'),
        ),
        migrations.AddConstraint(
            model_name='stockmovement',
            constraint=models.UniqueConstraint(condition=models.Q(('type', 'RETURN')), fields=('org', 'order_line', 'return_record'), name='stock_movement_return_uniq'),
        ),
        migrations.RunPython(migrations.RunPython.noop, refuse_reverse_while_return_rows_exist),
    ]
