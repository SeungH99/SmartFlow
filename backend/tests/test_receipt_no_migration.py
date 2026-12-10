"""inventory 0003(Receipt.receipt_no)의 데이터 마이그레이션 검증: 기존 행 채우기, 되돌리기, 다시 적용."""

import datetime

import pytest
from django.core.management import call_command
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from catalog.models import Product
from inventory.models import MovementType, Receipt
from organizations.models import Membership, Organization, Role, User

BEFORE = "0002_stockmovement_order_line_fk"


def utc(*args):
    return datetime.datetime(*args, tzinfo=datetime.timezone.utc)


def receipt_columns():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT column_name, data_type, character_maximum_length, is_nullable FROM information_schema.columns "
            "WHERE table_name = 'inventory_receipt' ORDER BY column_name"
        )
        return cursor.fetchall()


def receipt_constraints():
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid = 'inventory_receipt'::regclass ORDER BY conname"
        )
        return cursor.fetchall()


@pytest.mark.django_db(transaction=True)
def test_receipt_no_migration_fills_existing_rows_in_creation_order_per_org_and_year_and_reverses():
    final_columns = receipt_columns()
    final_constraints = receipt_constraints()
    assert ("receipt_no", "character varying", 32, "NO") in final_columns
    assert any(name == "receipt_org_receipt_no_uniq" for name, _ in final_constraints)

    try:
        call_command("migrate", "inventory", BEFORE, verbosity=0)
        assert "receipt_no" not in {column[0] for column in receipt_columns()}
        assert not any(name == "receipt_org_receipt_no_uniq" for name, _ in receipt_constraints())

        org_a = Organization.objects.create(name="가상 A")
        org_b = Organization.objects.create(name="가상 B")
        user = User.objects.create(username="migration-user")
        for org in (org_a, org_b):
            Membership.objects.create(org=org, user=user, role=Role.WAREHOUSE)
        product_a = Product.objects.create(org=org_a, sku="MIG-1", name="가상 상품 A")
        product_b = Product.objects.create(org=org_b, sku="MIG-1", name="가상 상품 B")

        old_apps = MigrationExecutor(connection).loader.project_state([("inventory", BEFORE)]).apps
        old_receipt = old_apps.get_model("inventory", "Receipt")
        # 지금 모델에는 이 시점의 DB에 없는 열(inventory 0005의 사유와 메모)이 있으므로 이 시점의 모델로 원장 행을 만든다.
        old_movement = old_apps.get_model("inventory", "StockMovement")
        # 생성 순서가 아니라 received_at 순서로 번호가 붙는지 보려고 일부러 섞어서 넣는다.
        plan = [
            ("a-2027", org_a, product_a, utc(2027, 1, 1, 0, 30)),
            ("a-2026-late", org_a, product_a, utc(2026, 12, 31, 23, 0)),
            ("a-2026-early", org_a, product_a, utc(2026, 1, 5, 9, 0)),
            ("b-2026", org_b, product_b, utc(2026, 6, 1, 9, 0)),
        ]
        rows = {}
        for label, org, product, at in plan:
            rows[label] = old_receipt.objects.create(
                org_id=org.id, product_id=product.id, quantity=1, received_by_user_id=user.id, received_at=at
            )
        # 원장이 입고를 참조하는 상태에서도 열 추가와 유일 제약 추가가 한 번에 되는지 본다.
        old_movement.objects.create(
            org_id=org_a.id,
            product_id=product_a.id,
            type=MovementType.RECEIPT,
            on_hand_delta=1,
            reserved_delta=0,
            actor_user_id=user.id,
            receipt_id=rows["a-2026-early"].id,
        )

        call_command("migrate", "inventory", verbosity=0)
        assert receipt_columns() == final_columns
        assert receipt_constraints() == final_constraints
        numbers = {receipt.id: receipt.receipt_no for receipt in Receipt.objects.all()}
        assert {label: numbers[row.id] for label, row in rows.items()} == {
            "a-2026-early": "RC-2026-000001",
            "a-2026-late": "RC-2026-000002",
            "a-2027": "RC-2027-000001",
            "b-2026": "RC-2026-000001",
        }

        # 되돌리면 열과 제약만 사라지고 입고와 원장 행은 그대로다.
        call_command("migrate", "inventory", BEFORE, verbosity=0)
        assert "receipt_no" not in {column[0] for column in receipt_columns()}
        assert not any(name == "receipt_org_receipt_no_uniq" for name, _ in receipt_constraints())
        assert old_receipt.objects.count() == 4
        assert old_movement.objects.count() == 1

        # 다시 적용하면 같은 번호가 같은 순서로 다시 채워진다.
        call_command("migrate", "inventory", verbosity=0)
        again = {receipt.id: receipt.receipt_no for receipt in Receipt.objects.all()}
        assert again == numbers
        assert len(set(again.values())) == 3
    finally:
        call_command("migrate", verbosity=0)
    assert receipt_columns() == final_columns
    assert receipt_constraints() == final_constraints
