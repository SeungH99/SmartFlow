"""T2 데이터 모델 검증: catalog, inventory, idempotency의 DB 제약.

거절 테스트는 모델 검증을 거치지 않는 raw SQL로 PostgreSQL에 직접 쓴다.
각 실패 문장은 transaction.atomic 안에서 실행해 테스트가 이어지게 하고,
실패 뒤 행 수가 그대로인지 확인한다(검증 계획 A5 DB 부분, A8).
"""

import uuid
from types import SimpleNamespace

import pytest
from django.core.management import call_command
from django.db import IntegrityError, connection, transaction

from catalog.models import Product, normalize_sku
from idempotency.models import IdempotencyRecord
from inventory.models import Receipt, StockBalance, StockMovement
from organizations.models import Membership, Organization, Role, User
from sales.models import OrderLine, OrderReturn, OrderStatus, SalesOrder, Shipment

pytestmark = pytest.mark.django_db

INT_MAX = 2147483647


def new_id():
    return uuid.uuid4()


def row_count(table):
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT count(*) FROM {table}")
        return cursor.fetchone()[0]


def insert(table, **columns):
    names = ", ".join(columns)
    marks = ", ".join(["%s"] * len(columns))
    with connection.cursor() as cursor:
        cursor.execute(f"INSERT INTO {table} ({names}) VALUES ({marks})", list(columns.values()))


def assert_rejected(table, constraint, **columns):
    """raw INSERT가 이름 있는 제약으로 거절되고 행이 늘지 않았음을 확인한다."""
    before = row_count(table)
    with pytest.raises(IntegrityError) as raised:
        with transaction.atomic():
            insert(table, **columns)
    assert raised.value.__cause__.diag.constraint_name == constraint
    assert row_count(table) == before


@pytest.fixture
def world():
    org_a = Organization.objects.create(name="가상 A")
    org_b = Organization.objects.create(name="가상 B")
    user_a = User.objects.create(username="user-a")
    user_b = User.objects.create(username="user-b")
    Membership.objects.create(org=org_a, user=user_a, role=Role.WAREHOUSE)
    Membership.objects.create(org=org_b, user=user_b, role=Role.WAREHOUSE)
    product_a1 = Product.objects.create(org=org_a, sku="AAA-1", name="A 상품 1")
    product_a2 = Product.objects.create(org=org_a, sku="AAA-2", name="A 상품 2")
    product_b1 = Product.objects.create(org=org_b, sku="AAA-1", name="B 상품 1")
    receipt_a1 = Receipt.objects.create(
        org=org_a, receipt_no="RC-2026-000001", product=product_a1, quantity=5, received_by_user=user_a
    )
    return SimpleNamespace(
        org_a=org_a,
        org_b=org_b,
        user_a=user_a,
        user_b=user_b,
        product_a1=product_a1,
        product_a2=product_a2,
        product_b1=product_b1,
        receipt_a1=receipt_a1,
    )


def balance_columns(org, product, on_hand=0, reserved=0):
    return dict(org_id=org.id, product_id=product.id, on_hand=on_hand, reserved=reserved)


def receipt_columns(org, product, user, quantity=1):
    return dict(
        id=new_id(),
        org_id=org.id,
        receipt_no=f"RC-2026-{uuid.uuid4().int % 900000 + 100000}",
        product_id=product.id,
        quantity=quantity,
        received_by_user_id=user.id,
    )


def movement_columns(
    org, product, user, type, on_hand_delta, reserved_delta, receipt_id=None, order_line_id=None,
    adjust_reason=None, adjust_note=None, shipment_id=None, return_record_id=None,
):
    return dict(
        id=new_id(),
        org_id=org.id,
        product_id=product.id,
        type=type,
        on_hand_delta=on_hand_delta,
        reserved_delta=reserved_delta,
        actor_user_id=user.id,
        receipt_id=receipt_id,
        order_line_id=order_line_id,
        adjust_reason=adjust_reason,
        adjust_note=adjust_note,
        shipment_id=shipment_id,
        return_record_id=return_record_id,
    )


def make_shipment(world, line_id):
    """주문 품목이 속한 주문의 출고 건 한 개(SHIP 행이 가리킬 대상, 2.0 I-5부터 SHIP은 출고 건이 꼭 있다)."""
    order = OrderLine.objects.get(id=line_id).order
    return Shipment.objects.create(
        org=order.org, shipment_no=f"SH-TEST-{new_id().hex[:8]}", order=order, shipped_at=order.created_at, shipped_by_user=world.user_a
    )


