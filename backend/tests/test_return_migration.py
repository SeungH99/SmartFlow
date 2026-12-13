"""2.0 I-5 마이그레이션 검증(2.0 계획 E2-3 5단계): sales 0009(반품 스키마), inventory 0011(return_record), 0012(원장 제약).

- 0012의 "SHIP은 출고 건이 있다" CHECK는 걸기 전에 출고 건이 없는 SHIP 행이 있으면 행 목록을 담은 RuntimeError로 멈추고 아무것도 바꾸지 않는다.
- 되돌리면 CHECK와 새 제약이 사라지고, RETURN 원장 행이 있으면 아무것도 바꾸지 않고 RuntimeError로 멈춘다(옛 CHECK는 RETURN을 모른다).
- 배포 창 호환: 이전 main 코드(I-3 이후, 반품을 모른다)가 쓰는 행(새 열을 이름 짓지 않는 INSERT)은 새 CHECK와 제약을 모두 만족한다.
- 새 CHECK가 걸린 뒤에도 after_release가 부르는 backfill_shipments는 아무것도 찾지 못하고 정상(종료 코드 0)으로 끝난다.
test_shipment_backfill.py와 같은 방식이다: call_command("migrate", ...)로 내려가 그 상태의 데이터를 만들고 다시 올린다. 실제 PostgreSQL에서 돈다.
"""

import io
import uuid

import pytest
from django.core.management import call_command
from django.db import connection

from inventory.models import MovementType, StockMovement
from order_helpers import assert_books_balance, make_order, make_return
from sales.models import OrderReturn

from test_auth import ORG_A_ID, fast_password_hashing, seeded  # noqa: F401
from test_order_confirm import receive_direct
from test_order_write import MUG, TWL
from test_shipment_backfill import CHECKS, RETURN_RECORD, applied, drop_ship_check, migrate, purge, schema_snapshot, utc

pytestmark = pytest.mark.django_db(transaction=True)

NEW_CONSTRAINTS = {"stock_movement_ship_has_shipment", "stock_movement_return_record_matches_type"}


def ledger_constraints():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid = 'inventory_stockmovement'::regclass AND contype IN ('c', 'u') ORDER BY conname"
        )
        return dict(cursor.fetchall())


def ledger_indexes():
    with connection.cursor() as cursor:
        cursor.execute("SELECT indexname FROM pg_indexes WHERE tablename = 'inventory_stockmovement'")
        return {row[0] for row in cursor.fetchall()}


# ---------- 제약이 걸린 모양 ----------


def test_the_head_schema_has_the_ship_has_shipment_check_and_the_return_constraints(seeded):
    constraints = ledger_constraints()
    assert NEW_CONSTRAINTS <= set(constraints)
    assert "RETURN" in constraints["stock_movement_type_source_deltas"]
    assert "shipment_id IS NOT NULL" in constraints["stock_movement_ship_has_shipment"]
    assert "stock_movement_return_uniq" in ledger_indexes()


# ---------- 사전 점검 ----------


def test_the_check_refuses_to_start_while_a_ship_row_has_no_shipment_and_lists_the_rows(seeded, evidence):
    final = schema_snapshot()
    drop_ship_check()
    for sku in (TWL, MUG):
        receive_direct(sku, 20)
    old = make_order(ORG_A_ID, [(TWL, 2), (MUG, 3)], status="SHIPPED", version=3, shipments=False, created_at=utc(2026, 12, 2, 9))
    rows = StockMovement.objects.filter(type=MovementType.SHIP, shipment__isnull=True).count()
    assert rows == 2
    try:
        with pytest.raises(RuntimeError) as raised:
            migrate()
        message = str(raised.value)
        # 사람이 읽을 수 있는 문장: 무엇이 문제인지, 어떻게 고치는지, 어느 행인지.
        assert "backfill_shipments" in message and "stock_movement_ship_has_shipment" in message
        assert str(old.id) in message and "아무것도 바꾸지 않았습니다" in message
        # 아무것도 바뀌지 않았다: 0012는 적용되지 않았고 CHECK도 없다.
        assert not applied(CHECKS) and applied(RETURN_RECORD)
        assert not NEW_CONSTRAINTS & set(ledger_constraints())
        assert StockMovement.objects.filter(type=MovementType.SHIP, shipment__isnull=True).count() == rows

        # 안내대로 backfill_shipments를 돌리면 다음 migrate가 통과한다.
        out = io.StringIO()
        call_command("backfill_shipments", stdout=out)
        assert "새 출고 건 1건" in out.getvalue()
        migrate()
        assert applied(CHECKS) and NEW_CONSTRAINTS <= set(ledger_constraints())
        assert_books_balance()
        evidence(
            "I5c",
            "SHIP 원장에 출고 건이 없는 행이 있으면 CHECK 마이그레이션이 행을 알리며 멈추고, backfill_shipments 뒤에는 통과한다",
            "사전 점검 RuntimeError(주문 id, backfill_shipments 안내), 0012 미적용, 백필 뒤 0012 적용",
            f"사전 점검 RuntimeError({'주문 id' if str(old.id) in message else '주문 id 없음'}, "
            f"{'backfill_shipments 안내' if 'backfill_shipments' in message else '안내 없음'}), 0012 미적용, 백필 뒤 0012 적용",
        )
    finally:
        purge()
        migrate()
    assert schema_snapshot() == final


