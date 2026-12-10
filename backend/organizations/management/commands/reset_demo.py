"""공개 데모를 고정된 가상 시나리오로 되돌린다(이슈 #46). 운영은 매일 04:00 KST에 GitHub Actions가 실행한다.

seed_demo는 빈 잔고의 조직과 계정만 만들고, 이 명령은 그 위에 입고, 주문, 확정, 출고를 쌓은 상태까지 만든다.
데모 조직 둘(DEMO_ORGANIZATIONS)만 건드리며, 나머지 조직의 행은 읽지도 않는다.
"""

import datetime
import os
import time
from contextlib import contextmanager
from io import StringIO
from unittest import mock

from django.contrib.sessions.models import Session
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import OperationalError, transaction
from django.db.models import Count
from django.utils import timezone

from catalog.models import Product, normalize_sku
from customers.models import Customer
from idempotency.models import IdempotencyRecord
from inventory import services as inventory_services
from inventory.models import Receipt, StockBalance, StockMovement
from organizations.management.commands.seed_demo import (
    DEMO_ACCOUNTS,
    DEMO_CUSTOMERS,
    DEMO_ORGANIZATIONS,
    DEMO_PRODUCTS,
)
from organizations.models import Membership, Organization, User
from sales import services as sales_services
from sales.models import OrderLine, OrderStatus, SalesOrder

# 시나리오를 실행하는 계정. 입고와 출고는 ADMIN 또는 WAREHOUSE, 주문 작성과 확정은 ADMIN 또는 SALES가 한다.
ACTORS = {
    "a": {"stock": "warehouse-a", "sales": "sales-a"},
    "b": {"stock": "multi", "sales": "admin-b"},
}

# 고정 시나리오. 시각은 실행 시각에서 몇 시간 전인지로 적는다(최대 7일 전). 항상 과거이고 입고가 주문보다 앞선다.
# 입고: (SKU, 수량, 몇 시간 전). 재고가 없는 상품(a의 RUG-120-NV, b의 MAT-6090-GR)은 입고하지 않는다.
RECEIPTS = {
    "a": (
        ("TWL-4080-GY", 150, 168),
        ("MUG-350-CR", 80, 167),
        ("PLW-5070-BG", 40, 166),
        ("BSK-RTN-M", 10, 165),
        ("PLT-26-WH", 60, 164),
    ),
    "b": (
        ("TWL-4080-GY", 60, 168),
        ("CUP-200-WH", 40, 167),
    ),
}
# 주문: (상태, 품목 [(SKU, 수량)], 작성, 확정, 출고, 거래처 이름). 시각은 몇 시간 전이고 DRAFT는 확정, 출고가 None이다.
# 거래처 이름은 seed_demo의 DEMO_CUSTOMERS에 있는 이름이고 None이면 거래처 없음이다(거래처는 선택 항목이라 없는 주문도 둔다).
# 주문 번호는 이 순서대로 SO-{연도}-000001부터 붙는다. DRAFT 한 건은 재고 없는 상품을 담아 확정하면 409가 나온다.
ORDERS = {
    "a": (
        (OrderStatus.SHIPPED, (("TWL-4080-GY", 20), ("MUG-350-CR", 10)), 120, 119, 96, "해든유통(가상)"),
        (OrderStatus.SHIPPED, (("PLW-5070-BG", 5), ("PLT-26-WH", 12)), 96, 95, 72, "모아마트 본점(가상)"),
        (OrderStatus.CONFIRMED, (("TWL-4080-GY", 30), ("BSK-RTN-M", 8)), 50, 49, None, "하늘정원(가상)"),
        (OrderStatus.CONFIRMED, (("MUG-350-CR", 25),), 30, 28, None, None),
        (OrderStatus.DRAFT, (("TWL-4080-GY", 10), ("PLW-5070-BG", 4), ("RUG-120-NV", 3)), 20, None, None, "청솔리빙(가상)"),
        (OrderStatus.DRAFT, (("PLT-26-WH", 6),), 2, None, None, None),
    ),
    "b": (
        (OrderStatus.SHIPPED, (("CUP-200-WH", 15), ("TWL-4080-GY", 10)), 110, 108, 90, "미소유통(가상)"),
        (OrderStatus.CONFIRMED, (("TWL-4080-GY", 20),), 40, 38, None, "다온마트(가상)"),
        (OrderStatus.DRAFT, (("CUP-200-WH", 5), ("MAT-6090-GR", 2)), 6, None, None, None),
    ),
}