def make_order_line(org, product, quantity=1, position=1, order=None):
    """실제 주문(DRAFT)과 품목 한 행을 만든다. order를 주면 그 주문에 품목만 더한다. 원장 행이 가리킬 대상이다."""
    if order is None:
        order = SalesOrder.objects.create(org=org, order_no=f"SO-TEST-{new_id().hex[:12]}", status=OrderStatus.DRAFT)
    return OrderLine.objects.create(org=org, order=order, product=product, quantity=quantity, position=position)


def idempotency_columns(org, user, **overrides):
    columns = dict(
        id=new_id(),
        org_id=org.id,
        user_id=user.id,
        operation="receipt.create",
        target_key="collection",
        key=new_id(),
        request_hash="0" * 64,
        response_status=None,
        response_body=None,
    )
    columns.update(overrides)
    return columns


# ---------- Product ----------


def test_sku_is_normalized_on_save_and_by_helper(world):
    assert normalize_sku(" twl 4080\tgy\n") == "TWL4080GY"
    product = Product.objects.create(org=world.org_a, sku="  mug-350 cr ", name="머그")
    product.refresh_from_db()
    assert product.sku == "MUG-350CR"


def test_duplicate_sku_through_save_is_rejected_after_normalization(world):
    before = Product.objects.count()
    with pytest.raises(IntegrityError):
        with transaction.atomic():
            Product.objects.create(org=world.org_a, sku=" aaa-1 ", name="대소문자와 공백만 다름")
    assert Product.objects.count() == before


def test_same_sku_is_allowed_in_another_organization(world):
    assert world.product_a1.sku == world.product_b1.sku


@pytest.mark.parametrize("sku", ["aaa-9", "AAA 9", "AAA-9 ", "\tAAA-9", "AAA\n9", ""])
def test_raw_insert_of_unnormalized_sku_is_rejected(world, sku):
    assert_rejected(
        "catalog_product", "product_sku_normalized", id=new_id(), org_id=world.org_a.id, sku=sku, name="x"
    )


def test_raw_duplicate_sku_is_rejected(world):
    assert_rejected("catalog_product", "product_org_sku_uniq", id=new_id(), org_id=world.org_a.id, sku="AAA-1", name="x")


def test_update_to_unnormalized_sku_is_rejected(world):
    with pytest.raises(IntegrityError) as raised:
        with transaction.atomic():
            Product.objects.filter(pk=world.product_a2.pk).update(sku="aaa-2")
    assert raised.value.__cause__.diag.constraint_name == "product_sku_normalized"
    world.product_a2.refresh_from_db()
    assert world.product_a2.sku == "AAA-2"


# ---------- StockBalance ----------


def test_balance_accepts_valid_rows_and_the_upper_limit(world):
    insert("inventory_stockbalance", **balance_columns(world.org_a, world.product_a1, INT_MAX, INT_MAX))
    insert("inventory_stockbalance", **balance_columns(world.org_a, world.product_a2, 5, 2))
    assert row_count("inventory_stockbalance") == 2


def test_balance_rejects_other_organization_product(world):
    assert_rejected(
        "inventory_stockbalance", "stock_balance_org_product_fk", **balance_columns(world.org_a, world.product_b1)
    )
    assert_rejected(
        "inventory_stockbalance", "stock_balance_org_product_fk", **balance_columns(world.org_b, world.product_a1)
    )


@pytest.mark.parametrize(
    ("on_hand", "reserved"),
    [(1, 2), (0, 1), (5, -1), (-1, -1), (-1, 0), (INT_MAX + 1, 0), (INT_MAX + 1, INT_MAX + 1)],
    ids=["reserved>on_hand", "reserved>0 on zero", "negative reserved", "negative both", "negative on_hand",
         "on_hand over limit", "both over limit"],
)
def test_balance_rejects_out_of_range_quantities(world, on_hand, reserved):
    assert_rejected(
        "inventory_stockbalance",
        "stock_balance_bounds",
        **balance_columns(world.org_a, world.product_a1, on_hand, reserved),
    )


def test_balance_update_cannot_break_bounds(world):
    StockBalance.objects.create(org=world.org_a, product=world.product_a1, on_hand=3, reserved=1)
    with pytest.raises(IntegrityError) as raised:
        with transaction.atomic():
            StockBalance.objects.filter(org=world.org_a, product=world.product_a1).update(reserved=4)
    assert raised.value.__cause__.diag.constraint_name == "stock_balance_bounds"
    balance = StockBalance.objects.get(org=world.org_a, product=world.product_a1)
    assert (balance.on_hand, balance.reserved) == (3, 1)


