"""2.0 I-6, I-8 데이터 모델 검증: purchasing 앱의 공급처, 발주, 발주 품목 DB 제약과 조직 복합 FK.

거절 테스트는 모델 검증을 거치지 않는 raw SQL로 PostgreSQL에 직접 쓴다(test_order_model과 같은 방식).
각 실패 문장은 transaction.atomic 안에서 실행하고, 위반한 제약 이름과 행 수가 그대로인지를 함께 확인한다.
"""

from datetime import datetime, timezone

import pytest
from django.core.management import call_command
from django.db import connection

from purchasing.models import PurchaseOrder, PurchaseOrderLine, Supplier

from test_order_model import assert_rejected_by_any  # noqa: E402
from test_data_model import (  # noqa: F401
    EXPECTED_FOREIGN_KEYS,
    assert_rejected,
    composite_foreign_keys,
    insert,
    new_id,
    world,
)

pytestmark = pytest.mark.django_db

AT = datetime(2026, 12, 12, 9, 0, tzinfo=timezone.utc)
SUPPLIER_TABLE = "purchasing_supplier"
PO_TABLE = "purchasing_purchaseorder"
LINE_TABLE = "purchasing_purchaseorderline"
PURCHASING_FOREIGN_KEYS = {name for name, (table, _) in EXPECTED_FOREIGN_KEYS.items() if table.startswith("purchasing_")}


def supplier_columns(org, **overrides):
    columns = dict(id=new_id(), org_id=org.id, name=f"공급처 {new_id().hex[:8]}")
    columns.update(overrides)
    return columns


def po_columns(org, supplier_id, user, status="DRAFT", **overrides):
    columns = dict(
        id=new_id(),
        org_id=org.id,
        po_no=f"PO-RAW-{new_id().hex[:12]}",
        supplier_id=supplier_id,
        status=status,
        version=1,
        created_by_user_id=user.id,
        ordered_at=None,
        ordered_by_user_id=None,
        cancelled_at=None,
        cancelled_by_user_id=None,
        cancel_note=None,
        closed_at=None,
        closed_by_user_id=None,
        close_note=None,
        requires_approval=None,
        approval_threshold=None,
        submitted_at=None,
        submitted_by_user_id=None,
        approved_at=None,
        approved_by_user_id=None,
        rejected_at=None,
        rejected_by_user_id=None,
        reject_note=None,
    )
    columns.update(overrides)
    return columns


def submitted(user, requires_approval=False, **overrides):
    """승인 요청 열(I-8): 요청 시각과 사람, 승인 필요 여부."""
    return dict(requires_approval=requires_approval, submitted_at=AT, submitted_by_user_id=user.id, **overrides)


def ordered(user, **overrides):
    """승인 없이 바로 확정된 발주의 열(요청 열 + 확정 열)."""
    return dict(ordered_at=AT, ordered_by_user_id=user.id, **submitted(user), **overrides)


def approved(user, **overrides):
    """승인으로 확정된 발주의 열(승인 = 확정이라 확정 시각과 사람이 승인 시각과 사람이다)."""
    return dict(
        ordered_at=AT, ordered_by_user_id=user.id, approved_at=AT, approved_by_user_id=user.id, **submitted(user, True), **overrides
    )


def rejected(user, **overrides):
    return dict(rejected_at=AT, rejected_by_user_id=user.id, reject_note="단가 확인", **submitted(user, True), **overrides)


def line_columns(org, po_id, product, **overrides):
    columns = dict(id=new_id(), org_id=org.id, purchase_order_id=po_id, product_id=product.id, quantity=5, unit_cost=100, position=1)
    columns.update(overrides)
    return columns


def make_supplier(org, **overrides):
    return Supplier.objects.create(org=org, name=f"공급처 {new_id().hex[:8]}", **overrides)


def make_po(world, org=None, status="DRAFT", **fields):
    org = org or world.org_a
    supplier = make_supplier(org)
    user = world.user_a if org == world.org_a else world.user_b
    return PurchaseOrder.objects.create(org=org, po_no=f"PO-T-{new_id().hex[:10]}", supplier=supplier, status=status, created_by_user=user, **fields)


# ---------- 조직 복합 FK ----------


