"""T3 Task 1 데이터 모델 검증: sales 앱의 주문과 품목 DB 제약, 원장의 order_line_id 복합 FK.

거절 테스트는 T2와 같이 모델 검증을 거치지 않는 raw SQL로 PostgreSQL에 직접 쓴다.
각 실패 문장은 transaction.atomic 안에서 실행하고, 위반한 제약 이름과 행 수가 그대로인지를 함께 확인한다.
"""

from datetime import datetime, timezone

import pytest
from django.core.management import call_command
from django.db import IntegrityError, connection, transaction
from django.db.models import ProtectedError

from inventory.models import StockMovement

# 같은 픽스처와 보조 함수를 쓴다(test_data_model의 world는 조직 둘, 사용자 둘, 상품 셋을 만든다).
from test_data_model import (  # noqa: F401
    EXPECTED_FOREIGN_KEYS,
    assert_rejected,
    composite_foreign_keys,
    insert,
    make_order_line,
    make_shipment,
    movement_columns,
    new_id,
    row_count,
    world,
)
from sales.models import OrderLine, OrderStatus, SalesOrder

pytestmark = pytest.mark.django_db

CONFIRMED_AT = datetime(2026, 12, 8, 1, 0, tzinfo=timezone.utc)
SHIPPED_AT = datetime(2026, 12, 8, 2, 0, tzinfo=timezone.utc)
CANCELLED_AT = datetime(2026, 12, 8, 3, 0, tzinfo=timezone.utc)
CLOSED_AT = datetime(2026, 12, 8, 4, 0, tzinfo=timezone.utc)

ORDER_TABLE = "sales_salesorder"
LINE_TABLE = "sales_orderline"
MOVEMENT_TABLE = "inventory_stockmovement"

NEW_FOREIGN_KEYS = {
    "stock_movement_org_product_order_line_fk",
    "sales_order_org_shipped_by_membership_fk",
    "sales_order_org_cancelled_by_membership_fk",
    "sales_order_org_closed_by_membership_fk",
    "sales_order_org_customer_fk",
    "order_line_org_order_fk",
    "order_line_org_product_fk",
    "stock_movement_org_shipment_fk",
    "shipment_org_order_fk",
    "shipment_org_shipped_by_membership_fk",
    "shipment_line_org_shipment_fk",
    "shipment_line_org_order_line_fk",
    "stock_movement_org_return_record_fk",
    "receipt_org_product_po_line_fk",
    "order_return_org_order_fk",
    "order_return_org_created_by_membership_fk",
    "order_return_line_org_return_fk",
    "order_return_line_org_order_line_fk",
}


def order_columns(org, **overrides):
    columns = dict(
        id=new_id(),
        org_id=org.id,
        order_no=f"SO-RAW-{new_id().hex[:12]}",
        status="DRAFT",
        version=1,
        confirmed_at=None,
        shipped_at=None,
        shipped_by_user_id=None,
    )
    columns.update(overrides)
    return columns


def line_columns(org, order_id, product, **overrides):
    columns = dict(id=new_id(), org_id=org.id, order_id=order_id, product_id=product.id, quantity=1, position=1)
    columns.update(overrides)
    return columns


def assert_rejected_by_any(table, constraints, **columns):
    """둘 이상의 CHECK가 함께 걸리는 행이다. PostgreSQL이 먼저 평가하는 쪽은 규칙에 의존하지 않는다."""
    before = row_count(table)
    with pytest.raises(IntegrityError) as raised:
        with transaction.atomic():
            insert(table, **columns)
    assert raised.value.__cause__.diag.constraint_name in constraints
    assert row_count(table) == before


def make_order(org, **overrides):
    return SalesOrder.objects.create(org=org, order_no=f"SO-TEST-{new_id().hex[:12]}", status=OrderStatus.DRAFT, **overrides)


# ---------- 품목의 조직과 주문과 상품 연결 ----------


def test_line_accepts_order_and_product_of_the_same_organization(world):
    order = make_order(world.org_a)
    insert(LINE_TABLE, **line_columns(world.org_a, order.id, world.product_a1))
    assert row_count(LINE_TABLE) == 1


def test_line_rejects_order_of_another_organization(world):
    order_b = make_order(world.org_b)
    assert_rejected(
        LINE_TABLE, "order_line_org_order_fk", **line_columns(world.org_a, order_b.id, world.product_a1)
    )


def test_line_rejects_product_of_another_organization(world):
    order_a = make_order(world.org_a)
    assert_rejected(
        LINE_TABLE, "order_line_org_product_fk", **line_columns(world.org_a, order_a.id, world.product_b1)
    )


def test_line_rejects_unknown_order(world):
    assert_rejected(LINE_TABLE, "order_line_org_order_fk", **line_columns(world.org_a, new_id(), world.product_a1))


def test_line_rejects_unknown_product(world):
    order_a = make_order(world.org_a)
    columns = line_columns(world.org_a, order_a.id, world.product_a1, product_id=new_id())
    assert_rejected(LINE_TABLE, "order_line_org_product_fk", **columns)


# ---------- 원장과 품목 연결 ----------