def test_balance_primary_key_allows_one_row_per_product(world):
    insert("inventory_stockbalance", **balance_columns(world.org_a, world.product_a1))
    assert_rejected(
        "inventory_stockbalance", "inventory_stockbalance_pkey", **balance_columns(world.org_a, world.product_a1)
    )


# ---------- Receipt ----------


@pytest.mark.parametrize("quantity", [0, -1])
def test_receipt_rejects_non_positive_quantity(world, quantity):
    assert_rejected(
        "inventory_receipt",
        "receipt_quantity_positive",
        **receipt_columns(world.org_a, world.product_a1, world.user_a, quantity),
    )


def test_receipt_rejects_other_organization_product(world):
    assert_rejected(
        "inventory_receipt",
        "receipt_org_product_fk",
        **receipt_columns(world.org_a, world.product_b1, world.user_a),
    )


def test_receipt_rejects_user_without_membership_in_the_organization(world):
    assert_rejected(
        "inventory_receipt",
        "receipt_org_received_by_membership_fk",
        **receipt_columns(world.org_a, world.product_a1, world.user_b),
    )


def test_receipt_keeps_working_after_membership_is_deactivated(world):
    Membership.objects.filter(org=world.org_a, user=world.user_a).update(is_active=False)
    insert("inventory_receipt", **receipt_columns(world.org_a, world.product_a1, world.user_a))


# ---------- StockMovement ----------


def test_movement_accepts_each_valid_ledger_row(world):
    line_a = make_order_line(world.org_a, world.product_a1, quantity=3).id
    line_b = make_order_line(world.org_a, world.product_a1, quantity=1).id
    rows = [
        movement_columns(world.org_a, world.product_a1, world.user_a, "RECEIPT", 5, 0, receipt_id=world.receipt_a1.id),
        movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 3, order_line_id=line_a),
        movement_columns(
            world.org_a, world.product_a1, world.user_a, "SHIP", -3, -3, order_line_id=line_a, shipment_id=make_shipment(world, line_a).id
        ),
        movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 1, order_line_id=line_b),
    ]
    for columns in rows:
        insert("inventory_stockmovement", **columns)
    assert row_count("inventory_stockmovement") == 4


def test_movement_rejects_other_organization_product(world):
    receipt_id = world.receipt_a1.id
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_org_product_fk",
        **movement_columns(world.org_a, world.product_b1, world.user_a, "RECEIPT", 5, 0, receipt_id=receipt_id),
    )


def test_movement_rejects_actor_without_membership_in_the_organization(world):
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_org_actor_membership_fk",
        **movement_columns(
            world.org_a, world.product_a1, world.user_b, "RECEIPT", 5, 0, receipt_id=world.receipt_a1.id
        ),
    )


def test_movement_rejects_receipt_of_a_different_sku_in_the_same_organization(world):
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_org_product_receipt_fk",
        **movement_columns(
            world.org_a, world.product_a2, world.user_a, "RECEIPT", 5, 0, receipt_id=world.receipt_a1.id
        ),
    )


def test_movement_rejects_receipt_of_another_organization(world):
    receipt_b = Receipt.objects.create(
        org=world.org_b, receipt_no="RC-2026-000001", product=world.product_b1, quantity=2, received_by_user=world.user_b
    )
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_org_product_receipt_fk",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RECEIPT", 2, 0, receipt_id=receipt_b.id),
    )


def test_movement_rejects_unknown_receipt(world):
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_org_product_receipt_fk",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RECEIPT", 5, 0, receipt_id=new_id()),
    )