# ---------- 되돌리기 ----------


def test_reverse_drops_the_check_and_the_return_constraints_and_reapplies_the_same_schema(seeded):
    final = schema_snapshot()
    try:
        migrate(RETURN_RECORD)
        constraints = ledger_constraints()
        assert not applied(CHECKS)
        assert not (NEW_CONSTRAINTS & set(constraints))
        assert "RETURN" not in constraints["stock_movement_type_source_deltas"]
        assert "stock_movement_return_uniq" not in ledger_indexes()
        # 0011은 열과 복합 FK, 인덱스만 갖고 있다.
        assert "stock_mv_org_return_idx" in ledger_indexes()
        call_command("migrate", "inventory", "0010", verbosity=0)
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT 1 FROM information_schema.columns WHERE table_name = 'inventory_stockmovement' AND column_name = 'return_record_id'"
            )
            assert cursor.fetchone() is None
        call_command("migrate", "sales", "0008", verbosity=0)
        with connection.cursor() as cursor:
            cursor.execute("SELECT to_regclass('sales_orderreturn'), to_regclass('sales_orderreturnline')")
            assert cursor.fetchone() == (None, None)
            cursor.execute(
                "SELECT 1 FROM information_schema.columns WHERE table_name = 'sales_orderline' AND column_name = 'returned_quantity'"
            )
            assert cursor.fetchone() is None
    finally:
        migrate()
    assert schema_snapshot() == final


def test_reverse_refuses_while_return_rows_exist_and_changes_nothing(seeded, evidence):
    receive_direct(TWL, 20)
    order = make_order(ORG_A_ID, [(TWL, 5)], status="SHIPPED", version=3)
    make_return(order, {TWL: 2})
    assert StockMovement.objects.filter(type=MovementType.RETURN).count() == 1
    before = (ledger_constraints(), ledger_indexes())
    try:
        with pytest.raises(RuntimeError) as raised:
            migrate(RETURN_RECORD)
        assert "RETURN" in str(raised.value) and "아무것도 바꾸지 않았습니다" in str(raised.value)
        assert applied(CHECKS)
        assert (ledger_constraints(), ledger_indexes()) == before
        assert OrderReturn.objects.count() == 1 and StockMovement.objects.filter(type=MovementType.RETURN).count() == 1
        assert_books_balance()
        evidence(
            "I5d",
            "RETURN 원장 행이 있으면 CHECK 마이그레이션의 되돌리기가 아무것도 바꾸지 않고 멈춘다",
            "RuntimeError(RETURN), 0012 그대로 적용, 제약과 인덱스 그대로, 반품 기록 그대로",
            f"RuntimeError({'RETURN' if 'RETURN' in str(raised.value) else '없음'}), 0012 {'그대로 적용' if applied(CHECKS) else '내려감'}, "
            f"제약과 인덱스 {'그대로' if (ledger_constraints(), ledger_indexes()) == before else '바뀜'}, 반품 기록 그대로",
        )
    finally:
        purge()
        migrate()


# ---------- 배포 창: 이전 main 코드가 쓰는 행 ----------


