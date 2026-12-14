"""2.0 I-3 마이그레이션 검증(E2-3, E2-11): 출고 건 백필(inventory 0009)과 제약 교체(0010)의 정방향, 역방향, 재실행, 오염 데이터 중단.

test_receipt_no_migration.py와 같은 방식이다: call_command("migrate", ...)로 옛 상태에 내려가 그 상태의 데이터를 만들고 다시 올린다.
이 시험은 실제 PostgreSQL에서 돈다. 백필은 집합 기반 SQL이고 사전 점검, 멱등, 되돌리기 가드를 갖는다.
옛 코드가 만든 SHIPPED 주문(출고 건 없음)은 make_order(shipments=False)로 만든다.
"""

import datetime
import importlib
import io

import pytest
from django.core.management import CommandError, call_command
from django.db import IntegrityError, connection, transaction
from django.db.migrations.executor import MigrationExecutor

from inventory.models import MovementType, StockMovement
from order_helpers import assert_books_balance, make_order
from sales.models import OrderLine, SalesOrder, Shipment, ShipmentLine

from test_auth import ORG_A_ID, ORG_B_ID, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import receive_direct
from test_order_write import MUG, PLW, TWL

BEFORE_BACKFILL = "0008_stockmovement_shipment"
BACKFILL = "0009_backfill_shipments"
SWAP = "0010_shipment_unique_constraints"
# 2.0 I-5: 0011은 return_record 열을, 0012는 "SHIP은 출고 건이 있다" CHECK를 더한다. 옛 코드가 남긴 모양(출고 건 없는 SHIP 행)은 0012 아래에서만 만들 수 있고,
# ORM이 return_record_id를 읽고 쓰므로 데이터는 0011에서 만든 뒤 시험이 보는 옛 상태(0008 등)로 내려간다.
RETURN_RECORD = "0011_stockmovement_return_record"
CHECKS = "0012_return_constraints"
TWL_B = "TWL-4080-GY"

pytestmark = pytest.mark.django_db(transaction=True)


def utc(*args):
    return datetime.datetime(*args, tzinfo=datetime.timezone.utc)


def migrate(target=None):
    if target is None:
        call_command("migrate", verbosity=0)
    else:
        call_command("migrate", "inventory", target, verbosity=0)


def applied(name):
    return ("inventory", name) in MigrationExecutor(connection).loader.applied_migrations


def backfill_module():
    return importlib.import_module(f"inventory.migrations.{BACKFILL}")


def schema_snapshot():
    """출고 건 마이그레이션이 만지는 네 표의 열, 제약, 인덱스 정의."""
    tables = ["sales_shipment", "sales_shipmentline", "sales_orderline", "inventory_stockmovement"]
    result = {}
    with connection.cursor() as cursor:
        for table in tables:
            cursor.execute(
                "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns "
                "WHERE table_name = %s ORDER BY column_name",
                [table],
            )
            columns = cursor.fetchall()
            cursor.execute(
                "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = %s::regclass ORDER BY conname",
                [table],
            )
            constraints = cursor.fetchall()
            cursor.execute("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = %s ORDER BY indexname", [table])
            result[table] = (columns, constraints, cursor.fetchall())
    return result


def drop_ship_check():
    """옛 코드가 남긴 모양의 행을 만들 수 있도록 CHECK(0012)를 내린다(0011 상태: ORM이 읽는 열은 모두 있다). 시험이 끝나기 전에 migrate()로 올린다."""
    migrate(RETURN_RECORD)


def old_shipped_orders():
    """옛 코드가 남긴 모양의 데이터. 출고 시각 순서(번호 순서)와 만든 순서가 다르도록 섞는다.

    ORM이 모든 열을 쓰도록 0011에서 만들고 마지막에 0008(출고 건 백필 앞)로 내려간다. 데이터는 그대로 남는다.
    """
    drop_ship_check()
    for sku in (TWL, MUG, PLW):
        receive_direct(sku, 50)
    receive_direct(TWL_B, 50, org_id=ORG_B_ID)
    made = {
        "a-dec": make_order(ORG_A_ID, [(TWL, 2), (MUG, 3)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 2, 9)),
        "a-mar": make_order(ORG_A_ID, [(PLW, 4)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 3, 1, 9)),
        "a-new-year": make_order(
            ORG_A_ID, [(TWL, 1)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 31, 23, 50)
        ),
        "b-2026": make_order(ORG_B_ID, [(TWL_B, 5)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 5, 5, 9)),
        "confirmed": make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED", version=2),
        "draft": make_order(ORG_A_ID, [(MUG, 1)]),
        "cancelled": make_order(ORG_A_ID, [(PLW, 1)], status="CANCELLED"),
    }
    migrate(BEFORE_BACKFILL)
    return made