INVALID_LEDGER_ROWS = {
    "unknown type": ("BOGUS", 5, 0, "receipt", None),
    "ADJUST with receipt": ("ADJUST", 5, 0, "receipt", None),
    "ADJUST with order line": ("ADJUST", 5, 0, None, "line"),
    "ADJUST with both sources": ("ADJUST", 5, 0, "receipt", "line"),
    "ADJUST zero": ("ADJUST", 0, 0, None, None),
    "ADJUST with reserved delta": ("ADJUST", 5, 5, None, None),
    "ADJUST negative with reserved delta": ("ADJUST", -5, -5, None, None),
    "ADJUST reserved only": ("ADJUST", 0, 5, None, None),
    "RECEIPT without source": ("RECEIPT", 5, 0, None, None),
    "RECEIPT with order line": ("RECEIPT", 5, 0, None, "line"),
    "RECEIPT with both sources": ("RECEIPT", 5, 0, "receipt", "line"),
    "RECEIPT zero": ("RECEIPT", 0, 0, "receipt", None),
    "RECEIPT negative": ("RECEIPT", -5, 0, "receipt", None),
    "RECEIPT with reserved delta": ("RECEIPT", 5, 5, "receipt", None),
    "RESERVE without source": ("RESERVE", 0, 3, None, None),
    "RESERVE with receipt": ("RESERVE", 0, 3, "receipt", None),
    "RESERVE with both sources": ("RESERVE", 0, 3, "receipt", "line"),
    "RESERVE zero": ("RESERVE", 0, 0, None, "line"),
    "RESERVE negative": ("RESERVE", 0, -3, None, "line"),
    "RESERVE with on_hand delta": ("RESERVE", 3, 3, None, "line"),
    "SHIP without source": ("SHIP", -3, -3, None, None),
    "SHIP with receipt": ("SHIP", -3, -3, "receipt", None),
    "RELEASE without source": ("RELEASE", 0, -3, None, None),
    "RELEASE with receipt": ("RELEASE", 0, -3, "receipt", None),
    "RELEASE with both sources": ("RELEASE", 0, -3, "receipt", "line"),
    "RELEASE zero": ("RELEASE", 0, 0, None, "line"),
    "RELEASE positive": ("RELEASE", 0, 3, None, "line"),
    "RELEASE with on_hand delta": ("RELEASE", -3, -3, None, "line"),
    "RELEASE with positive on_hand delta": ("RELEASE", 3, -3, None, "line"),
    "SHIP positive": ("SHIP", 3, 3, None, "line"),
    "SHIP zero": ("SHIP", 0, 0, None, "line"),
    "SHIP deltas differ": ("SHIP", -3, -2, None, "line"),
    "SHIP on_hand only": ("SHIP", -3, 0, None, "line"),
    "SHIP reserved only": ("SHIP", 0, -3, None, "line"),
}


@pytest.mark.parametrize("case", list(INVALID_LEDGER_ROWS), ids=list(INVALID_LEDGER_ROWS))
def test_movement_rejects_invalid_type_source_delta_combinations(world, case):
    type, on_hand_delta, reserved_delta, receipt, line = INVALID_LEDGER_ROWS[case]
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_type_source_deltas",
        **movement_columns(
            world.org_a,
            world.product_a1,
            world.user_a,
            type,
            on_hand_delta,
            reserved_delta,
            receipt_id=world.receipt_a1.id if receipt else None,
            order_line_id=new_id() if line else None,
            adjust_reason="COUNT_DIFF" if type == "ADJUST" else None,
            # SHIP은 출고 건이 꼭 있다(stock_movement_ship_has_shipment). 이 시험은 유형 조합 CHECK만 보므로 SHIP에는 아무 출고 건 id를 준다(CHECK가 FK보다 먼저다).
            shipment_id=new_id() if type == "SHIP" else None,
        ),
    )


ADJUST_DETAIL_REJECTED = {
    "ADJUST without reason": ("ADJUST", None, None),
    "ADJUST with unknown reason": ("ADJUST", "SOMETHING", None),
    "ADJUST OTHER without note": ("ADJUST", "OTHER", None),
    "RECEIPT with reason": ("RECEIPT", "COUNT_DIFF", None),
    "RECEIPT with note": ("RECEIPT", None, "메모"),
}


@pytest.mark.parametrize("case", list(ADJUST_DETAIL_REJECTED), ids=list(ADJUST_DETAIL_REJECTED))
def test_movement_rejects_invalid_adjust_reason_and_note(world, case):
    type, reason, note = ADJUST_DETAIL_REJECTED[case]
    receipt = type == "RECEIPT"
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_adjust_detail",
        **movement_columns(
            world.org_a,
            world.product_a1,
            world.user_a,
            type,
            5 if receipt else -5,
            0,
            receipt_id=world.receipt_a1.id if receipt else None,
            adjust_reason=reason,
            adjust_note=note,
        ),
    )


@pytest.mark.parametrize(
    "on_hand_delta, reason, note",
    [(-6, "COUNT_DIFF", None), (50, "OPENING_STOCK", "첫 실사"), (-1, "DAMAGE_LOSS", None), (3, "OTHER", "메모")],
)
def test_movement_accepts_valid_adjust_rows(world, on_hand_delta, reason, note):
    before = row_count("inventory_stockmovement")
    insert(
        "inventory_stockmovement",
        **movement_columns(
            world.org_a, world.product_a1, world.user_a, "ADJUST", on_hand_delta, 0, adjust_reason=reason, adjust_note=note
        ),
    )
    assert row_count("inventory_stockmovement") == before + 1