def test_movement_rejects_order_line_of_a_different_sku_in_the_same_organization(world):
    line_a2 = make_order_line(world.org_a, world.product_a2)
    assert_rejected(
        MOVEMENT_TABLE,
        "stock_movement_org_product_order_line_fk",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 2, order_line_id=line_a2.id),
    )


def test_movement_rejects_order_line_of_another_organization(world):
    line_b = make_order_line(world.org_b, world.product_b1)
    assert_rejected(
        MOVEMENT_TABLE,
        "stock_movement_org_product_order_line_fk",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 2, order_line_id=line_b.id),
    )


def test_movement_rejects_unknown_order_line(world):
    assert_rejected(
        MOVEMENT_TABLE,
        "stock_movement_org_product_order_line_fk",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 2, order_line_id=new_id()),
    )


def test_movement_accepts_reserve_and_ship_on_the_matching_line(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=4)
    insert(MOVEMENT_TABLE, **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 4, order_line_id=line.id))
    shipment = make_shipment(world, line.id)
    insert(
        MOVEMENT_TABLE,
        **movement_columns(world.org_a, world.product_a1, world.user_a, "SHIP", -4, -4, order_line_id=line.id, shipment_id=shipment.id),
    )
    assert row_count(MOVEMENT_TABLE) == 2


def test_receipt_movement_with_null_order_line_is_still_accepted(world):
    # MATCH SIMPLE: order_line_id가 NULL이면 새 복합 FK는 검사하지 않는다.
    insert(
        MOVEMENT_TABLE,
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RECEIPT", 5, 0, receipt_id=world.receipt_a1.id),
    )
    assert row_count(MOVEMENT_TABLE) == 1


def test_second_reserve_for_the_same_line_is_still_rejected_by_the_partial_unique_index(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=2)
    insert(MOVEMENT_TABLE, **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 2, order_line_id=line.id))
    assert_rejected(
        MOVEMENT_TABLE,
        "stock_movement_order_line_type_uniq",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 2, order_line_id=line.id),
    )


def test_movement_accepts_release_after_reserve_and_a_second_release_is_rejected(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=4)
    insert(MOVEMENT_TABLE, **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 4, order_line_id=line.id))
    insert(MOVEMENT_TABLE, **movement_columns(world.org_a, world.product_a1, world.user_a, "RELEASE", 0, -4, order_line_id=line.id))
    assert row_count(MOVEMENT_TABLE) == 2
    assert_rejected(
        MOVEMENT_TABLE,
        "stock_movement_order_line_type_uniq",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RELEASE", 0, -4, order_line_id=line.id),
    )


def test_orm_field_maps_to_the_existing_column_and_reads_back(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=2)
    movement = StockMovement.objects.create(
        org=world.org_a,
        product=world.product_a1,
        type="RESERVE",
        on_hand_delta=0,
        reserved_delta=2,
        actor_user=world.user_a,
        order_line=line,
    )
    assert StockMovement._meta.get_field("order_line").column == "order_line_id"
    assert StockMovement.objects.get(pk=movement.pk).order_line_id == line.id
    assert list(StockMovement.objects.filter(order_line__order_id=line.order_id)) == [movement]


# ---------- 주문 상태 열 조합 ----------


def test_order_accepts_each_valid_state_combination(world):
    insert(ORDER_TABLE, **order_columns(world.org_a))
    insert(ORDER_TABLE, **order_columns(world.org_a, status="CONFIRMED", confirmed_at=CONFIRMED_AT))
    insert(
        ORDER_TABLE,
        **order_columns(
            world.org_a,
            status="SHIPPED",
            confirmed_at=CONFIRMED_AT,
            shipped_at=SHIPPED_AT,
            shipped_by_user_id=world.user_a.id,
        ),
    )
    assert row_count(ORDER_TABLE) == 3


def test_order_accepts_cancelled_with_and_without_a_note(world):
    # 1.0: CANCELLED는 확정된 적이 있고 출고된 적이 없으며 취소 시각과 취소한 사람이 있다. 사유 메모는 선택이다.
    cancelled = dict(
        status="CANCELLED", confirmed_at=CONFIRMED_AT, cancelled_at=CANCELLED_AT, cancelled_by_user_id=world.user_a.id
    )
    insert(ORDER_TABLE, **order_columns(world.org_a, **cancelled))
    insert(ORDER_TABLE, **order_columns(world.org_a, **cancelled, cancel_note="거래처 요청"))
    assert row_count(ORDER_TABLE) == 2


def test_order_accepts_partially_shipped_and_closed_state_combinations(world):
    # 2.0 I-4(6-A, 6-D, 6-E): 일부 출고는 확정된 적이 있고 shipped_*가 비어 있다(shipped_*는 완료 출고의 시각과 사람). 종결은 종결 시각과 종결한 사람이 있고 사유 메모는 선택이다.
    insert(ORDER_TABLE, **order_columns(world.org_a, status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT))
    closed = dict(status="CLOSED", confirmed_at=CONFIRMED_AT, closed_at=CLOSED_AT, closed_by_user_id=world.user_a.id)
    insert(ORDER_TABLE, **order_columns(world.org_a, **closed))
    insert(ORDER_TABLE, **order_columns(world.org_a, **closed, close_note="거래처가 남은 수량을 취소함"))
    assert row_count(ORDER_TABLE) == 3