# 0011 아래의 스키마에서도 읽을 수 있는 원장의 열(return_record_id는 0011에서 생긴다).
LEDGER_FIELDS = ("id", "org_id", "product_id", "type", "on_hand_delta", "reserved_delta", "actor_user_id", "occurred_at", "receipt_id", "order_line_id", "shipment_id")


def purge():
    """실패한 시험이 남긴 오염 행을 지워 다음 마이그레이션이 적용되게 한다. 원장은 어느 스키마 상태에서든 지워지도록 SQL로 지운다."""
    with connection.cursor() as cursor:
        for table in (
            "inventory_stockmovement", "sales_orderreturnline", "sales_orderreturn", "sales_shipmentline", "sales_shipment", "sales_orderline", "sales_salesorder",
        ):
            cursor.execute(f"DELETE FROM {table}")


def raw_delete_second_shipment(second, movement_id):
    """two_ship_rows_on_one_line이 만든 둘째 출고 건과 그 원장 행을 지운다(0011 아래 스키마에서도 되도록 SQL로)."""
    with connection.cursor() as cursor:
        cursor.execute("DELETE FROM inventory_stockmovement WHERE id = %s", [movement_id])
        cursor.execute("DELETE FROM sales_shipmentline WHERE shipment_id = %s", [second.id])
        cursor.execute("DELETE FROM sales_shipment WHERE id = %s", [second.id])


EXPECTED_NUMBERS = {
    "a-mar": "SH-2026-000001",
    "a-dec": "SH-2026-000002",
    "a-new-year": "SH-2027-000001",  # 출고 시각이 UTC로 2027-01-01 00:10
    "b-2026": "SH-2026-000001",  # 조직마다 따로 센다
}


def number_by_label(made):
    return {label: Shipment.objects.get(order=order).shipment_no for label, order in made.items() if order.status == "SHIPPED"}


# ---------- 정방향 ----------


def test_backfill_makes_one_shipment_per_shipped_order_numbered_per_org_and_utc_year(seeded, evidence):
    final = schema_snapshot()
    try:
        migrate(BEFORE_BACKFILL)
        assert not applied(BACKFILL) and not applied(SWAP)
        made = old_shipped_orders()
        assert Shipment.objects.count() == 0

        migrate(BACKFILL)
        assert applied(BACKFILL) and not applied(SWAP)

        assert number_by_label(made) == EXPECTED_NUMBERS
        assert Shipment.objects.count() == 4
        for label, order in made.items():
            order = SalesOrder.objects.get(id=order.id)
            lines = list(OrderLine.objects.filter(order=order).order_by("position"))
            if order.status != "SHIPPED":
                assert not Shipment.objects.filter(order=order).exists(), label
                assert [line.shipped_quantity for line in lines] == [0] * len(lines), label
                continue
            shipment = Shipment.objects.get(order=order)
            assert (shipment.org_id, shipment.shipped_at, shipment.shipped_by_user_id) == (
                order.org_id,
                order.shipped_at,
                order.shipped_by_user_id,
            ), label
            assert {row.order_line_id: row.quantity for row in ShipmentLine.objects.filter(shipment=shipment)} == {
                line.id: line.quantity for line in lines
            }, label
            assert [line.shipped_quantity for line in lines] == [line.quantity for line in lines], label
            ships = StockMovement.objects.filter(type=MovementType.SHIP, order_line__order=order)
            assert ships.count() == len(lines) and set(ships.values_list("shipment_id", flat=True)) == {shipment.id}, label
        assert StockMovement.objects.filter(type=MovementType.SHIP, shipment__isnull=True).count() == 0
        migrate()  # 불변식 검사는 ORM이 모든 열을 읽도록 맨 위 스키마에서 한다.
        assert_books_balance()
        counts = (Shipment.objects.count(), ShipmentLine.objects.count(), StockMovement.objects.filter(shipment__isnull=False).count())
    finally:
        migrate()
    assert schema_snapshot() == final
    evidence(
        "I3c",
        "백필이 SHIPPED 주문마다 출고 건 한 개를 조직별, UTC 연도별 번호로 만들고 SHIP 원장과 shipped_quantity를 채운다",
        "출고 건 4, 출고 품목 5, shipment가 채워진 SHIP 5행, 불변식 통과",
        f"출고 건 {counts[0]}, 출고 품목 {counts[1]}, shipment가 채워진 SHIP {counts[2]}행, 불변식 통과",
    )