def test_adjust_movements_may_repeat_for_one_product(world):
    for _ in range(2):
        insert(
            "inventory_stockmovement",
            **movement_columns(world.org_a, world.product_a1, world.user_a, "ADJUST", -1, 0, adjust_reason="COUNT_DIFF"),
        )


def test_second_receipt_movement_for_the_same_receipt_is_rejected(world):
    insert(
        "inventory_stockmovement",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RECEIPT", 5, 0, receipt_id=world.receipt_a1.id),
    )
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_receipt_type_uniq",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RECEIPT", 5, 0, receipt_id=world.receipt_a1.id),
    )


def test_second_movement_of_the_same_type_for_one_order_line_is_rejected(world):
    # SHIP은 출고 건마다 하나라서 이 인덱스의 대상이 아니다(tests/test_shipment_model.py가 stock_movement_ship_uniq를 시험한다).
    line = make_order_line(world.org_a, world.product_a1, quantity=2).id
    for type, on_hand_delta, reserved_delta in [("RESERVE", 0, 2), ("RELEASE", 0, -2)]:
        insert(
            "inventory_stockmovement",
            **movement_columns(
                world.org_a, world.product_a1, world.user_a, type, on_hand_delta, reserved_delta, order_line_id=line
            ),
        )
        assert_rejected(
            "inventory_stockmovement",
            "stock_movement_order_line_type_uniq",
            **movement_columns(
                world.org_a, world.product_a1, world.user_a, type, on_hand_delta, reserved_delta, order_line_id=line
            ),
        )


# ---------- IdempotencyRecord ----------


def test_idempotency_accepts_claimed_and_completed_rows(world):
    insert("idempotency_idempotencyrecord", **idempotency_columns(world.org_a, world.user_a))
    for status in (200, 201, 409):
        insert(
            "idempotency_idempotencyrecord",
            **idempotency_columns(
                world.org_a, world.user_a, response_status=status, response_body='{"ok": true}'
            ),
        )
    assert row_count("idempotency_idempotencyrecord") == 4


@pytest.mark.parametrize(
    "overrides",
    [
        {"response_status": 201},
        {"response_body": '{"ok": true}'},
        {"response_status": 500, "response_body": '{"ok": true}'},
        {"response_status": 0, "response_body": '{"ok": true}'},
        {"response_status": 202, "response_body": '{"ok": true}'},
    ],
    ids=["status only", "body only", "status 500", "status 0", "status 202"],
)
def test_idempotency_rejects_half_filled_or_invalid_response(world, overrides):
    assert_rejected(
        "idempotency_idempotencyrecord",
        "idempotency_response_together",
        **idempotency_columns(world.org_a, world.user_a, **overrides),
    )


def test_idempotency_scope_is_unique_per_full_key(world):
    key = new_id()
    base = idempotency_columns(world.org_a, world.user_a, key=key)
    insert("idempotency_idempotencyrecord", **base)
    for change in ({}, {"request_hash": "f" * 64}):
        assert_rejected(
            "idempotency_idempotencyrecord",
            "idempotency_scope_uniq",
            **{**base, "id": new_id(), **change},
        )
    # 범위의 한 열이라도 다르면 다른 요청이다.
    Membership.objects.create(org=world.org_a, user=world.user_b, role=Role.SALES)
    for change in ({"operation": "order.create"}, {"target_key": str(new_id())}, {"user_id": world.user_b.id}):
        insert("idempotency_idempotencyrecord", **{**base, "id": new_id(), **change})
    assert row_count("idempotency_idempotencyrecord") == 4


def test_idempotency_rejects_user_without_membership_in_the_organization(world):
    assert_rejected(
        "idempotency_idempotencyrecord",
        "idempotency_org_user_membership_fk",
        **idempotency_columns(world.org_a, world.user_b),
    )


def test_idempotency_null_body_is_stored_as_sql_null(world):
    record = IdempotencyRecord.objects.create(
        org=world.org_a, user=world.user_a, operation="x", target_key="collection", key=new_id(), request_hash="0" * 64
    )
    record.refresh_from_db()
    assert record.response_status is None and record.response_body is None
    assert record.created_at is not None


# ---------- 삭제 거절과 스키마 ----------