def test_order_rejects_closer_without_membership_in_the_organization(world):
    assert_rejected(
        ORDER_TABLE,
        "sales_order_org_closed_by_membership_fk",
        **order_columns(
            world.org_a, status="CLOSED", confirmed_at=CONFIRMED_AT, closed_at=CLOSED_AT, closed_by_user_id=world.user_b.id
        ),
    )


def test_order_status_column_holds_the_longest_status_value(world):
    # 열 길이는 9에서 32가 됐다(PARTIALLY_SHIPPED는 17자, 2.0 계획 E2-2).
    insert(ORDER_TABLE, **order_columns(world.org_a, status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT))
    with connection.cursor() as cursor:
        cursor.execute("SELECT character_maximum_length FROM information_schema.columns WHERE table_name = 'sales_salesorder' AND column_name = 'status'")
        assert cursor.fetchone()[0] == 32


INVALID_STATE_ROWS = {
    "DRAFT with confirmed_at": dict(status="DRAFT", confirmed_at=CONFIRMED_AT),
    "DRAFT with shipped_at": dict(status="DRAFT", shipped_at=SHIPPED_AT),
    "DRAFT with shipped_by_user": dict(status="DRAFT", shipped_by_user_id="user_a"),
    "CONFIRMED without confirmed_at": dict(status="CONFIRMED"),
    "CONFIRMED with shipped_at": dict(status="CONFIRMED", confirmed_at=CONFIRMED_AT, shipped_at=SHIPPED_AT),
    "CONFIRMED with shipped_by_user": dict(status="CONFIRMED", confirmed_at=CONFIRMED_AT, shipped_by_user_id="user_a"),
    "SHIPPED without shipped_by_user": dict(status="SHIPPED", confirmed_at=CONFIRMED_AT, shipped_at=SHIPPED_AT),
    "SHIPPED without shipped_at": dict(status="SHIPPED", confirmed_at=CONFIRMED_AT, shipped_by_user_id="user_a"),
    "SHIPPED without confirmed_at": dict(status="SHIPPED", shipped_at=SHIPPED_AT, shipped_by_user_id="user_a"),
    "SHIPPED with nothing": dict(status="SHIPPED"),
    "DRAFT with cancelled_at": dict(status="DRAFT", cancelled_at=CANCELLED_AT),
    "DRAFT with cancel_note": dict(status="DRAFT", cancel_note="메모"),
    "CONFIRMED with cancelled_at": dict(status="CONFIRMED", confirmed_at=CONFIRMED_AT, cancelled_at=CANCELLED_AT),
    "CONFIRMED with cancelled_by_user": dict(status="CONFIRMED", confirmed_at=CONFIRMED_AT, cancelled_by_user_id="user_a"),
    "CONFIRMED with cancel_note": dict(status="CONFIRMED", confirmed_at=CONFIRMED_AT, cancel_note="메모"),
    "SHIPPED with cancelled_at": dict(
        status="SHIPPED", confirmed_at=CONFIRMED_AT, shipped_at=SHIPPED_AT, shipped_by_user_id="user_a", cancelled_at=CANCELLED_AT
    ),
    "CANCELLED with nothing": dict(status="CANCELLED"),
    "CANCELLED without confirmed_at": dict(status="CANCELLED", cancelled_at=CANCELLED_AT, cancelled_by_user_id="user_a"),
    "CANCELLED without cancelled_at": dict(status="CANCELLED", confirmed_at=CONFIRMED_AT, cancelled_by_user_id="user_a"),
    "CANCELLED without cancelled_by_user": dict(status="CANCELLED", confirmed_at=CONFIRMED_AT, cancelled_at=CANCELLED_AT),
    "CANCELLED with shipped_at": dict(
        status="CANCELLED", confirmed_at=CONFIRMED_AT, shipped_at=SHIPPED_AT, cancelled_at=CANCELLED_AT, cancelled_by_user_id="user_a"
    ),
    "PARTIALLY_SHIPPED without confirmed_at": dict(status="PARTIALLY_SHIPPED"),
    "PARTIALLY_SHIPPED with shipped_at": dict(status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT, shipped_at=SHIPPED_AT),
    "PARTIALLY_SHIPPED with shipped_by_user": dict(status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT, shipped_by_user_id="user_a"),
    "PARTIALLY_SHIPPED with cancelled_at": dict(status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT, cancelled_at=CANCELLED_AT),
    "PARTIALLY_SHIPPED with closed_at": dict(status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT, closed_at=CLOSED_AT),
    "PARTIALLY_SHIPPED with close_note": dict(status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT, close_note="메모"),
    "CLOSED with nothing": dict(status="CLOSED"),
    "CLOSED without confirmed_at": dict(status="CLOSED", closed_at=CLOSED_AT, closed_by_user_id="user_a"),
    "CLOSED without closed_at": dict(status="CLOSED", confirmed_at=CONFIRMED_AT, closed_by_user_id="user_a"),
    "CLOSED without closed_by_user": dict(status="CLOSED", confirmed_at=CONFIRMED_AT, closed_at=CLOSED_AT),
    "CLOSED with shipped_at": dict(
        status="CLOSED", confirmed_at=CONFIRMED_AT, shipped_at=SHIPPED_AT, closed_at=CLOSED_AT, closed_by_user_id="user_a"
    ),
    "CLOSED with shipped_by_user": dict(
        status="CLOSED", confirmed_at=CONFIRMED_AT, shipped_by_user_id="user_a", closed_at=CLOSED_AT, closed_by_user_id="user_a"
    ),
    "CLOSED with cancelled_at": dict(
        status="CLOSED", confirmed_at=CONFIRMED_AT, closed_at=CLOSED_AT, closed_by_user_id="user_a", cancelled_at=CANCELLED_AT
    ),
    "CONFIRMED with closed_at": dict(status="CONFIRMED", confirmed_at=CONFIRMED_AT, closed_at=CLOSED_AT),
    "CONFIRMED with close_note": dict(status="CONFIRMED", confirmed_at=CONFIRMED_AT, close_note="메모"),
    "DRAFT with closed_by_user": dict(status="DRAFT", closed_by_user_id="user_a"),
    "SHIPPED with closed_at": dict(
        status="SHIPPED", confirmed_at=CONFIRMED_AT, shipped_at=SHIPPED_AT, shipped_by_user_id="user_a", closed_at=CLOSED_AT
    ),
    "CANCELLED with closed_at": dict(
        status="CANCELLED", confirmed_at=CONFIRMED_AT, cancelled_at=CANCELLED_AT, cancelled_by_user_id="user_a", closed_at=CLOSED_AT
    ),
    "CANCELLED with shipped_by_user": dict(
        status="CANCELLED", confirmed_at=CONFIRMED_AT, shipped_by_user_id="user_a", cancelled_at=CANCELLED_AT, cancelled_by_user_id="user_a"
    ),
}