def insert_like_previous_code(order_id, line_id, product_id, user_id, org_id=ORG_A_ID):
    """I-3 이후 main(e8c672b, 반품을 모른다)이 쓰는 SQL의 모양: 새 열(returned_quantity, return_record_id)을 이름 짓지 않는다."""
    shipment_id, shipment_line_id = uuid.uuid4(), uuid.uuid4()
    with connection.cursor() as cursor:
        cursor.execute(
            "INSERT INTO sales_shipment (id, org_id, shipment_no, order_id, shipped_at, shipped_by_user_id) VALUES (%s, %s, %s, %s, now(), %s)",
            [shipment_id, org_id, "SH-2026-900001", order_id, user_id],
        )
        cursor.execute(
            "INSERT INTO sales_shipmentline (id, org_id, shipment_id, order_line_id, quantity) VALUES (%s, %s, %s, %s, %s)",
            [shipment_line_id, org_id, shipment_id, line_id, 3],
        )
        cursor.execute("UPDATE sales_orderline SET shipped_quantity = quantity WHERE id = %s", [line_id])
        for movement_type, on_hand, reserved, shipment in (
            ("RESERVE", 0, 3, None),
            ("SHIP", -3, -3, shipment_id),
            ("ADJUST", 4, 0, None),
        ):
            cursor.execute(
                "INSERT INTO inventory_stockmovement (id, org_id, product_id, type, on_hand_delta, reserved_delta, actor_user_id, occurred_at, "
                "receipt_id, order_line_id, shipment_id, adjust_reason, adjust_note) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, now(), NULL, %s, %s, %s, NULL)",
                [
                    uuid.uuid4(), org_id, product_id, movement_type, on_hand, reserved, user_id,
                    None if movement_type == "ADJUST" else line_id, shipment, "COUNT_DIFF" if movement_type == "ADJUST" else None,
                ],
            )


def test_rows_the_previous_main_code_writes_satisfy_every_new_check_and_constraint(seeded, evidence):
    from catalog.models import Product
    from organizations.models import Membership, Role
    from sales.models import OrderLine

    receive_direct(TWL, 20)
    order = make_order(ORG_A_ID, [(TWL, 3)], status="CONFIRMED", version=2)
    line = OrderLine.objects.get(order=order)
    user = Membership.objects.filter(org_id=ORG_A_ID, role=Role.ADMIN).first().user
    product = Product.objects.get(org_id=ORG_A_ID, sku=TWL)
    # 이전 코드의 RESERVE는 make_order가 이미 썼다. 출고 건, 출고 품목, SHIP 행, 조정은 이전 코드의 SQL 모양으로 넣는다.
    StockMovement.objects.filter(order_line=line, type=MovementType.RESERVE).delete()
    insert_like_previous_code(order.id, line.id, product.id, user.id)
    # 새 열은 기본값이다: returned_quantity 0, return_record_id NULL.
    line.refresh_from_db()
    assert (line.shipped_quantity, line.returned_quantity) == (3, 0)
    assert set(StockMovement.objects.values_list("return_record_id", flat=True)) == {None}
    assert StockMovement.objects.filter(type=MovementType.SHIP, shipment__isnull=False).count() == 1
    assert sorted(StockMovement.objects.values_list("type", flat=True)) == ["ADJUST", "RECEIPT", "RESERVE", "SHIP"]
    evidence(
        "I5e",
        "배포 창에 이전 main 코드가 쓰는 행(출고 건이 있는 SHIP, 예약, 조정, 새 열을 모르는 품목)은 새 CHECK와 제약을 모두 만족한다",
        "원장 4행(입고, 예약, 출고, 조정) 수용, returned_quantity 0, return_record_id NULL",
        f"원장 {StockMovement.objects.count()}행(입고, 예약, 출고, 조정) 수용, returned_quantity {line.returned_quantity}, "
        f"return_record_id {'NULL' if set(StockMovement.objects.values_list('return_record_id', flat=True)) == {None} else '있음'}",
    )


# ---------- backfill_shipments는 CHECK 뒤에도 정상 종료 ----------


def test_backfill_shipments_after_the_check_finds_nothing_and_exits_cleanly(seeded):
    receive_direct(TWL, 20)
    make_order(ORG_A_ID, [(TWL, 2)], status="SHIPPED", version=3)
    assert applied(CHECKS)
    out = io.StringIO()
    call_command("backfill_shipments", stdout=out)
    assert "새 출고 건 0건" in out.getvalue()
    # 되풀이해도 같다(배포마다 after_release가 부른다).
    out = io.StringIO()
    call_command("backfill_shipments", stdout=out)
    assert "새 출고 건 0건" in out.getvalue()
    assert_books_balance()