@pytest.mark.parametrize(
    ("table", "column"),
    [
        ("catalog_product", "id"),
        ("inventory_receipt", "id"),
        ("organizations_membership", "user_id"),
    ],
)
def test_referenced_history_rows_cannot_be_deleted(world, table, column):
    world_row = {
        "catalog_product": world.product_a1.id,
        "inventory_receipt": world.receipt_a1.id,
        "organizations_membership": world.user_a.id,
    }[table]
    insert(
        "inventory_stockmovement",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RECEIPT", 5, 0, receipt_id=world.receipt_a1.id),
    )
    insert("inventory_stockbalance", **balance_columns(world.org_a, world.product_a1, 5, 0))
    before = row_count(table)
    with pytest.raises(IntegrityError):
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(f"DELETE FROM {table} WHERE {column} = %s", [world_row])
    assert row_count(table) == before


def test_orm_delete_is_protected(world):
    from django.db.models import ProtectedError

    StockMovement.objects.create(
        org=world.org_a,
        product=world.product_a1,
        type="RECEIPT",
        on_hand_delta=5,
        reserved_delta=0,
        actor_user=world.user_a,
        receipt=world.receipt_a1,
    )
    with pytest.raises(ProtectedError):
        world.receipt_a1.delete()
    with pytest.raises(ProtectedError):
        world.product_a1.delete()
    assert Receipt.objects.filter(pk=world.receipt_a1.pk).exists()
    assert Product.objects.filter(pk=world.product_a1.pk).exists()