@pytest.mark.parametrize("case", list(INVALID_STATE_ROWS), ids=list(INVALID_STATE_ROWS))
def test_order_rejects_invalid_state_column_combinations(world, case):
    overrides = dict(INVALID_STATE_ROWS[case])
    for column in ("shipped_by_user_id", "cancelled_by_user_id", "closed_by_user_id"):
        if overrides.get(column) == "user_a":
            overrides[column] = world.user_a.id
    assert_rejected(ORDER_TABLE, "sales_order_state_columns", **order_columns(world.org_a, **overrides))


def test_order_rejects_unknown_status(world):
    # 상태 목록 CHECK와 상태 조합 CHECK가 함께 걸린다. 어느 쪽이든 이름 있는 제약이어야 한다.
    assert_rejected_by_any(
        ORDER_TABLE,
        {"sales_order_status_valid", "sales_order_state_columns"},
        **order_columns(world.org_a, status="ARCHIVED"),
    )
    assert_rejected_by_any(
        ORDER_TABLE,
        {"sales_order_status_valid", "sales_order_state_columns"},
        **order_columns(world.org_a, status="draft"),
    )


def test_order_status_check_rejects_unknown_status_on_its_own(world):
    # 상태 조합 CHECK를 이 트랜잭션 안에서만 빼고, 상태 목록 CHECK 하나가 알 수 없는 상태를 거절하는지 본다.
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("ALTER TABLE sales_salesorder DROP CONSTRAINT sales_order_state_columns")
        with pytest.raises(IntegrityError) as raised:
            with transaction.atomic():
                insert(ORDER_TABLE, **order_columns(world.org_a, status="ARCHIVED"))
        assert raised.value.__cause__.diag.constraint_name == "sales_order_status_valid"
        transaction.set_rollback(True)
    with connection.cursor() as cursor:
        cursor.execute("SELECT count(*) FROM pg_constraint WHERE conname = 'sales_order_state_columns'")
        assert cursor.fetchone()[0] == 1


@pytest.mark.parametrize("version", [0, -1, -2147483648])
def test_order_rejects_non_positive_version(world, version):
    assert_rejected(ORDER_TABLE, "sales_order_version_positive", **order_columns(world.org_a, version=version))


def test_order_accepts_version_one_and_the_integer_limit(world):
    insert(ORDER_TABLE, **order_columns(world.org_a, version=1))
    insert(ORDER_TABLE, **order_columns(world.org_a, version=2147483647))
    assert row_count(ORDER_TABLE) == 2


def test_order_rejects_canceller_without_membership_in_the_organization(world):
    assert_rejected(
        ORDER_TABLE,
        "sales_order_org_cancelled_by_membership_fk",
        **order_columns(
            world.org_a,
            status="CANCELLED",
            confirmed_at=CONFIRMED_AT,
            cancelled_at=CANCELLED_AT,
            cancelled_by_user_id=world.user_b.id,
        ),
    )


def test_order_rejects_shipper_without_membership_in_the_organization(world):
    assert_rejected(
        ORDER_TABLE,
        "sales_order_org_shipped_by_membership_fk",
        **order_columns(
            world.org_a,
            status="SHIPPED",
            confirmed_at=CONFIRMED_AT,
            shipped_at=SHIPPED_AT,
            shipped_by_user_id=world.user_b.id,
        ),
    )


def test_order_without_shipper_does_not_check_membership(world):
    insert(ORDER_TABLE, **order_columns(world.org_a))
    assert row_count(ORDER_TABLE) == 1


def test_order_timestamps_default_to_the_database_clock(world):
    order = make_order(world.org_a)
    order.refresh_from_db()
    assert order.created_at is not None and order.updated_at is not None
    assert order.version == 1 and order.confirmed_at is None and order.shipped_at is None