def test_the_purchasing_composite_foreign_keys_exist_and_none_cascades(world):
    found = {name: values for name, values in composite_foreign_keys().items() if name in PURCHASING_FOREIGN_KEYS}
    assert set(found) == PURCHASING_FOREIGN_KEYS
    assert {deltype for _, _, deltype in found.values()} == {"a"}


def test_po_accepts_a_supplier_and_actors_of_its_own_organization(world):
    supplier = make_supplier(world.org_a)
    insert(PO_TABLE, **po_columns(world.org_a, supplier.id, world.user_a, "ORDERED", **ordered(world.user_a)))
    assert PurchaseOrder.objects.count() == 1


def test_po_rejects_a_supplier_of_another_organization(world):
    foreign = make_supplier(world.org_b)
    assert_rejected(PO_TABLE, "po_org_supplier_fk", **po_columns(world.org_a, foreign.id, world.user_a))


@pytest.mark.parametrize(
    "constraint, status, build",
    [
        ("po_org_created_by_membership_fk", "DRAFT", lambda user: {"created_by_user_id": user.id}),
        ("po_org_ordered_by_membership_fk", "ORDERED", lambda user: {"ordered_by_user_id": user.id}),
        ("po_org_cancelled_by_membership_fk", "CANCELLED", lambda user: {"cancelled_by_user_id": user.id}),
        ("po_org_closed_by_membership_fk", "CLOSED", lambda user: {"closed_by_user_id": user.id}),
        ("po_org_submitted_by_membership_fk", "ORDERED", lambda user: {"submitted_by_user_id": user.id}),
        ("po_org_approved_by_membership_fk", "APPROVED", lambda user: {"approved_by_user_id": user.id}),
        ("po_org_rejected_by_membership_fk", "REJECTED", lambda user: {"rejected_by_user_id": user.id}),
    ],
)
def test_po_rejects_actors_who_are_not_members_of_its_organization(world, constraint, status, build):
    supplier = make_supplier(world.org_a)
    # 승인으로 확정된 발주는 상태가 ORDERED이고 승인 열이 있다("APPROVED"는 이 시험 안의 이름이다).
    columns = po_columns(world.org_a, supplier.id, world.user_a, "ORDERED" if status == "APPROVED" else status)
    # 나머지 행위자 열은 같은 조직의 구성원으로 두고, 시험하는 열만 다른 조직의 사용자(user_b)로 바꾼다.
    if status == "REJECTED":
        columns.update(rejected(world.user_a))
    elif status == "APPROVED":
        columns.update(approved(world.user_a))
    elif status != "DRAFT":
        columns.update(ordered(world.user_a))
    if status == "CANCELLED":
        columns.update(cancelled_at=AT, cancelled_by_user_id=world.user_a.id)
    if status == "CLOSED":
        columns.update(closed_at=AT, closed_by_user_id=world.user_a.id)
    columns.update(build(world.user_b))
    assert_rejected(PO_TABLE, constraint, **columns)


def test_line_rejects_a_po_or_product_of_another_organization(world):
    po = make_po(world)
    foreign_po = make_po(world, org=world.org_b)
    assert_rejected(LINE_TABLE, "po_line_org_po_fk", **line_columns(world.org_a, foreign_po.id, world.product_a1))
    assert_rejected(LINE_TABLE, "po_line_org_product_fk", **line_columns(world.org_a, po.id, world.product_b1))
    insert(LINE_TABLE, **line_columns(world.org_a, po.id, world.product_a1))
    assert PurchaseOrderLine.objects.count() == 1


# ---------- 상태 CHECK ----------


def test_status_must_be_one_of_the_known_values(world):
    supplier = make_supplier(world.org_a)
    # 모르는 값은 값 목록 CHECK와 상태 열 조합 CHECK가 함께 거절한다(PostgreSQL이 먼저 평가하는 쪽은 정해져 있지 않다).
    both = {"purchase_order_status_valid", "purchase_order_state_columns"}
    assert_rejected_by_any(PO_TABLE, both, **po_columns(world.org_a, supplier.id, world.user_a, "SHIPPED"))
    assert_rejected_by_any(PO_TABLE, both, **po_columns(world.org_a, supplier.id, world.user_a, "pending_approval"))