def test_swap_migration_moves_ship_rows_to_the_per_shipment_unique_index(seeded):
    try:
        migrate(BACKFILL)
        _, _, indexes = schema_snapshot()["inventory_stockmovement"]
        index_names = {name for name, _ in indexes}
        assert "stock_movement_ship_uniq" not in index_names
        assert "WHERE (order_line_id IS NOT NULL)" in dict(indexes)["stock_movement_order_line_type_uniq"]
    finally:
        migrate()
    _, _, indexes = schema_snapshot()["inventory_stockmovement"]
    assert "stock_movement_ship_uniq" in {name for name, _ in indexes}
    assert "SHIP" not in dict(indexes)["stock_movement_order_line_type_uniq"]


# ---------- 재실행(멱등) ----------


def test_rerunning_the_backfill_changes_nothing_and_only_adds_shipments_for_new_old_style_orders(seeded):
    old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(BACKFILL)
    first = {s.id: (s.shipment_no, s.shipped_at) for s in Shipment.objects.all()}
    movements = dict(StockMovement.objects.filter(type=MovementType.SHIP).values_list("id", "shipment_id"))
    assert len(first) == 4

    module = backfill_module()
    module.backfill(connection)  # 다시 해도 같다
    assert {s.id: (s.shipment_no, s.shipped_at) for s in Shipment.objects.all()} == first
    assert dict(StockMovement.objects.filter(type=MovementType.SHIP).values_list("id", "shipment_id")) == movements
    assert ShipmentLine.objects.count() == 5

    # 배포 창에 옛 코드가 만든 주문이 있으면 다음 실행이 이어서 번호를 붙인다. 기존 출고 건은 그대로다.
    late = make_order(ORG_A_ID, [(MUG, 1)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 20, 9))
    module.backfill(connection)
    assert Shipment.objects.get(order=late).shipment_no == "SH-2026-000003"
    kept = {s.id: (s.shipment_no, s.shipped_at) for s in Shipment.objects.exclude(order=late)}
    assert kept == first
    migrate()
    assert_books_balance()


# ---------- 오염 데이터 중단 ----------


def break_missing_ship_row(made):
    line = OrderLine.objects.filter(order=made["a-dec"]).order_by("position").first()
    StockMovement.objects.filter(order_line=line, type=MovementType.SHIP).delete()
    return made["a-dec"]


def break_order_without_lines(made):
    return make_order(ORG_A_ID, [], status="SHIPPED", version=3, shipments=False, order_no="SO-NO-LINES")


def break_quantity_mismatch(made):
    line = OrderLine.objects.filter(order=made["a-dec"]).order_by("position").first()
    StockMovement.objects.filter(order_line=line, type=MovementType.SHIP).update(on_hand_delta=-1, reserved_delta=-1)
    return made["a-dec"]


def break_ship_row_on_unshipped_order(made):
    line = OrderLine.objects.filter(order=made["confirmed"]).first()
    from order_helpers import add_movement

    user = made["a-dec"].shipped_by_user
    add_movement(made["confirmed"], line, MovementType.SHIP, -1, -1, user, utc(2026, 12, 3))
    return made["confirmed"]


@pytest.mark.parametrize(
    "dirty",
    [break_missing_ship_row, break_order_without_lines, break_quantity_mismatch, break_ship_row_on_unshipped_order],
    ids=["line-without-ship-row", "shipped-order-without-lines", "quantity-mismatch", "ship-row-on-unshipped-order"],
)
def test_dirty_data_stops_the_backfill_with_the_order_number_and_changes_nothing(seeded, dirty, evidence):
    final = schema_snapshot()
    try:
        migrate(BEFORE_BACKFILL)
        made = old_shipped_orders()
        culprit = dirty(made)
        culprit_no = SalesOrder.objects.get(id=culprit.id).order_no
        before = (
            list(StockMovement.objects.order_by("id").values(*LEDGER_FIELDS)),
            list(OrderLine.objects.order_by("id").values()),
            list(SalesOrder.objects.order_by("id").values()),
        )

        with pytest.raises(RuntimeError, match=culprit_no):
            migrate(BACKFILL)

        assert not applied(BACKFILL)
        assert (Shipment.objects.count(), ShipmentLine.objects.count()) == (0, 0)
        assert before == (
            list(StockMovement.objects.order_by("id").values(*LEDGER_FIELDS)),
            list(OrderLine.objects.order_by("id").values()),
            list(SalesOrder.objects.order_by("id").values()),
        )
        message = None
        try:
            migrate(BACKFILL)
        except RuntimeError as error:
            message = str(error)
        assert message and culprit_no in message
        if dirty is break_missing_ship_row:
            evidence(
                "I3d",
                "오염 데이터(SHIP 원장이 없는 SHIPPED 품목)가 있으면 백필이 주문 번호를 담은 예외로 멈추고 아무것도 바꾸지 않는다",
                "RuntimeError(주문 번호 포함), 출고 건 0, 마이그레이션 0009 미적용",
                f"RuntimeError(주문 번호 {'포함' if culprit_no in message else '없음'}), 출고 건 {Shipment.objects.count()}, "
                f"마이그레이션 0009 {'적용' if applied(BACKFILL) else '미적용'}",
            )
    finally:
        purge()
        migrate()
    assert schema_snapshot() == final