# ---------- 품목 수량과 위치 ----------


@pytest.mark.parametrize("quantity", [0, -1, 1000001])
def test_line_rejects_quantity_out_of_range(world, quantity):
    order = make_order(world.org_a)
    assert_rejected(
        LINE_TABLE,
        "order_line_quantity_range",
        **line_columns(world.org_a, order.id, world.product_a1, quantity=quantity),
    )


def test_line_accepts_quantity_limits(world):
    order = make_order(world.org_a)
    insert(LINE_TABLE, **line_columns(world.org_a, order.id, world.product_a1, quantity=1))
    insert(LINE_TABLE, **line_columns(world.org_a, order.id, world.product_a2, quantity=1000000, position=2))
    assert row_count(LINE_TABLE) == 2


@pytest.mark.parametrize("position", [0, 21, -1])
def test_line_rejects_position_out_of_range(world, position):
    order = make_order(world.org_a)
    assert_rejected(
        LINE_TABLE,
        "order_line_position_range",
        **line_columns(world.org_a, order.id, world.product_a1, position=position),
    )


def test_line_accepts_position_limits_and_repeated_positions(world):
    order = make_order(world.org_a)
    insert(LINE_TABLE, **line_columns(world.org_a, order.id, world.product_a1, position=1))
    insert(LINE_TABLE, **line_columns(world.org_a, order.id, world.product_a2, position=20))
    # position에는 유일 제약이 없다. 수정 중 순서를 바꾸는 중간 상태를 허용하기 위해서다.
    other = make_order(world.org_a)
    insert(LINE_TABLE, **line_columns(world.org_a, other.id, world.product_a1, position=1))
    third = make_order(world.org_a)
    insert(LINE_TABLE, **line_columns(world.org_a, third.id, world.product_a1, position=3))
    insert(LINE_TABLE, **line_columns(world.org_a, third.id, world.product_a2, position=3))
    assert row_count(LINE_TABLE) == 5


def test_same_product_twice_in_one_order_is_rejected(world):
    order = make_order(world.org_a)
    insert(LINE_TABLE, **line_columns(world.org_a, order.id, world.product_a1))
    assert_rejected(
        LINE_TABLE,
        "order_line_order_product_uniq",
        **line_columns(world.org_a, order.id, world.product_a1, position=2),
    )


def test_same_product_in_another_order_is_accepted(world):
    first, second = make_order(world.org_a), make_order(world.org_a)
    insert(LINE_TABLE, **line_columns(world.org_a, first.id, world.product_a1))
    insert(LINE_TABLE, **line_columns(world.org_a, second.id, world.product_a1))
    assert row_count(LINE_TABLE) == 2


# ---------- order_no ----------


def test_duplicate_order_no_in_one_organization_is_rejected(world):
    insert(ORDER_TABLE, **order_columns(world.org_a, order_no="SO-2026-000001"))
    assert_rejected(ORDER_TABLE, "sales_order_org_order_no_uniq", **order_columns(world.org_a, order_no="SO-2026-000001"))


def test_same_order_no_in_another_organization_is_accepted(world):
    insert(ORDER_TABLE, **order_columns(world.org_a, order_no="SO-2026-000001"))
    insert(ORDER_TABLE, **order_columns(world.org_b, order_no="SO-2026-000001"))
    assert row_count(ORDER_TABLE) == 2


# ---------- 삭제 보호 ----------


def raw_delete_is_rejected(table, row_id):
    before = row_count(table)
    with pytest.raises(IntegrityError):
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(f"DELETE FROM {table} WHERE id = %s", [row_id])
    assert row_count(table) == before


def test_order_with_lines_cannot_be_deleted(world):
    line = make_order_line(world.org_a, world.product_a1)
    raw_delete_is_rejected(ORDER_TABLE, line.order_id)
    with pytest.raises(ProtectedError):
        line.order.delete()
    assert SalesOrder.objects.filter(pk=line.order_id).exists()


def test_order_line_with_movements_cannot_be_deleted(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=2)
    insert(MOVEMENT_TABLE, **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 2, order_line_id=line.id))
    raw_delete_is_rejected(LINE_TABLE, line.id)
    with pytest.raises(ProtectedError):
        line.delete()
    assert OrderLine.objects.filter(pk=line.pk).exists()
    assert row_count(MOVEMENT_TABLE) == 1


def test_product_and_shipper_referenced_by_orders_cannot_be_deleted(world):
    make_order_line(world.org_a, world.product_a1)
    raw_delete_is_rejected("catalog_product", world.product_a1.id)
    with pytest.raises(ProtectedError):
        world.product_a1.delete()
    SalesOrder.objects.create(
        org=world.org_a,
        order_no="SO-TEST-SHIPPED",
        status=OrderStatus.SHIPPED,
        confirmed_at=CONFIRMED_AT,
        shipped_at=SHIPPED_AT,
        shipped_by_user=world.user_a,
    )
    before = row_count("organizations_membership")
    with pytest.raises(IntegrityError):
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(
                "DELETE FROM organizations_membership WHERE org_id = %s AND user_id = %s",
                [world.org_a.id, world.user_a.id],
            )
    assert row_count("organizations_membership") == before