EXPECTED_FOREIGN_KEYS = {
    "stock_balance_org_product_fk": ("inventory_stockbalance", "FOREIGN KEY (org_id, product_id) REFERENCES catalog_product(org_id, id)"),
    "receipt_org_product_fk": ("inventory_receipt", "FOREIGN KEY (org_id, product_id) REFERENCES catalog_product(org_id, id)"),
    "receipt_org_received_by_membership_fk": ("inventory_receipt", "FOREIGN KEY (org_id, received_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "stock_movement_org_product_fk": ("inventory_stockmovement", "FOREIGN KEY (org_id, product_id) REFERENCES catalog_product(org_id, id)"),
    "stock_movement_org_actor_membership_fk": ("inventory_stockmovement", "FOREIGN KEY (org_id, actor_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "stock_movement_org_product_receipt_fk": ("inventory_stockmovement", "FOREIGN KEY (org_id, product_id, receipt_id) REFERENCES inventory_receipt(org_id, product_id, id)"),
    "stock_movement_org_product_order_line_fk": ("inventory_stockmovement", "FOREIGN KEY (org_id, product_id, order_line_id) REFERENCES sales_orderline(org_id, product_id, id)"),
    "sales_order_org_shipped_by_membership_fk": ("sales_salesorder", "FOREIGN KEY (org_id, shipped_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "sales_order_org_cancelled_by_membership_fk": ("sales_salesorder", "FOREIGN KEY (org_id, cancelled_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "sales_order_org_closed_by_membership_fk": ("sales_salesorder", "FOREIGN KEY (org_id, closed_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "sales_order_org_customer_fk": ("sales_salesorder", "FOREIGN KEY (org_id, customer_id) REFERENCES customers_customer(org_id, id)"),
    "order_line_org_order_fk": ("sales_orderline", "FOREIGN KEY (org_id, order_id) REFERENCES sales_salesorder(org_id, id)"),
    "order_line_org_product_fk": ("sales_orderline", "FOREIGN KEY (org_id, product_id) REFERENCES catalog_product(org_id, id)"),
    "stock_movement_org_shipment_fk": ("inventory_stockmovement", "FOREIGN KEY (org_id, shipment_id) REFERENCES sales_shipment(org_id, id)"),
    "stock_movement_org_return_record_fk": ("inventory_stockmovement", "FOREIGN KEY (org_id, return_record_id) REFERENCES sales_orderreturn(org_id, id)"),
    "receipt_org_product_po_line_fk": ("inventory_receipt", "FOREIGN KEY (org_id, product_id, purchase_order_line_id) REFERENCES purchasing_purchaseorderline(org_id, product_id, id)"),
    "order_return_org_order_fk": ("sales_orderreturn", "FOREIGN KEY (org_id, order_id) REFERENCES sales_salesorder(org_id, id)"),
    "order_return_org_created_by_membership_fk": ("sales_orderreturn", "FOREIGN KEY (org_id, created_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "order_return_line_org_return_fk": ("sales_orderreturnline", "FOREIGN KEY (org_id, order_return_id) REFERENCES sales_orderreturn(org_id, id)"),
    "order_return_line_org_order_line_fk": ("sales_orderreturnline", "FOREIGN KEY (org_id, order_line_id) REFERENCES sales_orderline(org_id, id)"),
    "shipment_org_order_fk": ("sales_shipment", "FOREIGN KEY (org_id, order_id) REFERENCES sales_salesorder(org_id, id)"),
    "shipment_org_shipped_by_membership_fk": ("sales_shipment", "FOREIGN KEY (org_id, shipped_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "shipment_line_org_shipment_fk": ("sales_shipmentline", "FOREIGN KEY (org_id, shipment_id) REFERENCES sales_shipment(org_id, id)"),
    "shipment_line_org_order_line_fk": ("sales_shipmentline", "FOREIGN KEY (org_id, order_line_id) REFERENCES sales_orderline(org_id, id)"),
    "idempotency_org_user_membership_fk": ("idempotency_idempotencyrecord", "FOREIGN KEY (org_id, user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_org_supplier_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, supplier_id) REFERENCES purchasing_supplier(org_id, id)"),
    "po_org_created_by_membership_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, created_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_org_ordered_by_membership_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, ordered_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_org_cancelled_by_membership_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, cancelled_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_org_closed_by_membership_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, closed_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_org_submitted_by_membership_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, submitted_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_org_approved_by_membership_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, approved_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_org_rejected_by_membership_fk": ("purchasing_purchaseorder", "FOREIGN KEY (org_id, rejected_by_user_id) REFERENCES organizations_membership(org_id, user_id)"),
    "po_line_org_po_fk": ("purchasing_purchaseorderline", "FOREIGN KEY (org_id, purchase_order_id) REFERENCES purchasing_purchaseorder(org_id, id)"),
    "po_line_org_product_fk": ("purchasing_purchaseorderline", "FOREIGN KEY (org_id, product_id) REFERENCES catalog_product(org_id, id)"),
}


def composite_foreign_keys():
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT conname, conrelid::regclass::text, pg_get_constraintdef(oid), confdeltype
            FROM pg_constraint
            WHERE contype = 'f' AND array_length(conkey, 1) > 1
            """
        )
        return {name: (table, definition, deltype) for name, table, definition, deltype in cursor.fetchall()}


def test_composite_foreign_keys_exist_without_cascading_delete():
    found = composite_foreign_keys()
    assert {name: (table, definition) for name, (table, definition, _) in found.items()} == EXPECTED_FOREIGN_KEYS
    assert {deltype for _, _, deltype in found.values()} == {"a"}  # NO ACTION


def test_indexes_match_erd_section_five():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN "
            "('inventory_stockmovement', 'catalog_product', 'idempotency_idempotencyrecord')"
        )
        indexes = dict(cursor.fetchall())
    assert "(org_id, occurred_at DESC, id DESC)" in indexes["stock_mv_org_time_idx"]
    assert "(org_id, product_id, occurred_at DESC, id DESC)" in indexes["stock_mv_org_product_time_idx"]
    receipt_index = indexes["stock_movement_receipt_type_uniq"]
    assert "UNIQUE" in receipt_index and "(org_id, receipt_id, type)" in receipt_index
    assert "WHERE (receipt_id IS NOT NULL)" in receipt_index
    line_index = indexes["stock_movement_order_line_type_uniq"]
    assert "UNIQUE" in line_index and "(org_id, order_line_id, type)" in line_index
    assert "RESERVE" in line_index and "RELEASE" in line_index and "SHIP" not in line_index and "RETURN" not in line_index
    return_index = indexes["stock_movement_return_uniq"]
    assert "UNIQUE" in return_index and "(org_id, order_line_id, return_record_id)" in return_index and "type)::text = 'RETURN'" in return_index
    assert "(org_id, sku)" in indexes["product_org_sku_uniq"]
    assert "(org_id, id)" in indexes["product_org_id_uniq"]
    assert "(org_id, user_id, operation, target_key, key)" in indexes["idempotency_scope_uniq"]


# ---------- 마이그레이션 되돌리기와 재적용 ----------


@pytest.mark.django_db(transaction=True)
def test_new_app_migrations_reverse_and_reapply():
    def tables():
        with connection.cursor() as cursor:
            return {
                name
                for name in connection.introspection.table_names(cursor)
                if name.startswith(("catalog_", "inventory_", "idempotency_", "sales_", "purchasing_"))
            }

    all_tables = {
        "catalog_product",
        "inventory_stockbalance",
        "inventory_receipt",
        "inventory_stockmovement",
        "idempotency_idempotencyrecord",
        "sales_salesorder",
        "sales_orderline",
        "sales_shipment",
        "sales_shipmentline",
        "sales_orderreturn",
        "sales_orderreturnline",
        "purchasing_supplier",
        "purchasing_purchaseorder",
        "purchasing_purchaseorderline",
    }
    assert tables() == all_tables
    try:
        call_command("migrate", "idempotency", "zero", verbosity=0)
        assert "idempotency_idempotencyrecord" not in tables()
        # catalog를 되돌리면 이를 참조하는 sales와 inventory도 함께 되돌려진다.
        call_command("migrate", "catalog", "zero", verbosity=0)
        assert tables() == set()
    finally:
        call_command("migrate", verbosity=0)
    assert tables() == all_tables
    assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS)


# ---------- 2.0 I-5 반품 원장 ----------


def make_return_record(world, line_id, number="RT-TEST-000001"):
    order = OrderLine.objects.get(id=line_id).order
    return OrderReturn.objects.create(
        org=order.org, return_no=number, order=order, reason="CHANGE_OF_MIND", created_by_user=world.user_a, created_at=order.created_at
    )


def test_movement_accepts_a_return_row_and_the_ship_row_it_returns(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=3).id
    record = make_return_record(world, line)
    insert("inventory_stockmovement", **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 3, order_line_id=line))
    shipment = make_shipment(world, line)
    insert(
        "inventory_stockmovement",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "SHIP", -3, -3, order_line_id=line, shipment_id=shipment.id),
    )
    insert(
        "inventory_stockmovement",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RETURN", 2, 0, order_line_id=line, return_record_id=record.id),
    )
    assert StockMovement.objects.filter(type="RETURN").count() == 1


INVALID_RETURN_ROWS = {
    "RETURN with reserved delta": ("RETURN", 2, 1, "line"),
    "RETURN with negative reserved delta": ("RETURN", 2, -2, "line"),
    "RETURN zero": ("RETURN", 0, 0, "line"),
    "RETURN negative": ("RETURN", -2, 0, "line"),
    "RETURN reserved only": ("RETURN", 0, 2, "line"),
    "RETURN without source": ("RETURN", 2, 0, None),
    "RETURN with receipt": ("RETURN", 2, 0, "receipt"),
}


@pytest.mark.parametrize("case", list(INVALID_RETURN_ROWS), ids=list(INVALID_RETURN_ROWS))
def test_movement_rejects_invalid_return_rows(world, case):
    type, on_hand_delta, reserved_delta, source = INVALID_RETURN_ROWS[case]
    line = make_order_line(world.org_a, world.product_a1, quantity=3).id
    record = make_return_record(world, line)
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_type_source_deltas",
        **movement_columns(
            world.org_a,
            world.product_a1,
            world.user_a,
            type,
            on_hand_delta,
            reserved_delta,
            receipt_id=world.receipt_a1.id if source == "receipt" else None,
            order_line_id=line if source == "line" else None,
            return_record_id=record.id,
        ),
    )


def test_a_ship_row_needs_a_shipment_and_only_return_rows_have_a_return_record(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=3).id
    record = make_return_record(world, line)
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_ship_has_shipment",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "SHIP", -3, -3, order_line_id=line),
    )
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_return_record_matches_type",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RESERVE", 0, 3, order_line_id=line, return_record_id=record.id),
    )
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_return_record_matches_type",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RETURN", 2, 0, order_line_id=line),
    )


def test_the_return_unique_index_allows_several_returns_of_one_line_but_not_one_return_twice(world):
    line = make_order_line(world.org_a, world.product_a1, quantity=3).id
    first = make_return_record(world, line, "RT-TEST-000001")
    second = make_return_record(world, line, "RT-TEST-000002")
    insert("inventory_stockmovement", **movement_columns(world.org_a, world.product_a1, world.user_a, "RETURN", 1, 0, order_line_id=line, return_record_id=first.id))
    insert("inventory_stockmovement", **movement_columns(world.org_a, world.product_a1, world.user_a, "RETURN", 1, 0, order_line_id=line, return_record_id=second.id))
    assert_rejected(
        "inventory_stockmovement",
        "stock_movement_return_uniq",
        **movement_columns(world.org_a, world.product_a1, world.user_a, "RETURN", 1, 0, order_line_id=line, return_record_id=first.id),
    )