# ---------- 역방향 ----------


def test_reverse_deletes_the_shipments_and_clears_the_links_but_keeps_the_ledger(seeded):
    final = schema_snapshot()
    made = old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(BACKFILL)
    ships_before = sorted(StockMovement.objects.filter(type=MovementType.SHIP).values_list("id", flat=True))
    assert Shipment.objects.count() == 4

    try:
        migrate(BEFORE_BACKFILL)

        assert not applied(BACKFILL)
        assert (Shipment.objects.count(), ShipmentLine.objects.count()) == (0, 0)
        assert StockMovement.objects.filter(shipment__isnull=False).count() == 0
        assert OrderLine.objects.exclude(shipped_quantity=0).count() == 0
        assert sorted(StockMovement.objects.filter(type=MovementType.SHIP).values_list("id", flat=True)) == ships_before
        assert SalesOrder.objects.filter(status="SHIPPED").count() == 4
    finally:
        migrate()
    # 다시 올리면 같은 규칙으로 다시 만든다.
    assert number_by_label(made) == EXPECTED_NUMBERS
    assert_books_balance()
    assert schema_snapshot() == final


def two_ship_rows_on_one_line(made):
    """부분 출고가 이미 있는 상태(이 이슈의 코드는 만들지 못한다): 같은 품목에 둘째 출고 건과 SHIP 행."""
    order = made["a-dec"]
    line = OrderLine.objects.filter(order=order).order_by("position").first()
    first = Shipment.objects.get(order=order)
    second = Shipment.objects.create(
        org_id=ORG_A_ID, shipment_no="SH-2026-000099", order=order, shipped_at=first.shipped_at, shipped_by_user=first.shipped_by_user
    )
    ShipmentLine.objects.create(org_id=ORG_A_ID, shipment=second, order_line=line, quantity=1)
    from order_helpers import add_movement

    add_movement(order, line, MovementType.SHIP, -1, -1, first.shipped_by_user, first.shipped_at, shipment=second)
    extra = StockMovement.objects.filter(order_line=line, shipment=second).values_list("id", flat=True).get()
    return second, extra


def test_reverse_of_the_swap_refuses_when_one_line_has_two_ship_rows_and_changes_nothing(seeded):
    final = schema_snapshot()
    made = old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(BACKFILL)
    migrate(SWAP)
    second, extra = two_ship_rows_on_one_line(made)
    rows_before = StockMovement.objects.count()
    schema_before = schema_snapshot()

    try:
        with pytest.raises(RuntimeError, match="SHIP"):
            migrate(BACKFILL)
        assert applied(SWAP) and applied(BACKFILL)
        assert StockMovement.objects.count() == rows_before and Shipment.objects.count() == 5
        assert schema_snapshot() == schema_before
    finally:
        raw_delete_second_shipment(second, extra)
        migrate()
    assert schema_snapshot() == final


def test_reverse_of_the_backfill_itself_also_refuses_a_second_ship_row(seeded):
    final = schema_snapshot()
    made = old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(BACKFILL)
    try:
        with connection.cursor() as cursor:
            # 옛 유일 인덱스가 있는 상태에서는 둘째 SHIP 행을 만들 수 없으므로, 인덱스를 잠시 내리고 방어선만 시험한다.
            cursor.execute("DROP INDEX stock_movement_order_line_type_uniq")
        second, extra = two_ship_rows_on_one_line(made)

        with pytest.raises(RuntimeError, match="SHIP"):
            migrate(BEFORE_BACKFILL)

        assert applied(BACKFILL)
        assert Shipment.objects.count() == 5
        assert StockMovement.objects.filter(type="SHIP", shipment__isnull=True).count() == 0
        raw_delete_second_shipment(second, extra)
    finally:
        with connection.cursor() as cursor:
            cursor.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS stock_movement_order_line_type_uniq "
                "ON inventory_stockmovement (org_id, order_line_id, type) WHERE order_line_id IS NOT NULL"
            )
        migrate()
    assert schema_snapshot() == final


