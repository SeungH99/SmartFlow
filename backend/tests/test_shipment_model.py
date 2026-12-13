"""2.0 I-3 출고 건 데이터 모델 검증: Shipment, ShipmentLine, OrderLine.shipped_quantity, StockMovement.shipment와 SHIP 유일 제약 교체.

거절 테스트는 T2, T3와 같이 모델 검증을 거치지 않는 raw SQL로 PostgreSQL에 직접 쓰고, 위반한 제약 이름과 행 수가 그대로인지를 확인한다.
"""

import datetime

import pytest
from django.db import connection

from sales.models import Shipment, ShipmentLine

from test_data_model import (  # noqa: F401
    assert_rejected,
    insert,
    make_order_line,
    movement_columns,
    new_id,
    row_count,
    world,
)

pytestmark = pytest.mark.django_db

SHIPPED_AT = datetime.datetime(2026, 12, 8, 2, 0, tzinfo=datetime.timezone.utc)
SHIPMENT_TABLE = "sales_shipment"
SHIPMENT_LINE_TABLE = "sales_shipmentline"
LINE_TABLE = "sales_orderline"
MOVEMENT_TABLE = "inventory_stockmovement"


def shipment_columns(org, order, user, number="SH-2026-000001", **overrides):
    columns = dict(
        id=new_id(), org_id=org.id, shipment_no=number, order_id=order.id, shipped_at=SHIPPED_AT, shipped_by_user_id=user.id
    )
    columns.update(overrides)
    return columns


def shipment_line_columns(org, shipment_id, order_line, quantity=1, **overrides):
    columns = dict(id=new_id(), org_id=org.id, shipment_id=shipment_id, order_line_id=order_line.id, quantity=quantity)
    columns.update(overrides)
    return columns


def make_shipment(org, order, user, number="SH-2026-000001"):
    return Shipment.objects.create(org=org, shipment_no=number, order=order, shipped_at=SHIPPED_AT, shipped_by_user=user)


def definitions(table):
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = %s::regclass", [table]
        )
        constraints = dict(cursor.fetchall())
        cursor.execute("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = %s", [table])
        return constraints, dict(cursor.fetchall())


# ---------- Shipment ----------


def test_shipment_accepts_an_order_and_a_member_of_the_same_organization(world):
    line = make_order_line(world.org_a, world.product_a1)
    insert(SHIPMENT_TABLE, **shipment_columns(world.org_a, line.order, world.user_a))
    assert row_count(SHIPMENT_TABLE) == 1


def test_shipment_number_is_unique_per_organization_only(world):
    line_a = make_order_line(world.org_a, world.product_a1)
    line_b = make_order_line(world.org_b, world.product_b1)
    insert(SHIPMENT_TABLE, **shipment_columns(world.org_a, line_a.order, world.user_a))
    insert(SHIPMENT_TABLE, **shipment_columns(world.org_b, line_b.order, world.user_b))
    other_order = make_order_line(world.org_a, world.product_a2).order
    assert_rejected(
        SHIPMENT_TABLE,
        "shipment_org_shipment_no_uniq",
        **shipment_columns(world.org_a, other_order, world.user_a),
    )


def test_shipment_rejects_an_order_of_another_organization(world):
    line_b = make_order_line(world.org_b, world.product_b1)
    assert_rejected(SHIPMENT_TABLE, "shipment_org_order_fk", **shipment_columns(world.org_a, line_b.order, world.user_a))


def test_shipment_rejects_a_shipper_who_is_not_a_member_of_the_organization(world):
    line = make_order_line(world.org_a, world.product_a1)
    assert_rejected(
        SHIPMENT_TABLE,
        "shipment_org_shipped_by_membership_fk",
        **shipment_columns(world.org_a, line.order, world.user_b),
    )


def test_shipment_requires_its_time_and_shipper(world):
    from django.db import IntegrityError, transaction

    line = make_order_line(world.org_a, world.product_a1)
    for column in ("shipped_at", "shipped_by_user_id"):
        columns = shipment_columns(world.org_a, line.order, world.user_a)
        columns[column] = None
        with pytest.raises(IntegrityError):
            with transaction.atomic():
                insert(SHIPMENT_TABLE, **columns)