# ---------- 복합 FK와 인덱스 정의 ----------


def test_new_composite_foreign_keys_are_defined_without_cascading_delete():
    found = composite_foreign_keys()
    assert NEW_FOREIGN_KEYS <= set(found)
    for name in NEW_FOREIGN_KEYS:
        assert (found[name][0], found[name][1]) == EXPECTED_FOREIGN_KEYS[name], name
        assert found[name][2] == "a", name  # NO ACTION
    assert set(found) == set(EXPECTED_FOREIGN_KEYS)


def test_new_composite_foreign_keys_use_match_simple():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT conname, confmatchtype, condeferrable FROM pg_constraint WHERE conname = ANY(%s)",
            [sorted(NEW_FOREIGN_KEYS)],
        )
        rows = {name: (match, deferrable) for name, match, deferrable in cursor.fetchall()}
    assert set(rows) == NEW_FOREIGN_KEYS
    assert set(rows.values()) == {("s", False)}


def test_ledger_has_no_single_column_foreign_key_on_order_line_id():
    # db_constraint=False라 Django가 해시 이름의 단일 열 FK를 만들지 않는다. 복합 FK 하나만 order_line_id를 참조한다.
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT c.conname, array_length(c.conkey, 1)
            FROM pg_constraint c
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
            WHERE c.contype = 'f' AND c.conrelid = 'inventory_stockmovement'::regclass AND a.attname = 'order_line_id'
            """
        )
        assert cursor.fetchall() == [("stock_movement_org_product_order_line_fk", 3)]


def indexes_before_shipments(indexes):
    """출고 건 마이그레이션(inventory 0008~0010)이 바꾸거나 더한 인덱스를 뺀 목록. 그 앞 마이그레이션의 되돌리기 시험이 비교한다."""
    return [
        item
        for item in indexes
        if item[0]
        not in (
            "stock_movement_order_line_type_uniq",
            "stock_movement_ship_uniq",
            "stock_mv_org_shipment_idx",
            "stock_movement_return_uniq",
            "stock_mv_org_return_idx",
        )
    ]


def ledger_constraint_and_index_definitions():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid = 'inventory_stockmovement'::regclass AND contype IN ('c', 'u') ORDER BY conname"
        )
        constraints = cursor.fetchall()
        cursor.execute(
            "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'inventory_stockmovement' ORDER BY indexname"
        )
        return constraints, cursor.fetchall()


def test_partial_unique_index_is_narrowed_to_reserve_and_release_and_the_check_knows_release():
    # 2.0 I-3: SHIP은 출고 건마다 하나(stock_movement_ship_uniq)라서 이 인덱스는 RESERVE와 RELEASE만 막는다.
    constraints, indexes = ledger_constraint_and_index_definitions()
    index = dict(indexes)["stock_movement_order_line_type_uniq"]
    assert "UNIQUE" in index and "(org_id, order_line_id, type)" in index
    assert "RESERVE" in index and "RELEASE" in index and "SHIP" not in index
    check = dict(constraints)["stock_movement_type_source_deltas"]
    assert "order_line_id IS NULL" in check and "order_line_id IS NOT NULL" in check
    assert "RELEASE" in check


# ---------- 마이그레이션 되돌리기와 재적용 ----------


def existing_tables():
    with connection.cursor() as cursor:
        return set(connection.introspection.table_names(cursor))


def ledger_columns(include_adjust=False):
    """원장의 열. 재고 조정의 사유와 메모(inventory 0005)와 출고 건(inventory 0008)은 이 파일의 되돌리기 시험이 다루는 0001~0004에는 없으므로 기본은 뺀다."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
            "WHERE table_name = 'inventory_stockmovement' ORDER BY column_name"
        )
        columns = cursor.fetchall()
    return [
        column for column in columns if include_adjust or column[0] not in ("adjust_reason", "adjust_note", "shipment_id", "return_record_id")
    ]


@pytest.mark.django_db(transaction=True)
def test_sales_migration_reverse_removes_the_new_foreign_key_and_keeps_the_ledger_intact():
    columns_before = ledger_columns()
    definitions_before = ledger_constraint_and_index_definitions()
    assert {"sales_salesorder", "sales_orderline"} <= existing_tables()
    try:
        # RELEASE를 아는 원장 CHECK(inventory 0004)는 sales를 되돌릴 때 함께 되돌려지므로 그 전의 정의를 기준으로 삼는다.
        call_command("migrate", "inventory", "0003", verbosity=0)
        definitions_without_release = ledger_constraint_and_index_definitions()
        call_command("migrate", verbosity=0)
        # sales를 되돌리면 이를 참조하는 inventory 0002도 먼저 되돌려진다.
        call_command("migrate", "sales", "zero", verbosity=0)
        tables = existing_tables()
        assert not {"sales_salesorder", "sales_orderline"} & tables
        assert "inventory_stockmovement" in tables
        assert ledger_columns() == columns_before
        assert ledger_constraint_and_index_definitions() == definitions_without_release
        old_keys = set(EXPECTED_FOREIGN_KEYS) - NEW_FOREIGN_KEYS
        assert set(composite_foreign_keys()) == old_keys
    finally:
        call_command("migrate", verbosity=0)
    assert {"sales_salesorder", "sales_orderline"} <= existing_tables()
    assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS)
    assert ledger_columns() == columns_before
    assert ledger_constraint_and_index_definitions() == definitions_before


