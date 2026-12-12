from io import StringIO
from uuid import UUID

import pytest
from django.core.management import call_command

from catalog.models import Product
from inventory.models import Receipt, StockBalance, StockMovement
from organizations.management.commands.seed_demo import DEMO_PRODUCTS, DEMO_SAFETY_STOCK
from organizations.models import Organization

pytestmark = pytest.mark.django_db

ORG_A_ID = UUID("a1000000-0000-4000-8000-000000000001")
ORG_B_ID = UUID("b1000000-0000-4000-8000-000000000002")


@pytest.fixture(autouse=True)
def demo_password(monkeypatch):
    monkeypatch.setenv("DEMO_PASSWORD", "LocalFixtureOnly-731!")


def seed():
    out = StringIO()
    call_command("seed_demo", stdout=out)
    return out.getvalue()


def skus(org_id):
    return set(Product.objects.filter(org_id=org_id).values_list("sku", flat=True))


def test_seed_creates_products_and_zero_balances_per_organization():
    output = seed()

    assert Product.objects.count() == 9
    assert StockBalance.objects.count() == 9
    assert skus(ORG_A_ID) == {sku for sku, _ in DEMO_PRODUCTS["a"]}
    assert skus(ORG_B_ID) == {sku for sku, _ in DEMO_PRODUCTS["b"]}
    assert Product.objects.get(org_id=ORG_A_ID, sku="BSK-RTN-M").name == "라탄 수납 바구니 중형"
    assert not StockBalance.objects.exclude(on_hand=0, reserved=0).exists()
    # 같은 SKU도 조직마다 다른 상품이고, 잔고는 자기 조직 상품만 가리킨다.
    twl = Product.objects.filter(sku="TWL-4080-GY")
    assert twl.count() == 2
    for balance in StockBalance.objects.select_related("product"):
        assert balance.product.org_id == balance.org_id
    assert "Products: 9 created, 0 reused." in output
    assert "Stock balances: 9 created, 0 reused." in output
    assert "Demo organizations and accounts are ready." in output


def test_seed_gives_the_demo_products_their_safety_stock_and_a_rerun_keeps_a_changed_one():
    seed()

    for key, org_id in (("a", ORG_A_ID), ("b", ORG_B_ID)):
        for sku, _ in DEMO_PRODUCTS[key]:
            assert Product.objects.get(org_id=org_id, sku=sku).safety_stock == DEMO_SAFETY_STOCK[key].get(sku, 0)
    Product.objects.filter(org_id=ORG_A_ID, sku="MUG-350-CR").update(safety_stock=7)

    seed()

    assert Product.objects.get(org_id=ORG_A_ID, sku="MUG-350-CR").safety_stock == 7


def test_seed_rerun_keeps_counts_and_reports_reuse():
    seed()
    output = seed()

    assert Product.objects.count() == 9
    assert StockBalance.objects.count() == 9
    assert Organization.objects.count() == 2
    assert "Products: 0 created, 9 reused." in output
    assert "Stock balances: 0 created, 9 reused." in output


def test_seed_rerun_keeps_changed_stock_and_edited_product():
    seed()
    product = Product.objects.get(org_id=ORG_A_ID, sku="TWL-4080-GY")
    StockBalance.objects.filter(org_id=ORG_A_ID, product=product).update(on_hand=120, reserved=15)
    before = StockBalance.objects.get(org_id=ORG_A_ID, product=product)
    Product.objects.filter(pk=product.pk).update(name="편집한 상품 이름")

    seed()

    after = StockBalance.objects.get(org_id=ORG_A_ID, product=product)
    assert (after.on_hand, after.reserved, after.updated_at) == (120, 15, before.updated_at)
    assert Product.objects.get(pk=product.pk).name == "편집한 상품 이름"
    assert Product.objects.count() == 9
    assert not Receipt.objects.exists()
    assert not StockMovement.objects.exists()


def test_seed_creates_missing_balance_for_existing_product():
    seed()
    product = Product.objects.get(org_id=ORG_B_ID, sku="CUP-200-WH")
    StockBalance.objects.filter(org_id=ORG_B_ID, product=product).delete()
    other = StockBalance.objects.get(org_id=ORG_A_ID, product__sku="MUG-350-CR")
    StockBalance.objects.filter(org_id=ORG_A_ID, product=other.product).update(on_hand=7)

    output = seed()

    restored = StockBalance.objects.get(org_id=ORG_B_ID, product=product)
    assert (restored.on_hand, restored.reserved) == (0, 0)
    assert StockBalance.objects.get(org_id=ORG_A_ID, product=other.product).on_hand == 7
    assert Product.objects.count() == 9
    assert "Products: 0 created, 9 reused." in output
    assert "Stock balances: 1 created, 8 reused." in output


def test_seed_reuses_existing_product_with_unnormalized_sku_lookup():
    # 모델 저장 경로가 정규화한 SKU를 시드가 같은 값으로 찾는지 확인한다.
    Organization.objects.create(pk=ORG_A_ID, name="새봄유통")
    Product(org_id=ORG_A_ID, sku=" twl-4080-gy ", name="기존 이름").save()

    seed()

    assert Product.objects.filter(org_id=ORG_A_ID, sku="TWL-4080-GY").count() == 1
    assert Product.objects.get(org_id=ORG_A_ID, sku="TWL-4080-GY").name == "기존 이름"
    assert Product.objects.filter(org_id=ORG_A_ID).count() == 6