# ---------- ShipmentLine ----------


def test_shipment_line_accepts_a_line_of_the_same_order_organization(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=3)
    shipment = make_shipment(world.org_a, line.order, world.user_a)
    insert(SHIPMENT_LINE_TABLE, **shipment_line_columns(world.org_a, shipment.id, line, 3))
    assert row_count(SHIPMENT_LINE_TABLE) == 1


def test_shipment_line_quantity_must_be_at_least_one(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=3)
    shipment = make_shipment(world.org_a, line.order, world.user_a)
    for quantity in (0, -1):
        assert_rejected(
            SHIPMENT_LINE_TABLE,
            "shipment_line_quantity_positive",
            **shipment_line_columns(world.org_a, shipment.id, line, quantity),
        )


def test_a_shipment_has_at_most_one_row_per_order_line(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=3)
    shipment = make_shipment(world.org_a, line.order, world.user_a)
    insert(SHIPMENT_LINE_TABLE, **shipment_line_columns(world.org_a, shipment.id, line, 1))
    assert_rejected(
        SHIPMENT_LINE_TABLE,
        "shipment_line_shipment_order_line_uniq",
        **shipment_line_columns(world.org_a, shipment.id, line, 2),
    )


def test_shipment_line_rejects_a_shipment_or_order_line_of_another_organization(world):
    line_a = make_order_line(world.org_a, world.product_a1)
    line_b = make_order_line(world.org_b, world.product_b1)
    shipment_a = make_shipment(world.org_a, line_a.order, world.user_a)
    assert_rejected(
        SHIPMENT_LINE_TABLE,
        "shipment_line_org_shipment_fk",
        **shipment_line_columns(world.org_b, shipment_a.id, line_b),
    )
    assert_rejected(
        SHIPMENT_LINE_TABLE,
        "shipment_line_org_order_line_fk",
        **shipment_line_columns(world.org_a, shipment_a.id, line_b),
    )


# ---------- OrderLine.shipped_quantity ----------


def test_shipped_quantity_defaults_to_zero_even_for_rows_written_without_the_column(world):
    # 배포 창에서 옛 코드가 새 열을 모르고 품목을 쓴다(E2-3): 열 기본값이 0이어야 한다.
    line = make_order_line(world.org_a, world.product_a1, quantity=2)
    with connection.cursor() as cursor:
        cursor.execute("SELECT shipped_quantity FROM sales_orderline WHERE id = %s", [line.id])
        assert cursor.fetchone()[0] == 0
    columns = dict(id=new_id(), org_id=world.org_a.id, order_id=line.order_id, product_id=world.product_a2.id, quantity=1, position=2)
    insert(LINE_TABLE, **columns)
    with connection.cursor() as cursor:
        cursor.execute("SELECT shipped_quantity FROM sales_orderline WHERE id = %s", [columns["id"]])
        assert cursor.fetchone()[0] == 0


def test_shipped_quantity_stays_between_zero_and_the_ordered_quantity(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=2)
    with connection.cursor() as cursor:
        cursor.execute("UPDATE sales_orderline SET shipped_quantity = 2 WHERE id = %s", [line.id])
    for bad in (3, -1):
        from django.db import IntegrityError, transaction

        with pytest.raises(IntegrityError) as raised:
            with transaction.atomic(), connection.cursor() as cursor:
                cursor.execute("UPDATE sales_orderline SET shipped_quantity = %s WHERE id = %s", [bad, line.id])
        # -1은 반품 수량 CHECK(0 <= returned <= shipped)도 어긴다. Postgres는 그 중 하나만 알린다.
        assert raised.value.__cause__.diag.constraint_name in ("order_line_shipped_quantity_range", "order_line_returned_quantity_range")


# ---------- StockMovement.shipment와 SHIP 유일 제약 ----------


def ship_columns(world, line, shipment_id, quantity=2):
    return movement_columns(
        world.org_a, world.product_a1, world.user_a, "SHIP", -quantity, -quantity, order_line_id=line.id
    ) | {"shipment_id": shipment_id}