# ---------- 전체 왕복 ----------


def test_the_four_migrations_roundtrip_to_before_the_issue_and_back(seeded):
    final = schema_snapshot()
    made = old_shipped_orders()
    try:
        call_command("migrate", "inventory", "0007", verbosity=0)
        call_command("migrate", "sales", "0005", verbosity=0)
        old = old_schema()
        assert "shipment_id" not in old["movement_columns"]
        assert "shipped_quantity" not in old["line_columns"]
        assert old["tables"] == set()
        with connection.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM inventory_stockmovement WHERE type = 'SHIP'")
            assert cursor.fetchone()[0] == 5  # 원장은 그대로다
    finally:
        migrate()
    assert number_by_label(made) == EXPECTED_NUMBERS
    assert_books_balance()
    assert schema_snapshot() == final


def old_schema():
    with connection.cursor() as cursor:
        cursor.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'inventory_stockmovement'")
        movement_columns = {row[0] for row in cursor.fetchall()}
        cursor.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'sales_orderline'")
        line_columns = {row[0] for row in cursor.fetchall()}
        cursor.execute(
            "SELECT table_name FROM information_schema.tables WHERE table_name IN ('sales_shipment', 'sales_shipmentline')"
        )
        tables = {row[0] for row in cursor.fetchall()}
    return {"movement_columns": movement_columns, "line_columns": line_columns, "tables": tables}


# ---------- 배포 뒤 다시 돌리기(관리 명령 backfill_shipments, deploy.sh after_release) ----------


def run_backfill_command():
    out = io.StringIO()
    call_command("backfill_shipments", stdout=out)
    return out.getvalue()


def test_the_command_fills_orders_the_old_backend_shipped_after_migrate_and_is_idempotent(seeded):
    old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(RETURN_RECORD)  # 0009와 0010이 모두 적용된 상태(새 스키마, 옛 backend가 아직 도는 배포 창). 0012(CHECK)는 아직이다.
    assert Shipment.objects.count() == 4

    late = make_order(ORG_A_ID, [(MUG, 1)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 20, 9))
    assert "새 출고 건 1건" in run_backfill_command()
    shipment = Shipment.objects.get(order=late)
    assert shipment.shipment_no == "SH-2026-000003"
    line = OrderLine.objects.get(order=late)
    assert line.shipped_quantity == 1
    assert StockMovement.objects.filter(order_line=line, type=MovementType.SHIP).values_list("shipment_id", flat=True).get() == shipment.id
    assert_books_balance()

    assert "새 출고 건 0건" in run_backfill_command()
    assert Shipment.objects.count() == 5
    # 백필이 모두 채웠으므로 CHECK(0012)의 사전 점검을 통과해 맨 위로 올라간다.
    migrate()
    assert applied(CHECKS)


def test_the_command_stops_on_dirty_data_with_a_command_error_and_changes_nothing(seeded):
    made = old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(RETURN_RECORD)
    late = make_order(ORG_A_ID, [(MUG, 1)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 20, 9))
    break_ship_row_on_unshipped_order(made)
    before = Shipment.objects.count()
    try:
        with pytest.raises(CommandError, match=made["confirmed"].order_no):
            run_backfill_command()
        assert Shipment.objects.count() == before
        assert not Shipment.objects.filter(order=late).exists()
    finally:
        purge()
        migrate()


def test_ship_rows_that_already_belong_to_a_shipment_are_not_dirty_on_an_unshipped_order(seeded):
    # 부분 출고(I-4) 뒤의 모양: SHIPPED가 아닌 주문에 출고 건이 있는 SHIP 행이 있다. 배포마다 도는 백필이 이것을 오염으로 보면 안 된다.
    made = old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(RETURN_RECORD)
    order = made["confirmed"]
    line = OrderLine.objects.get(order=order)
    user = made["a-dec"].shipped_by_user
    shipment = Shipment.objects.create(
        org_id=order.org_id, shipment_no="SH-2026-000900", order=order, shipped_at=utc(2026, 12, 3), shipped_by_user=user
    )
    from order_helpers import add_movement

    add_movement(order, line, MovementType.SHIP, -1, -1, user, utc(2026, 12, 3), shipment=shipment)
    try:
        assert "새 출고 건 0건" in run_backfill_command()
    finally:
        purge()
        migrate()


