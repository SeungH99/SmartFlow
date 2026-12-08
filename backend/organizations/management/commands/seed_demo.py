import os
from uuid import UUID

from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from catalog.models import Product, normalize_sku
from inventory.models import StockBalance
from organizations.models import Membership, Organization, Role, User

DEMO_ORGANIZATIONS = {
    "a": (UUID("a1000000-0000-4000-8000-000000000001"), "새봄유통"),
    "b": (UUID("b1000000-0000-4000-8000-000000000002"), "한빛유통"),
}
DEMO_ACCOUNTS = {
    "admin-a": {"a": Role.ADMIN},
    "sales-a": {"a": Role.SALES},
    "warehouse-a": {"a": Role.WAREHOUSE},
    "admin-b": {"b": Role.ADMIN},
    "multi": {"a": Role.SALES, "b": Role.WAREHOUSE},
    "no-org": {},
}
# 가상 사용자 이름(User.first_name에 성과 이름을 함께 둔다. get_full_name()이 그대로 표시 이름이 된다).
DEMO_NAMES = {
    "admin-a": "김서연",
    "sales-a": "박도윤",
    "warehouse-a": "이하준",
    "admin-b": "최지우",
    "multi": "정민서",
    "no-org": "오유진",
}
# 가상 상품(SKU, 이름). 화면설계서와 같은 SKU를 쓴다.
DEMO_PRODUCTS = {
    "a": (
        ("TWL-4080-GY", "극세사 수건 40×80 그레이"),
        ("MUG-350-CR", "스톤웨어 머그 350ml 크림"),
        ("PLW-5070-BG", "메모리폼 베개 50×70 베이지"),
        ("BSK-RTN-M", "라탄 수납 바구니 중형"),
        ("PLT-26-WH", "무광 접시 26cm 화이트"),
        ("RUG-120-NV", "순면 러그 120×180 네이비"),
    ),
    "b": (
        ("TWL-4080-GY", "극세사 수건 40×80 그레이"),
        ("CUP-200-WH", "도자기 컵 200ml 화이트"),
        ("MAT-6090-GR", "규조토 발매트 60×90 그레이"),
    ),
}


class Command(BaseCommand):
    help = "Create the fictional organizations and accounts for the local demo."

    @transaction.atomic
    def handle(self, *args, **options):
        password = os.getenv("DEMO_PASSWORD", "")
        if not password.strip():
            raise CommandError("Set DEMO_PASSWORD before running seed_demo.")

        organizations = {
            key: Organization.objects.get_or_create(pk=org_id, defaults={"name": name})[0]
            for key, (org_id, name) in DEMO_ORGANIZATIONS.items()
        }
        for username, roles in DEMO_ACCOUNTS.items():
            user, _ = User.objects.get_or_create(
                username=username,
                defaults={"password": lambda: make_password(password), "first_name": DEMO_NAMES[username]},
            )
            # 이름이 없던 기존 계정에만 이름을 채운다. 이미 이름이 있으면(고쳤으면) 바꾸지 않는다.
            if not user.get_full_name():
                user.first_name = DEMO_NAMES[username]
                user.save(update_fields=["first_name"])
            for org, role in roles.items():
                Membership.objects.get_or_create(
                    org=organizations[org], user=user, defaults={"role": role}
                )

        products_created = products_reused = balances_created = balances_reused = 0
        for key, products in DEMO_PRODUCTS.items():
            for sku, name in products:
                # 이미 있는 상품과 잔고는 읽기만 한다. 이름, 수량, 시각을 바꾸지 않는다.
                product, created = Product.objects.get_or_create(
                    org=organizations[key], sku=normalize_sku(sku), defaults={"name": name}
                )
                products_created += created
                products_reused += not created
                _, created = StockBalance.objects.get_or_create(
                    org=organizations[key], product=product
                )
                balances_created += created
                balances_reused += not created

        self.stdout.write(self.style.SUCCESS("Demo organizations and accounts are ready."))
        self.stdout.write(f"Products: {products_created} created, {products_reused} reused.")
        self.stdout.write(f"Stock balances: {balances_created} created, {balances_reused} reused.")