def test_movement_rejects_a_shipment_of_another_organization(world):
    line_a = make_order_line(world.org_a, world.product_a1, quantity=2)
    line_b = make_order_line(world.org_b, world.product_b1, quantity=2)
    shipment_b = make_shipment(world.org_b, line_b.order, world.user_b)
    assert_rejected(MOVEMENT_TABLE, "stock_movement_org_shipment_fk", **ship_columns(world, line_a, shipment_b.id))


def test_one_ship_row_per_order_line_and_shipment_but_a_second_shipment_is_allowed(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=4)
    first = make_shipment(world.org_a, line.order, world.user_a, "SH-2026-000001")
    second = make_shipment(world.org_a, line.order, world.user_a, "SH-2026-000002")
    insert(MOVEMENT_TABLE, **ship_columns(world, line, first.id, 2))
    assert_rejected(MOVEMENT_TABLE, "stock_movement_ship_uniq", **ship_columns(world, line, first.id, 2))
    insert(MOVEMENT_TABLE, **ship_columns(world, line, second.id, 2))
    assert row_count(MOVEMENT_TABLE) == 2


def test_reserve_and_release_are_still_unique_per_order_line(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=2)
    shipment = make_shipment(world.org_a, line.order, world.user_a)
    for type, on_hand_delta, reserved_delta in [("RESERVE", 0, 2), ("RELEASE", 0, -2)]:
        columns = movement_columns(
            world.org_a, world.product_a1, world.user_a, type, on_hand_delta, reserved_delta, order_line_id=line.id
        )
        insert(MOVEMENT_TABLE, **columns)
        assert_rejected(
            MOVEMENT_TABLE,
            "stock_movement_order_line_type_uniq",
            **movement_columns(
                world.org_a, world.product_a1, world.user_a, type, on_hand_delta, reserved_delta, order_line_id=line.id
            ),
        )
    # SHIP은 이 인덱스의 대상이 아니다: 같은 품목에 SHIP 행이 있어도 RESERVE 유일 검사와 무관하다.
    insert(MOVEMENT_TABLE, **ship_columns(world, line, shipment.id, 2))


def test_a_ship_row_needs_a_shipment(world):
    # E2-3 5단계(2.0 I-5): "SHIP은 출고 건이 있다" CHECK가 걸렸다. I-3 이후 코드는 모든 SHIP 행에 출고 건을 쓰므로 배포 창의 이전 main도 이 행을 쓸 수 있다.
    line = make_order_line(world.org_a, world.product_a1, quantity=2)
    assert_rejected(MOVEMENT_TABLE, "stock_movement_ship_has_shipment", **ship_columns(world, line, None, 2))
    assert row_count(MOVEMENT_TABLE) == 0


def test_index_definitions_after_the_swap(world):
    _, indexes = definitions(MOVEMENT_TABLE)
    narrowed = indexes["stock_movement_order_line_type_uniq"]
    assert "UNIQUE" in narrowed and "(org_id, order_line_id, type)" in narrowed
    assert "RESERVE" in narrowed and "RELEASE" in narrowed and "SHIP" not in narrowed
    ship = indexes["stock_movement_ship_uniq"]
    assert "UNIQUE" in ship and "(org_id, order_line_id, shipment_id)" in ship and "SHIP" in ship
    assert "RESERVE" not in ship


def test_new_tables_have_the_expected_constraints(world):
    constraints, _ = definitions(SHIPMENT_TABLE)
    assert "UNIQUE (org_id, shipment_no)" in constraints["shipment_org_shipment_no_uniq"]
    assert "UNIQUE (org_id, id)" in constraints["shipment_org_id_uniq"]
    assert constraints["shipment_org_order_fk"] == (
        "FOREIGN KEY (org_id, order_id) REFERENCES sales_salesorder(org_id, id)"
    )
    constraints, _ = definitions(SHIPMENT_LINE_TABLE)
    assert constraints["shipment_line_org_shipment_fk"] == (
        "FOREIGN KEY (org_id, shipment_id) REFERENCES sales_shipment(org_id, id)"
    )
    assert constraints["shipment_line_org_order_line_fk"] == (
        "FOREIGN KEY (org_id, order_line_id) REFERENCES sales_orderline(org_id, id)"
    )
    assert ShipmentLine._meta.db_table == SHIPMENT_LINE_TABLE