def test_a_second_ship_row_without_a_shipment_on_the_same_line_is_still_refused_by_the_database(seeded):
    made = old_shipped_orders()
    migrate(BEFORE_BACKFILL)
    migrate(RETURN_RECORD)
    # 배포 창의 옛 코드가 쓴 모양(출고 건 없는 SHIP)을 하나 더 넣으려 하면 옛 유일 제약처럼 막는다(NULLS NOT DISTINCT).
    order = make_order(ORG_A_ID, [(MUG, 1)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 21, 9))
    line = OrderLine.objects.get(order=order)
    from order_helpers import add_movement

    try:
        with pytest.raises(IntegrityError, match="stock_movement_ship_uniq"):
            with transaction.atomic():
                add_movement(order, line, MovementType.SHIP, -1, -1, made["a-dec"].shipped_by_user, utc(2026, 12, 21, 10))
    finally:
        purge()
        migrate()


def test_the_command_leaves_partially_shipped_and_closed_orders_alone_and_never_fails_on_them(seeded):
    """2.0 I-4: 배포마다 도는 백필은 PARTIALLY_SHIPPED, CLOSED 주문을 건드리지 않고 실패하지도 않는다.

    한 품목에 출고 품목이 둘 이상(부분 출고 두 번)이면 출고 건 품목 수량으로 shipped_quantity를 덮어쓰면 누계가 틀어진다. 그 모양을 서비스로 만들어 확인한다.
    """
    from test_order_ship import signed_in
    from test_partial_ship import close_remaining, line_ids, ship_lines

    drop_ship_check()  # 옛 backend가 늦게 남긴 주문(출고 건 없는 SHIPPED)을 만들려면 CHECK(0012)가 없어야 한다.
    client, token = signed_in("warehouse-a")
    receive_direct(TWL, 100)
    receive_direct(MUG, 100)
    receive_direct(PLW, 5)
    partial = make_order(ORG_A_ID, [(TWL, 10), (MUG, 6)], status="CONFIRMED", version=2)
    first, second = line_ids(partial)
    assert ship_lines(client, token, partial.id, 2, [(first, 4)]).status_code == 200
    assert ship_lines(client, token, partial.id, 3, [(first, 3), (second, 1)]).status_code == 200
    closed = make_order(ORG_A_ID, [(TWL, 5), (MUG, 5)], status="CONFIRMED", version=2)
    c_first, c_second = line_ids(closed)
    assert ship_lines(client, token, closed.id, 2, [(c_first, 5)]).status_code == 200
    assert close_remaining(client, token, closed.id, 3).status_code == 200
    late = make_order(ORG_A_ID, [(PLW, 1)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 20, 9))

    def untouched_state():
        return (
            sorted(OrderLine.objects.exclude(order=late).values_list("id", "shipped_quantity")),
            sorted(ShipmentLine.objects.exclude(order_line__order=late).values_list("id", "quantity")),
            sorted(SalesOrder.objects.values_list("id", "status", "version")),
            sorted(StockMovement.objects.exclude(order_line__order=late).values_list("id", "shipment_id")),
        )

    before = untouched_state()
    shipments_before = Shipment.objects.count()
    assert "새 출고 건 1건" in run_backfill_command()
    assert Shipment.objects.count() == shipments_before + 1 and Shipment.objects.filter(order=late).count() == 1
    assert dict(OrderLine.objects.filter(order=partial).values_list("id", "shipped_quantity")) == {first: 7, second: 1}
    assert dict(OrderLine.objects.filter(order=closed).values_list("id", "shipped_quantity")) == {c_first: 5, c_second: 0}
    # 늦게 온 옛 방식 주문만 채워졌고(출고 건, shipped_quantity 1, SHIP 행의 출고 건) 다른 주문은 바이트까지 그대로다.
    assert OrderLine.objects.get(order=late).shipped_quantity == 1
    after = untouched_state()
    assert after[0] == before[0] and after[2] == before[2]
    assert after[1] == before[1] and after[3] == before[3]
    # 다시 돌려도 아무것도 바뀌지 않는다.
    assert "새 출고 건 0건" in run_backfill_command()
    assert untouched_state() == after
    assert_books_balance()
    migrate()
