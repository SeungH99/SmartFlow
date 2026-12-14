"""공개 데모를 고정된 가상 시나리오로 되돌린다(이슈 #46). 운영은 매일 04:00 KST에 GitHub Actions가 실행한다.

seed_demo는 빈 잔고의 조직과 계정, 상품의 기본 판매가만 만들고, 이 명령은 그 위에 입고, 주문, 확정, 출고를 쌓은 상태까지 만든다.
시나리오는 지난 90일의 출고 이력(HISTORY)과 최근 일주일의 고정 시나리오(RECEIPTS, ORDERS)다. 모든 입고와 출고에 단가가 있다(1.0 기능 7).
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
    DEMO_PRICES,
    DEMO_PRODUCTS,
    DEMO_SAFETY_STOCK,
)
from organizations.models import Membership, Organization, User
from purchasing import services as purchasing_services
from purchasing.models import PurchaseOrder, PurchaseOrderLine, PurchaseOrderStatus, Supplier
from sales import services as sales_services
from sales.models import OrderLine, OrderReturn, OrderReturnLine, OrderStatus, ReturnReason, SalesOrder, Shipment, ShipmentLine

# 시나리오를 실행하는 계정. 입고와 출고는 ADMIN 또는 WAREHOUSE, 주문 작성과 확정은 ADMIN 또는 SALES가 한다.
ACTORS = {
    "a": {"stock": "warehouse-a", "sales": "sales-a"},
    "b": {"stock": "multi", "sales": "admin-b"},
}

# 최근 일주일의 고정 시나리오. 시각은 실행 시각에서 몇 시간 전인지로 적는다(최대 7일 전). 항상 과거이고 입고가 주문보다 앞선다.
# 입고: (SKU, 수량, 몇 시간 전). 매입 단가는 DEMO_PRICES를 쓴다. 재고가 없는 상품(a의 RUG-120-NV, b의 MAT-6090-GR)은 입고하지 않는다.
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
# 주문 번호는 지난 90일 이력(HISTORY_ORDERS건)이 먼저 붙은 뒤 이 순서대로 이어진다(조직 a는 SO-{연도}-000061부터, b는 000031부터). 연초에는 이력이 앞 해에 걸쳐
# 번호가 해마다 1부터 다시 시작하므로 이 목록의 번호는 실행 시각에 따라 다르다. DRAFT 한 건은 재고 없는 상품을 담아 확정하면 409가 나온다.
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

# 2.0 기능 6(I-4): 일부 출고 주문과 잔량 취소로 종결한 주문. 실제 서비스(ship_order, close_remaining)로 만든다.
# (품목 [(SKU, 수량)], 작성, 확정, 출고 [(몇 시간 전, [(SKU, 출고 수량)])], 잔량 취소(몇 시간 전, 없으면 None), 거래처 이름).
# 마지막 출고가 모든 품목을 채우면 안 된다(그러면 SHIPPED). 잔량 취소하는 주문은 한 품목을 끝까지 출고해 RELEASE가 잔량이 있는 품목에만 생기는 것을 보인다.
# 주문 번호와 출고 건 번호가 시각 순서를 따르도록 입고 직후, ORDERS보다 먼저 만든다(그래서 모두 ORDERS의 가장 이른 작성(120시간 전)보다 앞선다).
# 조직 a의 재고 부족 영역(BSK, MUG)이 그대로이도록 TWL, PLW, PLT만 쓴다.
PARTIAL_ORDERS = {
    "a": (
        # 일부 출고(TWL 20 중 12 출고, PLW는 아직)
        ((("TWL-4080-GY", 20), ("PLW-5070-BG", 10)), 160, 159, ((150, (("TWL-4080-GY", 12),)),), None, "청솔리빙(가상)"),
        # 종결(PLT는 전량 출고, PLW 8 중 3만 출고하고 남은 5의 예약을 풀었다)
        ((("PLT-26-WH", 10), ("PLW-5070-BG", 8)), 158, 157, ((140, (("PLT-26-WH", 10), ("PLW-5070-BG", 3))),), 130, "해든유통(가상)"),
    ),
    "b": (),
}

# 2.0 기능 7(I-5): 반품. 출고한 주문에서 일부 수량을 되돌린다. 실제 서비스(return_order)로 만든다.
# (대상 주문, 품목 [(SKU, 반품 수량)], 몇 시간 전, 사유, 메모). 대상 주문은 ("partial", n)이 PARTIAL_ORDERS[키]의 n번째, ("orders", n)이 ORDERS[키] 중 출고된 주문의 n번째다.
# 반품은 해당 주문의 마지막 출고보다 뒤여야 하고(과거 순서), 조직 a의 재고 부족 영역(BSK, MUG)이 그대로이도록 TWL, PLW만 쓴다.
# 잔량 취소로 종결한 주문(partial 1)에서도 이미 출고한 만큼은 반품할 수 있다는 것(E2-8)을 보인다. 기타는 메모가 꼭 있다.
RETURNS = {
    "a": (
        (("partial", 1), (("PLW-5070-BG", 1),), 100, ReturnReason.OTHER, "포장 훼손으로 1개 회수(가상)"),
        (("orders", 0), (("TWL-4080-GY", 2),), 70, ReturnReason.DEFECT_DAMAGE, None),
    ),
    "b": (
        (("orders", 0), (("CUP-200-WH", 3),), 60, ReturnReason.CHANGE_OF_MIND, None),
    ),
}


# 2.0 기능 1(I-6): 공급처와 발주. 공급처는 시드가 아니라 이 명령이 만든다(seed_demo는 거래처까지만 채운다). 이름은 조직 안에서 유일하다.
# (이름, 담당자, 연락처 메모, 사용 여부). 화면설계서의 공급처 장과 같은 이름을 쓴다.
DEMO_SUPPLIERS = {
    "a": (
        ("새벽물산(가상)", "윤태오", "주 2회 입고, 월요일 오전에 발주 마감", True),
        ("다온패브릭(가상)", "한지안", "최소 발주 수량 100개", True),
        ("한결도매(가상)", "서도하", "", True),
        ("청명주방(가상)", "임채원", "대금은 월말 정산", True),
        ("제일포장(가상)", "조하람", "거래 종료 예정, 신규 발주 자제", False),
        ("미래텍스(가상)", "강이서", "", True),
    ),
    "b": (
        ("동원리빙(가상)", "백서준", "주문은 화요일까지 접수", True),
        ("신우상사(가상)", "남도윤", "", True),
    ),
}
# 데모 조직의 발주 승인 기준 금액(2.0 I-8, 원). 합계가 이 금액을 넘는 발주는 승인이 필요하다. reset_demo가 방문자가 바꿔 둔 값을 이 값으로 되돌린다(seed_demo는 값을 채우지 않는다).
DEMO_APPROVAL_THRESHOLD = 5_000_000
# 발주: (상태, 공급처 이름, 품목 [(SKU, 수량)], 작성, 확정, 취소, 입고 [(SKU, 수량, 몇 시간 전)]). 시각은 몇 시간 전이고 확정, 취소가 없으면 None, 입고가 없으면 빈 튜플이다. 승인 대기(PENDING_APPROVAL)는 확정 자리가 승인 요청 시각이다. 단가는 DEMO_PRICES의 기본 매입가다.
# 발주 번호가 시각 순서를 따르도록 작성이 이른 것(몇 시간 전이 큰 것)부터 적는다. 실제 서비스(create_purchase_order, submit_purchase_order, cancel_purchase_order, 연결 입고 receive)로 만든다.
# 입고가 있는 발주는 연결 입고(I-7)로 받고 상태는 서비스가 PARTIALLY_RECEIVED로 바꾼다. 승인 대기 발주(I-8)는 합계가 기준 금액(DEMO_APPROVAL_THRESHOLD, 5,000,000원)을 넘게 잡았다: 조직 a는 7,270,000원, 조직 b는 5,600,000원이다. 조직 a의 재고 부족 영역(BSK, MUG)을 채우는 발주를 보인다.
# 조직 a의 다온패브릭 발주가 부분 입고 시나리오다: PLW는 발주 수량 전부, TWL은 100개 중 40개를 받아 "1/2 품목 입고", 잔량 60개가 남는다(두 상품 모두 안전재고보다 충분해 재고 부족 영역은 그대로다).
PURCHASE_ORDERS = {
    "a": (
        (PurchaseOrderStatus.CANCELLED, "청명주방(가상)", (("PLT-26-WH", 40),), 100, 99, 90, ()),
        (
            PurchaseOrderStatus.PARTIALLY_RECEIVED,
            "다온패브릭(가상)",
            (("PLW-5070-BG", 50), ("TWL-4080-GY", 100)),
            70,
            69,
            None,
            (("PLW-5070-BG", 50, 30), ("TWL-4080-GY", 40, 20)),
        ),
        (PurchaseOrderStatus.ORDERED, "한결도매(가상)", (("MUG-350-CR", 60), ("BSK-RTN-M", 20)), 40, 39, None, ()),
        (PurchaseOrderStatus.PENDING_APPROVAL, "새벽물산(가상)", (("PLW-5070-BG", 300), ("TWL-4080-GY", 200)), 30, 29, None, ()),
        (PurchaseOrderStatus.DRAFT, "청명주방(가상)", (("MUG-350-CR", 80), ("BSK-RTN-M", 20)), 8, None, None, ()),
    ),
    "b": (
        (PurchaseOrderStatus.ORDERED, "동원리빙(가상)", (("TWL-4080-GY", 60),), 50, 49, None, ()),
        (PurchaseOrderStatus.PENDING_APPROVAL, "신우상사(가상)", (("TWL-4080-GY", 1000),), 20, 19, None, ()),
        (PurchaseOrderStatus.DRAFT, "신우상사(가상)", (("CUP-200-WH", 30),), 5, None, None, ()),
    ),
}


# 지난 90일의 출고 이력(1.0 기능 7, Eng Review 2 D8). 대시보드의 추세 그래프가 비어 보이지 않게 한다. 모두 SHIPPED 주문이다.
# 시각은 실행 시각에서 몇 시간 전인지다(상대 날짜). 가장 이른 입고도 90일(2,160시간) 안이고, 가장 늦은 출고도 최근 시나리오(최대 168시간 전)보다 앞선다(185시간 전 이상).
# 이력은 상품마다 입고 합계와 출고 합계가 같아서 끝난 뒤 잔고는 0이다. 그래서 아래 최근 시나리오의 기대 잔고와 재고 없는 상품(RUG-120-NV, MAT-6090-GR)이 그대로다.
HISTORY_ORDERS = {"a": 60, "b": 30}
HISTORY_FIRST_HOURS = 2100  # 첫 주문 작성이 몇 시간 전인지
HISTORY_LAST_HOURS = 204  # 마지막 주문 작성(흔들림 때문에 최대 10시간 더 늦다). 출고는 늦어도 185시간 전이다.
HISTORY_CONFIRM_AFTER = 2  # 작성 뒤 확정까지(시간)
HISTORY_SHIP_AFTER = 9  # 작성 뒤 출고까지(시간)
HISTORY_RECEIPT_LEAD = 30  # 입고는 그 묶음의 첫 주문 작성보다 이만큼 먼저(시간)
HISTORY_RECEIPT_CHUNK = 3  # 한 번의 입고가 같은 상품의 몇 번 주문을 채우는지

# 가장 늦은 초안 하나는 단가 없이 둔다(데모 방문자가 확정 때 "단가를 입력하세요."를 볼 수 있다). ORDERS[키]의 위치다.
UNPRICED_DRAFTS = {"a": 5}


def history_plan(key, active_customers, skus):
    """지난 90일의 입고와 주문 이벤트를 만든다. 값은 상수에서만 정해져 실행마다 같다(시각은 몇 시간 전인지).

    돌려주는 값은 (hours_ago, 순서, 종류, 내용)의 목록이고 시각 순서(먼저 일어난 것이 앞)로 정렬해 돌려준다.
    종류는 receipt(sku, 수량, 매입 단가), create(주문 번호표, 품목 [(sku, 수량, 단가)], 거래처 이름), confirm(번호표), ship(번호표)다.
    """
    count = HISTORY_ORDERS[key]
    span = HISTORY_FIRST_HOURS - HISTORY_LAST_HOURS
    events = []
    demand = {sku: [] for sku in skus}
    for n in range(count):
        created = HISTORY_FIRST_HOURS - span * n // (count - 1) - (n * 7) % 11
        lines = []
        for j in range(1 + n % 3):
            sku = skus[(n * 5 + j * 2 + n // 7) % len(skus)]
            quantity = 2 + (n * 3 + j * 5) % 13
            # 기본 판매가에서 100원 단위로 -200원~+200원(협의가)
            price = DEMO_PRICES[sku][0] + ((n + j) % 5 - 2) * 100
            lines.append((sku, quantity, price))
            demand[sku].append((created, quantity))
        customer = None if n % 5 == 4 else active_customers[n % len(active_customers)]
        events.append((created, 1, "create", (n, lines, customer)))
        events.append((created - HISTORY_CONFIRM_AFTER, 2, "confirm", n))
        events.append((created - HISTORY_SHIP_AFTER, 3, "ship", n))
    for sku, rows in demand.items():
        for index in range(0, len(rows), HISTORY_RECEIPT_CHUNK):
            chunk = rows[index : index + HISTORY_RECEIPT_CHUNK]
            cost = DEMO_PRICES[sku][1] + ((index // HISTORY_RECEIPT_CHUNK) % 3 - 1) * 100
            events.append((chunk[0][0] + HISTORY_RECEIPT_LEAD, 0, "receipt", (sku, sum(q for _, q in chunk), cost)))
    # 먼저 일어난 것(몇 시간 전이 큰 것)부터. 같은 시각이면 입고, 작성, 확정, 출고 순이다.
    return sorted(events, key=lambda event: (-event[0], event[1], str(event[3])))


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
        """데모 조직의 주문, 출고 건, 입고, 원장, 멱등 키를 지운다. FK가 모두 PROTECT라 참조하는 쪽부터 지운다.

        순서: 멱등 키, 원장(출고 건과 반품 건을 가리킨다), 반품 품목, 반품 건, 출고 품목, 출고 건, 입고, 발주 품목, 발주, 공급처, 주문 품목, 주문.
        입고가 발주 품목을 가리키므로(I-7) 입고를 먼저 지워야 해서 입고 다음에 둔다. 공급처는 이 명령이 만들므로 방문자가 만든 것까지 함께 지운다.
        """
        IdempotencyRecord.objects.filter(org_id__in=org_ids).delete()
        StockMovement.objects.filter(org_id__in=org_ids).delete()
        OrderReturnLine.objects.filter(org_id__in=org_ids).delete()
        OrderReturn.objects.filter(org_id__in=org_ids).delete()
        ShipmentLine.objects.filter(org_id__in=org_ids).delete()
        Shipment.objects.filter(org_id__in=org_ids).delete()
        Receipt.objects.filter(org_id__in=org_ids).delete()
        PurchaseOrderLine.objects.filter(org_id__in=org_ids).delete()
        PurchaseOrder.objects.filter(org_id__in=org_ids).delete()
        Supplier.objects.filter(org_id__in=org_ids).delete()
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
        """조직 이름과 발주 승인 기준 금액, 상품 목록과 이름·기본 판매가·기본 매입가·안전재고·사용 여부, 잔고, 거래처 목록과 내용을 시드 상태로 되돌린다(잔고 0, 예약 0)."""
        scenario_start = timezone.now() - datetime.timedelta(hours=HISTORY_FIRST_HOURS + HISTORY_RECEIPT_LEAD)
        for key, (org_id, name) in DEMO_ORGANIZATIONS.items():
            # 승인 기준 금액도 되돌린다(방문자가 바꿔 두면 승인 대기 시나리오가 달라지고 아래 발주의 승인 요청이 바로 확정돼 버린다).
            Organization.objects.filter(pk=org_id).update(name=name, purchase_approval_threshold=DEMO_APPROVAL_THRESHOLD)
            skus = [normalize_sku(sku) for sku, _ in DEMO_PRODUCTS[key]]
            # 시드에 없는 상품은 지운다. 잔고가 상품을 참조하므로 잔고부터 지운다.
            StockBalance.objects.filter(org_id=org_id).exclude(product__sku__in=skus).delete()
            Product.objects.filter(org_id=org_id).exclude(sku__in=skus).delete()
            for sku, product_name in DEMO_PRODUCTS[key]:
                # is_active도 되돌린다: 방문자가 상품을 사용 안 함으로 바꿔 두면 시나리오의 확정이 409 PRODUCT_INACTIVE로 막혀 초기화가 매일 실패한다.
                Product.objects.filter(org_id=org_id, sku=normalize_sku(sku)).update(
                    name=product_name,
                    default_price=DEMO_PRICES[sku][0],
                    default_cost=DEMO_PRICES[sku][1],
                    # 안전재고도 시드 값으로 되돌린다(방문자가 바꿔 두면 재고 부족 영역이 시연과 달라진다).
                    safety_stock=DEMO_SAFETY_STOCK[key].get(sku, 0),
                    is_active=True,
                )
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

        self.build_history(key, org_id, now, stock, sales, products, customers)

        for sku, quantity, hours in RECEIPTS[key]:
            with clock(ago(hours)):
                inventory_services.receive(
                    org_id, stock, products[normalize_sku(sku)].id, quantity, DEMO_PRICES[sku][1]
                )

        made = {"partial": [], "orders": []}
        for lines, created, confirmed, shipments, closed, customer_name in PARTIAL_ORDERS[key]:
            with clock(ago(created)):
                order = sales_services.create_order(
                    org_id,
                    [(products[normalize_sku(sku)].id, quantity, DEMO_PRICES[sku][0]) for sku, quantity in lines],
                    customers[customer_name].id if customer_name else None,
                )
            with clock(ago(confirmed)):
                order = sales_services.confirm_order(org_id, sales, order.id, order.version)
            for hours, shipped_lines in shipments:
                ids = {line.product_id: line.id for line in OrderLine.objects.filter(org_id=org_id, order=order)}
                requested = [(ids[products[normalize_sku(sku)].id], quantity) for sku, quantity in shipped_lines]
                with clock(ago(hours)):
                    order = sales_services.ship_order(org_id, stock, order.id, order.version, requested)
            if closed is not None:
                with clock(ago(closed)):
                    sales_services.close_remaining(org_id, stock, order.id, order.version, None)
            made["partial"].append(order.id)

        for index, (status, lines, created, confirmed, shipped, customer_name) in enumerate(ORDERS[key]):
            # 가장 늦은 초안 하나는 단가 없이 둔다(UNPRICED_DRAFTS). 나머지는 기본 판매가다.
            priced = UNPRICED_DRAFTS.get(key) != index
            with clock(ago(created)):
                order = sales_services.create_order(
                    org_id,
                    [
                        (products[normalize_sku(sku)].id, quantity, DEMO_PRICES[sku][0] if priced else None)
                        for sku, quantity in lines
                    ],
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
            made["orders"].append(order.id)

        self.build_purchasing(key, org_id, ago, stock, products)

        for (source, position), returned_lines, hours, reason, note in RETURNS[key]:
            order = SalesOrder.objects.get(org_id=org_id, id=made[source][position])
            ids = {line.product_id: line.id for line in OrderLine.objects.filter(org_id=org_id, order=order)}
            requested = [(ids[products[normalize_sku(sku)].id], quantity) for sku, quantity in returned_lines]
            with clock(ago(hours)):
                sales_services.return_order(org_id, stock, order.id, order.version, reason, note, requested)

    def build_purchasing(self, key, org_id, ago, stock, products):
        """공급처를 만들고 발주를 실제 서비스로 쌓는다(DEMO_SUPPLIERS, PURCHASE_ORDERS). 작성, 확정, 취소는 입고 담당(stock) 계정이 한다."""
        suppliers = {}
        for name, contact_name, contact_memo, is_active in DEMO_SUPPLIERS[key]:
            suppliers[name] = Supplier.objects.create(
                org_id=org_id, name=name, contact_name=contact_name, contact_memo=contact_memo, is_active=is_active
            )
        for status, supplier_name, lines, created, ordered, cancelled, receipts in PURCHASE_ORDERS[key]:
            requested = [(products[normalize_sku(sku)].id, quantity, DEMO_PRICES[sku][1]) for sku, quantity in lines]
            with clock(ago(created)):
                purchase_order = purchasing_services.create_purchase_order(
                    org_id, stock, suppliers[supplier_name].id, requested
                )
            if status == PurchaseOrderStatus.DRAFT:
                continue
            with clock(ago(ordered)):
                purchase_order = purchasing_services.submit_purchase_order(org_id, stock, purchase_order.id, purchase_order.version)
            if status == PurchaseOrderStatus.PENDING_APPROVAL:
                # 서버가 합계를 기준 금액과 견줘 보낸다. 시나리오의 합계가 기준을 넘지 않으면 바로 확정돼 버리므로 여기서 잡는다.
                assert purchase_order.status == PurchaseOrderStatus.PENDING_APPROVAL, purchase_order.po_no
                continue
            if status == PurchaseOrderStatus.CANCELLED:
                with clock(ago(cancelled)):
                    purchasing_services.cancel_purchase_order(org_id, stock, purchase_order.id, purchase_order.version, None)
            for sku, quantity, hours in receipts:
                product = products[normalize_sku(sku)]
                line = PurchaseOrderLine.objects.get(org_id=org_id, purchase_order=purchase_order, product=product)
                # 단가를 비워 발주 품목 단가(DEMO_PRICES의 기본 매입가)를 쓴다. 발주 상태는 서비스가 바꾼다.
                with clock(ago(hours)):
                    inventory_services.receive(org_id, stock, product.id, quantity, None, purchase_order_line_id=line.id)

    def build_history(self, key, org_id, now, stock, sales, products, customers):
        """지난 90일의 입고와 출고를 시각 순서로 만든다(history_plan). 입고는 stock 계정, 작성과 확정은 sales, 출고는 stock이 한다."""
        active = [name for name, _, _, is_active in DEMO_CUSTOMERS[key] if is_active]
        skus = [sku for sku, _ in DEMO_PRODUCTS[key]]
        orders = {}
        for hours, _, kind, payload in history_plan(key, active, skus):
            with clock(now - datetime.timedelta(hours=hours)):
                if kind == "receipt":
                    sku, quantity, cost = payload
                    inventory_services.receive(org_id, stock, products[normalize_sku(sku)].id, quantity, cost)
                elif kind == "create":
                    ticket, lines, customer_name = payload
                    orders[ticket] = sales_services.create_order(
                        org_id,
                        [(products[normalize_sku(sku)].id, quantity, price) for sku, quantity, price in lines],
                        customers[customer_name].id if customer_name else None,
                    )
                elif kind == "confirm":
                    order = orders[payload]
                    orders[payload] = sales_services.confirm_order(org_id, sales, order.id, order.version)
                else:
                    order = orders[payload]
                    orders[payload] = sales_services.ship_order(org_id, stock, order.id, order.version)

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
        suppliers = ", ".join(
            f"{key} {Supplier.objects.filter(org_id=org_id).count()}" for key, (org_id, _) in DEMO_ORGANIZATIONS.items()
        )
        purchase_orders = ", ".join(
            f"{key} {PurchaseOrder.objects.filter(org_id=org_id).count()}" for key, (org_id, _) in DEMO_ORGANIZATIONS.items()
        )
        self.stdout.write(f"Suppliers: {suppliers}. Purchase orders: {purchase_orders}.")
        self.stdout.write(f"Demo sessions deleted: {sessions}.")