@pytest.mark.django_db(transaction=True)
def test_inventory_0002_reverse_removes_only_the_ledger_foreign_key():
    columns_before = ledger_columns()
    definitions_before = ledger_constraint_and_index_definitions()
    try:
        call_command("migrate", "inventory", "0003", verbosity=0)
        definitions_without_release = ledger_constraint_and_index_definitions()
        call_command("migrate", "inventory", "0001", verbosity=0)
        # 주문 테이블과 그 복합 FK는 그대로이고 원장의 새 복합 FK만 사라진다.
        assert {"sales_salesorder", "sales_orderline"} <= existing_tables()
        assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS) - {
            "stock_movement_org_product_order_line_fk",
            "stock_movement_org_shipment_fk",
            "stock_movement_org_return_record_fk",
            "receipt_org_product_po_line_fk",
        }
        assert ledger_columns() == columns_before
        assert ledger_constraint_and_index_definitions() == definitions_without_release
    finally:
        call_command("migrate", verbosity=0)
    assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS)
    assert ledger_columns() == columns_before
    assert ledger_constraint_and_index_definitions() == definitions_before


@pytest.mark.django_db(transaction=True)
def test_inventory_0004_reverse_removes_release_from_the_ledger_check_and_reapplies_it():
    definitions_before = ledger_constraint_and_index_definitions()
    assert "RELEASE" in dict(definitions_before[0])["stock_movement_type_source_deltas"]
    try:
        call_command("migrate", "inventory", "0003", verbosity=0)
        constraints, indexes = ledger_constraint_and_index_definitions()
        assert "RELEASE" not in dict(constraints)["stock_movement_type_source_deltas"]
        assert indexes_before_shipments(indexes) == indexes_before_shipments(definitions_before[1])
        # 출고 건 마이그레이션(2.0 I-3)을 되돌리면 유일 인덱스가 옛 정의(품목 행당 한 행)로 돌아간다.
        assert "WHERE (order_line_id IS NOT NULL)" in dict(indexes)["stock_movement_order_line_type_uniq"]
        assert "stock_movement_ship_uniq" not in dict(indexes)
    finally:
        call_command("migrate", verbosity=0)
    assert ledger_constraint_and_index_definitions() == definitions_before


@pytest.mark.django_db(transaction=True)
def test_inventory_0005_reverse_removes_adjust_from_the_ledger_and_reapplies_it():
    columns_before = ledger_columns(include_adjust=True)
    definitions_before = ledger_constraint_and_index_definitions()
    assert {"adjust_reason", "adjust_note"} <= {column[0] for column in columns_before}
    assert "ADJUST" in dict(definitions_before[0])["stock_movement_type_source_deltas"]
    assert "stock_movement_adjust_detail" in dict(definitions_before[0])
    try:
        call_command("migrate", "inventory", "0004", verbosity=0)
        constraints, indexes = ledger_constraint_and_index_definitions()
        assert not {"adjust_reason", "adjust_note"} & {column[0] for column in ledger_columns(include_adjust=True)}
        assert "ADJUST" not in dict(constraints)["stock_movement_type_source_deltas"]
        assert "stock_movement_adjust_detail" not in dict(constraints)
        assert indexes_before_shipments(indexes) == indexes_before_shipments(definitions_before[1])
    finally:
        call_command("migrate", verbosity=0)
    assert ledger_columns(include_adjust=True) == columns_before
    assert ledger_constraint_and_index_definitions() == definitions_before


@pytest.mark.django_db(transaction=True)
def test_inventory_0005_reverse_refuses_while_adjust_rows_exist_and_deletes_nothing(world):
    from django.db.migrations.exceptions import IrreversibleError

    insert(
        "inventory_stockmovement",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "ADJUST", -3, 0, adjust_reason="COUNT_DIFF"),
    )
    try:
        # 출고 건 마이그레이션(0008~0010)은 먼저 되돌려진다. 거절하는 것은 그 다음의 0005다.
        call_command("migrate", "inventory", "0005", verbosity=0)
        definitions_before = ledger_constraint_and_index_definitions()
        with pytest.raises(IrreversibleError, match="ADJUST"):
            call_command("migrate", "inventory", "0004", verbosity=0)
        # 거절은 아무것도 지우지 않고 스키마도 그대로다. 출고 건 열이 없는 상태라 ORM이 아니라 SQL로 읽는다.
        assert row_count("inventory_stockmovement") == 1
        with connection.cursor() as cursor:
            cursor.execute("SELECT adjust_reason FROM inventory_stockmovement")
            assert cursor.fetchone()[0] == "COUNT_DIFF"
        assert {"adjust_reason", "adjust_note"} <= {column[0] for column in ledger_columns(include_adjust=True)}
        assert ledger_constraint_and_index_definitions() == definitions_before
    finally:
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM inventory_stockmovement")
        call_command("migrate", verbosity=0)


