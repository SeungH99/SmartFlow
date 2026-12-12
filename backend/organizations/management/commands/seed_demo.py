import os
from uuid import UUID

from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from catalog.models import Product, normalize_sku
from customers.models import Customer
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
# 가상 상품의 (기본 판매가, 기본 매입가), 원 단위 정수(1.0 기능 7). 두 조직이 같은 SKU를 같은 값으로 쓴다.
# seed_demo는 두 값을 상품에 채운다(기본 매입가는 입고에서 매입 단가를 생략하면 쓰인다). reset_demo의 입고 시나리오도 기본 매입가를 매입 단가로 쓴다.
DEMO_PRICES = {
    "TWL-4080-GY": (8900, 5600),
    "MUG-350-CR": (7500, 4700),
    "PLW-5070-BG": (32000, 20500),
    "BSK-RTN-M": (24000, 15200),
    "PLT-26-WH": (6500, 4100),
    "RUG-120-NV": (58000, 37000),
    "CUP-200-WH": (4800, 3000),
    "MAT-6090-GR": (19000, 12000),
}
# 가상 상품의 안전재고(2.0 기능 3). 0은 알림을 쓰지 않는다. reset_demo의 최근 시나리오가 끝난 판매 가능 수량과 맞춰, 데모에서 재고 부족 영역과 S03의 [부족] 토글이
# 비지 않게 한다(조직 a: MUG 45, BSK 2, RUG 0은 부족, TWL 100, PLW 35, PLT 48은 충분. 조직 b: TWL 30은 부족, CUP 25는 충분, MAT 0).
# 두 조직이 같은 SKU를 같은 값으로 쓰지 않으므로 조직별로 둔다.
DEMO_SAFETY_STOCK = {
    "a": {"TWL-4080-GY": 50, "MUG-350-CR": 50, "PLW-5070-BG": 20, "BSK-RTN-M": 5, "PLT-26-WH": 30, "RUG-120-NV": 10},
    "b": {"TWL-4080-GY": 40, "CUP-200-WH": 20, "MAT-6090-GR": 10},
}
# 가상 거래처(이름, 담당자, 연락처 메모, 사용 여부). 화면설계서의 거래처 장과 같은 이름을 쓴다. 이름은 조직 안에서 유일하다.
DEMO_CUSTOMERS = {
    "a": (
        ("해든유통(가상)", "정민준", "평일 오전 전화, 세금계산서는 월말에 발행", True),
        ("모아마트 본점(가상)", "오세린", "입고 일정은 담당자 메일로 먼저 안내", True),
        ("청솔리빙(가상)", "백지후", "", True),
        ("하늘정원(가상)", "문가온", "주문은 수요일까지 접수", True),
        ("우리집 인테리어(가상)", "권하윤", "거래 중단 문의 시 대표에게 전달", False),
        ("보라상회(가상)", "송다인", "", True),
    ),
    "b": (
        ("미소유통(가상)", "한서윤", "주문은 오전에 전화로 먼저 알려 주세요", True),
        ("다온마트(가상)", "류지안", "", True),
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
                    org=organizations[key],
                    sku=normalize_sku(sku),
                    defaults={
                        "name": name,
                        "default_price": DEMO_PRICES[sku][0],
                        "default_cost": DEMO_PRICES[sku][1],
                        "safety_stock": DEMO_SAFETY_STOCK[key].get(sku, 0),
                    },
                )
                if product.default_price is None:
                    # 단가 기능(1.0 기능 7) 전에 만든 상품에는 기본 판매가만 채운다. 이미 값이 있으면(고쳤으면) 그대로 둔다.
                    Product.objects.filter(pk=product.pk, default_price__isnull=True).update(
                        default_price=DEMO_PRICES[sku][0]
                    )
                if product.default_cost is None:
                    # 기본 매입가 기능 전에 만든 상품에는 기본 매입가만 채운다. 이미 값이 있으면(고쳤으면) 그대로 둔다.
                    Product.objects.filter(pk=product.pk, default_cost__isnull=True).update(
                        default_cost=DEMO_PRICES[sku][1]
                    )
                products_created += created
                products_reused += not created
                _, created = StockBalance.objects.get_or_create(
                    org=organizations[key], product=product
                )
                balances_created += created
                balances_reused += not created

        # 이미 있는 거래처는 읽기만 한다(이름이 글자 그대로 같을 때, 유일 제약과 같은 기준). 담당자, 메모, 사용 여부를 바꾸지 않는다.
        customers_created = customers_reused = 0
        for key, customers in DEMO_CUSTOMERS.items():
            for name, contact_name, contact_memo, is_active in customers:
                if Customer.objects.filter(org=organizations[key], name=name).exists():
                    customers_reused += 1
                    continue
                Customer.objects.create(
                    org=organizations[key],
                    name=name,
                    contact_name=contact_name,
                    contact_memo=contact_memo,
                    is_active=is_active,
                )
                customers_created += 1

        self.stdout.write(self.style.SUCCESS("Demo organizations and accounts are ready."))
        self.stdout.write(f"Products: {products_created} created, {products_reused} reused.")
        self.stdout.write(f"Stock balances: {balances_created} created, {balances_reused} reused.")
        self.stdout.write(f"Customers: {customers_created} created, {customers_reused} reused.")