# 방문자의 확정이나 출고와 잠금이 엇갈려 PostgreSQL이 교착(40P01)이나 직렬화 실패(40001)로 트랜잭션을 끊으면
# 초기화 전체를 다시 한다. 한 트랜잭션이라 끊긴 시도는 아무것도 남기지 않는다.
RETRYABLE_SQLSTATES = {"40P01", "40001"}
MAX_ATTEMPTS = 4
BACKOFF_SECONDS = 1.0


def is_retryable(error):
    """Django가 감싼 DB 오류의 원인(psycopg)이 교착이나 직렬화 실패인지 본다."""
    return getattr(error.__cause__, "sqlstate", None) in RETRYABLE_SQLSTATES


@contextmanager
def clock(moment):
    """서비스가 읽는 현재 시각을 moment로 고정한다. 서비스가 timezone.now()로 쓰는 시각 열을 시나리오 시각으로 만든다."""
    with mock.patch("django.utils.timezone.now", return_value=moment):
        yield


class Command(BaseCommand):
    help = "Reset the two fictional demo organizations to a fixed scenario (deletes their orders, receipts and ledger)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--yes",
            action="store_true",
            help="Required. Confirms that all orders, receipts and stock movements of the demo organizations are deleted.",
        )

    def handle(self, *args, **options):
        if not options["yes"]:
            raise CommandError(
                "reset_demo deletes all orders, receipts and stock movements of the demo organizations. "
                "Run it again with --yes."
            )
        password = os.getenv("DEMO_PASSWORD", "")
        if not password.strip():
            raise CommandError("Set DEMO_PASSWORD before running reset_demo.")

        # 한 트랜잭션이다. 시나리오 어느 단계에서 실패해도 삭제까지 되돌아가 반쯤 지워진 데모가 남지 않는다.
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                with transaction.atomic():
                    sessions = self.reset(password)
                break
            except OperationalError as error:
                if attempt == MAX_ATTEMPTS or not is_retryable(error):
                    raise
                self.stderr.write(f"Reset hit a deadlock or serialization failure; retrying ({attempt}/{MAX_ATTEMPTS - 1}).")
                time.sleep(BACKOFF_SECONDS * attempt)
        self.report(sessions)

    def reset(self, password):
        # 조직, 계정, 멤버십, 상품, 빈 잔고가 없으면 만든다. 로직은 seed_demo 하나만 쓴다.
        call_command("seed_demo", stdout=StringIO())

        org_ids = [org_id for org_id, _ in DEMO_ORGANIZATIONS.values()]
        # 진행 중인 요청과 겹치지 않도록 조직 행을 먼저 잠근다(입고와 주문 작성은 같은 행을 NO KEY UPDATE로 잠근다).
        list(Organization.objects.select_for_update().filter(pk__in=org_ids).order_by("pk"))

        self.delete_activity(org_ids)
        visitors = self.delete_visitor_members(org_ids)
        self.restore_catalog(org_ids)
        accounts = self.restore_accounts(password)
        sessions = self.delete_sessions(accounts, visitors)

        now = timezone.now()
        for key, (org_id, _) in DEMO_ORGANIZATIONS.items():
            self.build_scenario(key, org_id, now)
        return sessions

    def delete_activity(self, org_ids):
        """데모 조직의 주문, 입고, 원장, 멱등 키를 지운다. FK가 모두 PROTECT라 참조하는 쪽부터 지운다."""
        IdempotencyRecord.objects.filter(org_id__in=org_ids).delete()
        StockMovement.objects.filter(org_id__in=org_ids).delete()
        Receipt.objects.filter(org_id__in=org_ids).delete()
        OrderLine.objects.filter(org_id__in=org_ids).delete()
        SalesOrder.objects.filter(org_id__in=org_ids).delete()

    def delete_visitor_members(self, org_ids):
        """방문자가 구성원 관리(1.0 기능 5)로 추가한 계정을 지운다. 데모 계정(DEMO_ACCOUNTS)은 남긴다.

        데모 조직의 소속을 지우고, 그 뒤 소속이 하나도 없는 사용자만 지운다(다른 조직에도 속한 사용자는 계정을 남긴다).
        활동(입고, 원장, 주문)은 위에서 이미 지웠고 멱등 키도 지웠으므로 사용자를 가리키는 행이 없다.
        지운 사용자의 id를 돌려준다(그 사람의 세션을 지우는 데 쓴다).
        """
        visitors = list(
            Membership.objects.filter(org_id__in=org_ids)
            .exclude(user__username__in=DEMO_ACCOUNTS)
            .values_list("user_id", flat=True)
            .distinct()
        )
        Membership.objects.filter(org_id__in=org_ids, user_id__in=visitors).delete()
        orphans = list(User.objects.filter(pk__in=visitors, membership__isnull=True).values_list("pk", flat=True))
        return orphans

    def restore_catalog(self, org_ids):
        """조직 이름, 상품 목록과 이름, 잔고, 거래처 목록과 내용을 시드 상태로 되돌린다(잔고 0, 예약 0)."""
        scenario_start = timezone.now() - datetime.timedelta(hours=170)
        for key, (org_id, name) in DEMO_ORGANIZATIONS.items():
            Organization.objects.filter(pk=org_id).update(name=name)
            skus = [normalize_sku(sku) for sku, _ in DEMO_PRODUCTS[key]]
            # 시드에 없는 상품은 지운다. 잔고가 상품을 참조하므로 잔고부터 지운다.
            StockBalance.objects.filter(org_id=org_id).exclude(product__sku__in=skus).delete()
            Product.objects.filter(org_id=org_id).exclude(sku__in=skus).delete()
            for sku, product_name in DEMO_PRODUCTS[key]:
                Product.objects.filter(org_id=org_id, sku=normalize_sku(sku)).update(name=product_name)
            # 방문자가 만들거나 바꾼 거래처를 시드 상태로 되돌린다. 주문은 앞에서 지웠으므로 거래처를 지울 수 있다.
            # seed_demo가 시드 이름의 거래처를 모두 만들어 둔 뒤이므로, 이름을 바꿔 둔 거래처는 시드 이름 목록에서 빠져 지워진다.
            seeded_names = [name for name, _, _, _ in DEMO_CUSTOMERS[key]]
            Customer.objects.filter(org_id=org_id).exclude(name__in=seeded_names).delete()
            for name, contact_name, contact_memo, is_active in DEMO_CUSTOMERS[key]:
                Customer.objects.filter(org_id=org_id, name=name).update(
                    contact_name=contact_name, contact_memo=contact_memo, is_active=is_active
                )
        StockBalance.objects.filter(org_id__in=org_ids).update(on_hand=0, reserved=0, updated_at=scenario_start)

    def restore_accounts(self, password):
        """데모 계정을 활성으로 두고 비밀번호를 DEMO_PASSWORD로, 멤버십을 시드의 역할로 되돌린다.

        must_change_password도 끈다. 방문자가 데모 관리자로 비밀번호를 재설정해 둔 계정도 공개 로그인이 그대로 되도록 한다.
        """
        accounts = list(User.objects.filter(username__in=DEMO_ACCOUNTS))
        for user in accounts:
            user.set_password(password)
            user.is_active = True
            user.must_change_password = False
            user.save(update_fields=["password", "is_active", "must_change_password"])
            for key, role in DEMO_ACCOUNTS[user.username].items():
                Membership.objects.filter(org_id=DEMO_ORGANIZATIONS[key][0], user=user).update(
                    role=role, is_active=True
                )
        return accounts

    def delete_sessions(self, accounts, visitor_ids=()):
        """데모 계정의 로그인 세션을 지운다. 공개 계정이라 이전 방문자의 로그인이 남지 않게 한다. 다른 사용자의 세션은 두지 않는다.

        visitor_ids는 방문자가 추가해 지운 계정이다. 그 세션도 지우고, 마지막에 그 사용자 행을 지운다.
        """
        user_ids = {str(user.pk) for user in accounts} | {str(pk) for pk in visitor_ids}
        doomed = [
            session.pk
            for session in Session.objects.iterator()
            if session.get_decoded().get("_auth_user_id") in user_ids
        ]
        Session.objects.filter(pk__in=doomed).delete()
        User.objects.filter(pk__in=list(visitor_ids)).delete()
        return len(doomed)

    def build_scenario(self, key, org_id, now):
        """입고와 주문을 실제 도메인 서비스로 만든다. 잔고와 원장은 서비스가 함께 쓰므로 항상 맞는다."""
        usernames = ACTORS[key]
        stock = Membership.objects.get(org_id=org_id, user__username=usernames["stock"])
        sales = Membership.objects.get(org_id=org_id, user__username=usernames["sales"])
        products = {product.sku: product for product in Product.objects.filter(org_id=org_id)}
        customers = {customer.name: customer for customer in Customer.objects.filter(org_id=org_id)}

        def ago(hours):
            return now - datetime.timedelta(hours=hours)

        for sku, quantity, hours in RECEIPTS[key]:
            with clock(ago(hours)):
                inventory_services.receive(org_id, stock, products[normalize_sku(sku)].id, quantity)

        for status, lines, created, confirmed, shipped, customer_name in ORDERS[key]:
            with clock(ago(created)):
                order = sales_services.create_order(
                    org_id,
                    [(products[normalize_sku(sku)].id, quantity) for sku, quantity in lines],
                    customers[customer_name].id if customer_name else None,
                )
            if status == OrderStatus.DRAFT:
                continue
            with clock(ago(confirmed)):
                order = sales_services.confirm_order(org_id, sales, order.id, order.version)
            if status == OrderStatus.CONFIRMED:
                continue
            with clock(ago(shipped)):
                sales_services.ship_order(org_id, stock, order.id, order.version)

    def report(self, sessions):
        self.stdout.write(self.style.SUCCESS("Demo organizations reset to the fixed scenario."))
        for key, (org_id, _) in DEMO_ORGANIZATIONS.items():
            by_status = dict(
                SalesOrder.objects.filter(org_id=org_id).values_list("status").annotate(count=Count("id"))
            )
            orders = ", ".join(f"{status} {by_status.get(status, 0)}" for status in OrderStatus.values)
            balances = StockBalance.objects.filter(org_id=org_id)
            out_of_stock = balances.filter(on_hand=0).count()
            self.stdout.write(
                f"Org {key}: orders {sum(by_status.values())} ({orders}), "
                f"receipts {Receipt.objects.filter(org_id=org_id).count()}, "
                f"movements {StockMovement.objects.filter(org_id=org_id).count()}, "
                f"products {balances.count()} ({out_of_stock} out of stock)."
            )
        customers = ", ".join(
            f"{key} {Customer.objects.filter(org_id=org_id).count()}" for key, (org_id, _) in DEMO_ORGANIZATIONS.items()
        )
        self.stdout.write(f"Customers: {customers}.")
        self.stdout.write(f"Demo sessions deleted: {sessions}.")