@pytest.mark.django_db(transaction=True)
def test_sales_0002_reverse_removes_the_cancel_columns_and_the_old_state_check_comes_back():
    try:
        call_command("migrate", "sales", "0001", verbosity=0)
        with connection.cursor() as cursor:
            columns = {c.name for c in connection.introspection.get_table_description(cursor, ORDER_TABLE)}
        assert not {"cancelled_at", "cancelled_by_user_id", "cancel_note"} & columns
        assert "sales_order_org_cancelled_by_membership_fk" not in composite_foreign_keys()
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'sales_order_status_valid'")
            assert "CANCELLED" not in cursor.fetchone()[0]
    finally:
        call_command("migrate", verbosity=0)
    with connection.cursor() as cursor:
        columns = {c.name for c in connection.introspection.get_table_description(cursor, ORDER_TABLE)}
    assert {"cancelled_at", "cancelled_by_user_id", "cancel_note"} <= columns
    assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS)


@pytest.mark.django_db(transaction=True)
def test_sales_0003_reverse_removes_the_customer_column_and_its_composite_foreign_key():
    try:
        call_command("migrate", "sales", "0002", verbosity=0)
        with connection.cursor() as cursor:
            columns = {c.name for c in connection.introspection.get_table_description(cursor, ORDER_TABLE)}
        assert "customer_id" not in columns
        assert "sales_order_org_customer_fk" not in composite_foreign_keys()
    finally:
        call_command("migrate", verbosity=0)
    with connection.cursor() as cursor:
        columns = {c.name for c in connection.introspection.get_table_description(cursor, ORDER_TABLE)}
    assert "customer_id" in columns
    assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS)


@pytest.mark.django_db(transaction=True)
def test_sales_0008_reverse_restores_the_old_status_column_and_checks_and_refuses_while_new_states_exist(world):
    """2.0 I-4: 되돌리면 상태 열은 다시 9자, 종결 열과 복합 FK는 사라지고 옛 상태 CHECK가 돌아온다. 새 상태의 주문이 있으면 아무것도 바꾸기 전에 멈춘다."""
    insert(ORDER_TABLE, **order_columns(world.org_a, status="PARTIALLY_SHIPPED", confirmed_at=CONFIRMED_AT, order_no="SO-RAW-PARTIAL"))
    try:
        with pytest.raises(RuntimeError, match="SO-RAW-PARTIAL"):
            call_command("migrate", "sales", "0007", verbosity=0)
        # 거절은 아무것도 바꾸지 않았다.
        with connection.cursor() as cursor:
            columns = {c.name for c in connection.introspection.get_table_description(cursor, ORDER_TABLE)}
        assert {"closed_at", "closed_by_user_id", "close_note"} <= columns
        assert "sales_order_org_closed_by_membership_fk" in composite_foreign_keys()
        assert row_count(ORDER_TABLE) == 1
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM sales_salesorder WHERE order_no = 'SO-RAW-PARTIAL'")
        call_command("migrate", "sales", "0007", verbosity=0)
        with connection.cursor() as cursor:
            columns = {c.name for c in connection.introspection.get_table_description(cursor, ORDER_TABLE)}
            cursor.execute("SELECT character_maximum_length FROM information_schema.columns WHERE table_name = 'sales_salesorder' AND column_name = 'status'")
            assert cursor.fetchone()[0] == 9
            cursor.execute("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'sales_order_state_columns'")
            old_definition = cursor.fetchone()[0]
        assert not {"closed_at", "closed_by_user_id", "close_note"} & columns
        assert "sales_order_org_closed_by_membership_fk" not in composite_foreign_keys()
        assert "PARTIALLY_SHIPPED" not in old_definition and "closed" not in old_definition
    finally:
        call_command("migrate", verbosity=0)
    with connection.cursor() as cursor:
        cursor.execute("SELECT character_maximum_length FROM information_schema.columns WHERE table_name = 'sales_salesorder' AND column_name = 'status'")
        assert cursor.fetchone()[0] == 32
    assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS)


def test_rows_the_previous_code_writes_still_satisfy_the_rewritten_checks(world):
    """배포 창 호환: 옛 코드는 DRAFT, CONFIRMED, SHIPPED, CANCELLED만, closed_* 열을 모르고(INSERT, UPDATE에 나오지 않는다) 쓴다. 그 행은 다시 쓴 CHECK를 그대로 통과한다.

    옛 코드의 전이(CONFIRMED에서 SHIPPED, 확정 취소)를 UPDATE로 그대로 따라 한다.
    """
    columns = order_columns(world.org_a, status="CONFIRMED", confirmed_at=CONFIRMED_AT)
    insert(ORDER_TABLE, **columns)
    with connection.cursor() as cursor:
        cursor.execute(
            "UPDATE sales_salesorder SET status = 'SHIPPED', version = version + 1, shipped_at = %s, shipped_by_user_id = %s WHERE id = %s",
            [SHIPPED_AT, world.user_a.id, columns["id"]],
        )
    cancelled = order_columns(world.org_a, status="CONFIRMED", confirmed_at=CONFIRMED_AT)
    insert(ORDER_TABLE, **cancelled)
    with connection.cursor() as cursor:
        cursor.execute(
            "UPDATE sales_salesorder SET status = 'CANCELLED', cancelled_at = %s, cancelled_by_user_id = %s, cancel_note = '메모' WHERE id = %s",
            [CANCELLED_AT, world.user_a.id, cancelled["id"]],
        )
    assert row_count(ORDER_TABLE) == 2