@pytest.mark.parametrize(
    "status, overrides",
    [
        # DRAFT는 확정된 적이 없다.
        ("DRAFT", lambda user: ordered(user)),
        ("DRAFT", lambda user: {"cancelled_at": AT, "cancelled_by_user_id": user.id}),
        ("DRAFT", lambda user: {"cancel_note": "x"}),
        # 확정 이후 상태는 확정 시각과 사람이 둘 다 있다.
        ("ORDERED", lambda user: {}),
        ("ORDERED", lambda user: {"ordered_at": AT}),
        ("ORDERED", lambda user: {"ordered_by_user_id": user.id}),
        # ORDERED, PARTIALLY_RECEIVED, RECEIVED에는 취소·종결 열이 없다.
        ("ORDERED", lambda user: {**ordered(user), "cancelled_at": AT, "cancelled_by_user_id": user.id}),
        ("PARTIALLY_RECEIVED", lambda user: {**ordered(user), "closed_at": AT, "closed_by_user_id": user.id}),
        ("RECEIVED", lambda user: {**ordered(user), "cancel_note": "x"}),
        # CLOSED는 종결 시각과 사람이 있고 취소 열이 비어 있다.
        ("CLOSED", lambda user: ordered(user)),
        ("CLOSED", lambda user: {**ordered(user), "closed_at": AT}),
        ("CLOSED", lambda user: {**ordered(user), "closed_at": AT, "closed_by_user_id": user.id, "cancelled_at": AT, "cancelled_by_user_id": user.id}),
        # CANCELLED는 취소 시각과 사람이 있고 종결 열이 비어 있다.
        ("CANCELLED", lambda user: ordered(user)),
        ("CANCELLED", lambda user: {**ordered(user), "cancelled_at": AT}),
        ("CANCELLED", lambda user: {**ordered(user), "cancelled_at": AT, "cancelled_by_user_id": user.id, "close_note": "x"}),
        # 취소는 확정된 발주에서만 한다(초안 삭제는 행을 지운다).
        ("CANCELLED", lambda user: {"cancelled_at": AT, "cancelled_by_user_id": user.id}),
        # I-8: 초안은 요청한 적이 없다(철회하면 요청 열을 비운다).
        ("DRAFT", lambda user: submitted(user)),
        ("DRAFT", lambda user: {"approval_threshold": 100}),
        ("DRAFT", lambda user: {"approved_at": AT, "approved_by_user_id": user.id}),
        ("DRAFT", lambda user: rejected(user)),
        # 승인 대기는 요청했고 승인이 필요했다. 확정, 승인, 반려 열이 없다.
        ("PENDING_APPROVAL", lambda user: {}),
        ("PENDING_APPROVAL", lambda user: submitted(user, False)),
        ("PENDING_APPROVAL", lambda user: {"requires_approval": True, "submitted_at": AT}),
        ("PENDING_APPROVAL", lambda user: {"requires_approval": True, "submitted_by_user_id": user.id}),
        ("PENDING_APPROVAL", lambda user: submitted(user, True, ordered_at=AT, ordered_by_user_id=user.id)),
        ("PENDING_APPROVAL", lambda user: submitted(user, True, approved_at=AT, approved_by_user_id=user.id)),
        ("PENDING_APPROVAL", lambda user: rejected(user)),
        # 반려는 사유까지 있고 확정과 승인 열이 없다. 승인이 필요했던 발주만 반려된다.
        ("REJECTED", lambda user: submitted(user, True)),
        ("REJECTED", lambda user: {**rejected(user), "reject_note": None}),
        ("REJECTED", lambda user: {**rejected(user), "rejected_at": None}),
        ("REJECTED", lambda user: {**rejected(user), "rejected_by_user_id": None}),
        ("REJECTED", lambda user: {**rejected(user), "requires_approval": False}),
        ("REJECTED", lambda user: {**rejected(user), **ordered(user)}),
        ("REJECTED", lambda user: {**rejected(user), "approved_at": AT, "approved_by_user_id": user.id}),
        # 확정된 발주: 요청 열이 있고 requires_approval이 NULL이 아니다. 승인이 필요했으면 승인 열이 있고 필요 없었으면 없다. 반려 열은 없다.
        ("ORDERED", lambda user: {"ordered_at": AT, "ordered_by_user_id": user.id}),
        ("ORDERED", lambda user: {**ordered(user), "requires_approval": None}),
        ("ORDERED", lambda user: {**ordered(user), "submitted_at": None}),
        ("ORDERED", lambda user: {**ordered(user), "submitted_by_user_id": None}),
        ("ORDERED", lambda user: {**ordered(user), "requires_approval": True}),
        ("ORDERED", lambda user: {**approved(user), "requires_approval": False}),
        ("ORDERED", lambda user: {**approved(user), "approved_at": None}),
        ("ORDERED", lambda user: {**approved(user), "approved_by_user_id": None}),
        ("ORDERED", lambda user: {**ordered(user), **rejected(user)}),
        ("CLOSED", lambda user: {**approved(user), "closed_at": AT, "closed_by_user_id": user.id, "requires_approval": False}),
    ],
)
def test_state_columns_check_rejects_impossible_combinations(world, status, overrides):
    supplier = make_supplier(world.org_a)
    columns = po_columns(world.org_a, supplier.id, world.user_a, status, **overrides(world.user_a))
    assert_rejected(PO_TABLE, "purchase_order_state_columns", **columns)


def test_state_columns_check_accepts_every_valid_shape(world):
    supplier = make_supplier(world.org_a)
    user = world.user_a
    shapes = {
        "DRAFT": {},
        "ORDERED": ordered(user),
        "PARTIALLY_RECEIVED": ordered(user),
        "RECEIVED": ordered(user),
        "CLOSED": {**ordered(user), "closed_at": AT, "closed_by_user_id": user.id, "close_note": "남은 수량 종료"},
        "CANCELLED": {**ordered(user), "cancelled_at": AT, "cancelled_by_user_id": user.id, "cancel_note": "취소"},
        # I-8: 승인 대기, 반려, 승인으로 확정된 뒤의 각 상태.
        "PENDING_APPROVAL": submitted(user, True, approval_threshold=5000000),
        "REJECTED": rejected(user, approval_threshold=5000000),
    }
    for status, overrides in shapes.items():
        insert(PO_TABLE, **po_columns(world.org_a, supplier.id, user, status, **overrides))
    # 승인으로 확정된 발주는 확정 이후 상태 어디에서나 승인 열이 남아 있다. 승인 없이 확정된 발주는 기준 금액만 남을 수 있다.
    for status in ("ORDERED", "PARTIALLY_RECEIVED", "RECEIVED"):
        insert(PO_TABLE, **po_columns(world.org_a, supplier.id, user, status, **approved(user, approval_threshold=100)))
    insert(PO_TABLE, **po_columns(world.org_a, supplier.id, user, "ORDERED", **ordered(user, approval_threshold=100)))
    insert(
        PO_TABLE,
        **po_columns(world.org_a, supplier.id, user, "CLOSED", **approved(user), closed_at=AT, closed_by_user_id=user.id),
    )
    insert(
        PO_TABLE,
        **po_columns(world.org_a, supplier.id, user, "CANCELLED", **approved(user), cancelled_at=AT, cancelled_by_user_id=user.id),
    )
    assert PurchaseOrder.objects.count() == len(shapes) + 6


def test_version_po_number_and_note_rules(world):
    supplier = make_supplier(world.org_a)
    assert_rejected(PO_TABLE, "purchase_order_version_positive", **po_columns(world.org_a, supplier.id, world.user_a, version=0))
    first = po_columns(world.org_a, supplier.id, world.user_a, po_no="PO-2026-000001")
    insert(PO_TABLE, **first)
    assert_rejected(PO_TABLE, "purchase_order_org_po_no_uniq", **po_columns(world.org_a, supplier.id, world.user_a, po_no="PO-2026-000001"))
    # 같은 번호도 다른 조직에서는 쓸 수 있다.
    other_supplier = make_supplier(world.org_b)
    insert(PO_TABLE, **po_columns(world.org_b, other_supplier.id, world.user_b, po_no="PO-2026-000001"))
    assert_rejected(PO_TABLE, "purchase_order_note_not_blank", **po_columns(world.org_a, supplier.id, world.user_a, note=""))


# ---------- 품목 CHECK ----------


@pytest.mark.parametrize(
    "constraint, overrides",
    [
        ("po_line_quantity_range", {"quantity": 0}),
        ("po_line_quantity_range", {"quantity": 1000001}),
        ("po_line_unit_cost_range", {"unit_cost": -1}),
        ("po_line_unit_cost_range", {"unit_cost": 100000001}),
        ("po_line_position_range", {"position": 0}),
        ("po_line_position_range", {"position": 21}),
        ("po_line_received_quantity_range", {"received_quantity": -1}),
        ("po_line_received_quantity_range", {"received_quantity": 6}),
    ],
)
def test_line_check_constraints_reject_out_of_range_values(world, constraint, overrides):
    po = make_po(world)
    assert_rejected(LINE_TABLE, constraint, **line_columns(world.org_a, po.id, world.product_a1, **overrides))


def test_line_accepts_the_range_edges_and_defaults_received_to_zero(world):
    po = make_po(world)
    insert(LINE_TABLE, **line_columns(world.org_a, po.id, world.product_a1, quantity=1000000, unit_cost=0, position=1, received_quantity=1000000))
    insert(LINE_TABLE, **line_columns(world.org_a, po.id, world.product_a2, quantity=1, unit_cost=100000000, position=20))
    assert sorted(PurchaseOrderLine.objects.values_list("received_quantity", flat=True)) == [0, 1000000]


def test_a_product_appears_once_per_po_and_the_product_id_key_exists_for_receipts(world):
    po = make_po(world)
    insert(LINE_TABLE, **line_columns(world.org_a, po.id, world.product_a1))
    assert_rejected(LINE_TABLE, "po_line_order_product_uniq", **line_columns(world.org_a, po.id, world.product_a1, position=2))
    other = make_po(world)
    insert(LINE_TABLE, **line_columns(world.org_a, other.id, world.product_a1))
    with connection.cursor() as cursor:
        cursor.execute("SELECT indexdef FROM pg_indexes WHERE indexname = 'po_line_org_product_id_uniq'")
        assert "(org_id, product_id, id)" in cursor.fetchone()[0]


def test_supplier_name_rules_are_enforced_by_the_database(world):
    first = supplier_columns(world.org_a, name="같은 이름")
    insert(SUPPLIER_TABLE, **first)
    assert_rejected(SUPPLIER_TABLE, "supplier_org_name_uniq", **supplier_columns(world.org_a, name="같은 이름"))
    insert(SUPPLIER_TABLE, **supplier_columns(world.org_a, name="같은 이름 ".strip() + "2"))
    insert(SUPPLIER_TABLE, **supplier_columns(world.org_b, name="같은 이름"))
    assert_rejected(SUPPLIER_TABLE, "supplier_name_not_blank", **supplier_columns(world.org_a, name=""))
    assert Supplier.objects.filter(name="같은 이름").count() == 2


# ---------- 삭제는 막힌다 ----------


def test_referenced_rows_cannot_be_deleted(world):
    from django.db.models import ProtectedError

    po = make_po(world)
    line = PurchaseOrderLine.objects.create(org=world.org_a, purchase_order=po, product=world.product_a1, quantity=2, unit_cost=100, position=1)
    with pytest.raises(ProtectedError):
        po.delete()
    with pytest.raises(ProtectedError):
        po.supplier.delete()
    with pytest.raises(ProtectedError):
        world.product_a1.delete()
    assert PurchaseOrderLine.objects.filter(id=line.id).exists()


# ---------- 마이그레이션 ----------


@pytest.mark.django_db(transaction=True)
def test_purchasing_migration_reverses_and_reapplies(world):
    try:
        call_command("migrate", "purchasing", "zero", verbosity=0)
        assert PURCHASING_FOREIGN_KEYS.isdisjoint(composite_foreign_keys())
        with connection.cursor() as cursor:
            assert not {name for name in connection.introspection.table_names(cursor) if name.startswith("purchasing_")}
    finally:
        call_command("migrate", verbosity=0)
    assert set(composite_foreign_keys()) == set(EXPECTED_FOREIGN_KEYS)
