"""대시보드 집계(1.0 기능 6, 계획 9-3·9-4, Eng Review 2 D7·D9).

GET dashboard/ 한 번이 한 스냅숏(REPEATABLE READ, 읽기 전용)에서 읽는다. 금액은 저장된 단가(OrderLine.unit_price,
Receipt.unit_cost)로만 계산하고, 출고(SHIP 이동), 반품(RETURN 이동)과 입고(RECEIPT 이동)의 이동 시각에 잡는다. 날짜 경계는 서버 TIME_ZONE(UTC)과
무관하게 Asia/Seoul 자정이다. 금액 키는 ADMIN과 SALES의 응답에만 있고 WAREHOUSE의 응답에서는 키째 없다.

2.0 I-5(계획 7-E, E2-12): 매출은 순매출이다(SHIP 금액 - RETURN 금액, 반품 시각에 음수로 차감하므로 지난 기간의 숫자는 바뀌지 않는다).
구간 값은 음수일 수 있고, 직전 기간 값이 0 이하이면 증감 퍼센트를 보내지 않는다. 상위 5는 상품별 순매출이 1 이상인 행이다. 수량 지표(WAREHOUSE)는 물리적
출고 수량(SHIP)을 그대로 두고 반품을 빼지 않는다(작업량 지표). 출고 주문 수는 SHIP 이동이 있는 주문 수라 반품에 영향을 받지 않는다.
"""

import datetime
import logging
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import BigIntegerField, Case, Count, ExpressionWrapper, F, Q, Sum, When
from django.db.models.functions import TruncDate
from django.utils import timezone

from catalog.models import Product
from config.pagination import _consistent_read
from config.serializer_fields import UtcDateTimeField
from inventory.models import MovementType, StockBalance, StockMovement
from organizations.models import Role
from purchasing.models import PurchaseOrder, PurchaseOrderStatus
from purchasing.serializers import annotate_po_summary
from sales.models import OrderStatus, SalesOrder
from sales.serializers import annotate_order_summary

logger = logging.getLogger("smartflow")

# D9: 한국 날짜로 자른다. 조직별 시간대는 두지 않는다.
KST = ZoneInfo("Asia/Seoul")
MONEY_ROLES = (Role.ADMIN, Role.SALES)
# 90일은 13구간이다: 맨 앞 구간이 6일이고 나머지 12구간은 7일이다(오늘에서 거꾸로 7일씩 끊는다).
WEEK_DAYS = 7
AREA_ROWS = 5
TOP_PRODUCTS = 5

_utc = UtcDateTimeField()


def current_time():
    """지금. 시험이 이 함수를 바꿔 시각을 고정한다."""
    return timezone.now()


def kst_midnight(day):
    return datetime.datetime.combine(day, datetime.time.min, tzinfo=KST)


def bucket_ranges(first, today, period):
    """추세 구간 [(시작 날짜, 끝 날짜)]. 날짜는 끝 날짜를 포함한다. 30일은 하루씩, 90일은 주별 13구간이다."""
    if period == 30:
        return [(first + datetime.timedelta(days=n), first + datetime.timedelta(days=n)) for n in range(period)]
    ranges = []
    end = today
    while end >= first:
        start = max(first, end - datetime.timedelta(days=WEEK_DAYS - 1))
        ranges.append((start, end))
        end = start - datetime.timedelta(days=1)
    return ranges[::-1]


def change_percent(value, previous):
    """직전 기간 대비 증감 퍼센트(정수, 반올림은 0에서 먼 쪽). 직전이 0 이하이면 비교할 수 없어 None이다(순매출은 음수가 될 수 있다)."""
    if previous <= 0:
        return None
    quotient = (abs(value - previous) * 200 + previous) // (2 * previous)
    return quotient if value >= previous else -quotient


def metric(value, previous, previous_incomplete=None):
    """KPI 한 칸. previous_incomplete(금액 칸만)가 참이면 직전 기간에 단가 없는 기록이 있어 합계가 모자라므로 비교 퍼센트를 보내지 않는다(None)."""
    body = {"value": value, "previous": previous, "change_percent": None if previous_incomplete else change_percent(value, previous)}
    if previous_incomplete is not None:
        body["previous_incomplete"] = previous_incomplete
    return body


def _amount(sign, left, right):
    return ExpressionWrapper(sign * F(left) * F(right), output_field=BigIntegerField())


def daily_series(org_id, first_previous, today, money):
    """(구간 시작 날짜 앞 직전 기간부터 오늘까지) 날짜별 합계 {(유형, 날짜): (수량, 금액)}.

    수량은 양수다(출고는 -on_hand_delta, 반품은 on_hand_delta). 금액은 money일 때만 구하고(WAREHOUSE는 단가 열을 읽지도 않는다), 단가 없는 행은 합에서 빠진다.
    순매출은 이 합에서 SHIP - RETURN으로 구한다(net_total).
    """
    movements = StockMovement.objects.filter(
        org_id=org_id,
        type__in=[MovementType.SHIP, MovementType.RETURN, MovementType.RECEIPT],
        occurred_at__gte=kst_midnight(first_previous),
        occurred_at__lt=kst_midnight(today + datetime.timedelta(days=1)),
    )
    values = {"quantity": Sum("on_hand_delta")}
    if money:
        values["amount"] = Sum(
            Case(
                When(type=MovementType.SHIP, then=_amount(1, "on_hand_delta", "order_line__unit_price")),
                When(type=MovementType.RETURN, then=_amount(1, "on_hand_delta", "order_line__unit_price")),
                When(type=MovementType.RECEIPT, then=_amount(1, "on_hand_delta", "receipt__unit_cost")),
                output_field=BigIntegerField(),
            )
        )
    rows = movements.annotate(day=TruncDate("occurred_at", tzinfo=KST)).values("type", "day").annotate(**values)
    series = {}
    for row in rows:
        sign = -1 if row["type"] == MovementType.SHIP else 1
        amount = row.get("amount")
        series[(row["type"], row["day"])] = (sign * int(row["quantity"]), None if amount is None else sign * int(amount))
    return series


def total(series, movement_type, start, end, index):
    """series의 [start, end](날짜 포함) 합. index 0은 수량, 1은 금액."""
    return sum(
        (values[index] or 0)
        for (kind, day), values in series.items()
        if kind == movement_type and start <= day <= end
    )


def net_total(series, start, end):
    """[start, end](날짜 포함)의 순매출 금액: SHIP 금액 합 - RETURN 금액 합. 음수일 수 있다."""
    return total(series, MovementType.SHIP, start, end, 1) - total(series, MovementType.RETURN, start, end, 1)


def order_counts(org_id, first_previous, first, today):
    """출고 주문 수(현재, 직전)와 단가 없는 출고 주문 수, 단가 없는 입고 수, 단가 없는 출고분의 반품 건 수(현재와 직전 기간 각각).

    직전 기간의 단가 없는 건수는 비교 퍼센트를 믿을 수 있는지 가리는 데 쓴다(단가 도입 직후에는 직전 기간 대부분이 단가 없음이다).
    """
    boundary = kst_midnight(first)
    current = Q(occurred_at__gte=boundary)
    shipped = Q(type=MovementType.SHIP)
    returned = Q(type=MovementType.RETURN)
    return StockMovement.objects.filter(
        org_id=org_id,
        type__in=[MovementType.SHIP, MovementType.RETURN, MovementType.RECEIPT],
        occurred_at__gte=kst_midnight(first_previous),
        occurred_at__lt=kst_midnight(today + datetime.timedelta(days=1)),
    ).aggregate(
        shipped_current=Count("order_line__order_id", distinct=True, filter=shipped & current),
        shipped_previous=Count("order_line__order_id", distinct=True, filter=shipped & ~current),
        unpriced_shipped=Count(
            "order_line__order_id", distinct=True, filter=shipped & current & Q(order_line__unit_price__isnull=True)
        ),
        unpriced_received=Count(
            "id", filter=Q(type=MovementType.RECEIPT) & current & Q(receipt__unit_cost__isnull=True)
        ),
        unpriced_shipped_previous=Count(
            "order_line__order_id", distinct=True, filter=shipped & ~current & Q(order_line__unit_price__isnull=True)
        ),
        # 단가 없는 출고분의 반품은 금액에서 빠진다. 반품 건(return_record)을 센다.
        unpriced_returned=Count(
            "return_record_id", distinct=True, filter=returned & current & Q(order_line__unit_price__isnull=True)
        ),
        unpriced_returned_previous=Count(
            "return_record_id", distinct=True, filter=returned & ~current & Q(order_line__unit_price__isnull=True)
        ),
        unpriced_received_previous=Count(
            "id", filter=Q(type=MovementType.RECEIPT) & ~current & Q(receipt__unit_cost__isnull=True)
        ),
    )


def metrics_block(series, counts, first_previous, first, today, money):
    previous_end = first - datetime.timedelta(days=1)
    ship, receipt = MovementType.SHIP, MovementType.RECEIPT
    values = {}
    if money:
        values["revenue"] = metric(
            net_total(series, first, today),
            net_total(series, first_previous, previous_end),
            counts["unpriced_shipped_previous"] > 0 or counts["unpriced_returned_previous"] > 0,
        )
        values["purchases"] = metric(
            total(series, receipt, first, today, 1), total(series, receipt, first_previous, previous_end, 1), counts["unpriced_received_previous"] > 0
        )
    else:
        values["shipped_quantity"] = metric(total(series, ship, first, today, 0), total(series, ship, first_previous, previous_end, 0))
        values["received_quantity"] = metric(total(series, receipt, first, today, 0), total(series, receipt, first_previous, previous_end, 0))
    values["shipped_orders"] = metric(counts["shipped_current"], counts["shipped_previous"])
    return values


def trend_block(series, first, today, period, money):
    index = 1 if money else 0
    names = ("revenue", "purchases") if money else ("shipped_quantity", "received_quantity")
    buckets = []
    for start, end in bucket_ranges(first, today, period):
        bucket = {"start": start.isoformat(), "end": end.isoformat()}
        # 금액은 순매출(SHIP - RETURN)이고, 수량(WAREHOUSE)은 물리적 출고 수량 그대로다.
        bucket[names[0]] = net_total(series, start, end) if money else total(series, MovementType.SHIP, start, end, 0)
        bucket[names[1]] = total(series, MovementType.RECEIPT, start, end, index)
        buckets.append(bucket)
    return {"granularity": "day" if period == 30 else "week", "buckets": buckets}


def top_products(org_id, first, today, money):
    """기간의 출고를 상품별로 묶은 상위 5. 금액 순(순매출 = SHIP - RETURN, 1 이상인 행만, 단가 없는 행은 뺀다) 또는 수량 순(WAREHOUSE, SHIP만)."""
    types = [MovementType.SHIP, MovementType.RETURN] if money else [MovementType.SHIP]
    movements = StockMovement.objects.filter(
        org_id=org_id,
        type__in=types,
        occurred_at__gte=kst_midnight(first),
        occurred_at__lt=kst_midnight(today + datetime.timedelta(days=1)),
    )
    if money:
        # SHIP(on_hand_delta < 0)과 RETURN(on_hand_delta > 0) 모두 -delta x 단가가 순매출에 더해지는 값이다(반품은 음수가 된다).
        movements = movements.filter(order_line__unit_price__isnull=False)
        key, expression = "revenue", _amount(-1, "on_hand_delta", "order_line__unit_price")
    else:
        key, expression = "shipped_quantity", -F("on_hand_delta")
    grouped = movements.values("product_id", "product__sku", "product__name").annotate(total=Sum(expression))
    if money:
        grouped = grouped.filter(total__gte=1)
    rows = grouped.order_by("-total", "product__sku")[:TOP_PRODUCTS]
    return [
        {"product_id": str(row["product_id"]), "sku": row["product__sku"], "name": row["product__name"], key: int(row["total"])}
        for row in rows
    ]


def _order_rows(queryset, kind):
    rows = []
    for order in annotate_order_summary(queryset)[:AREA_ROWS]:
        row = {
            "id": str(order.id),
            "order_no": order.order_no,
            "line_count": order.line_count,
            "first_product_name": order.first_product_name,
            "total_quantity": order.total_quantity,
        }
        if kind == "awaiting_ship":
            row["status"] = order.status
            row["confirmed_at"] = _utc.to_representation(order.confirmed_at)
        else:
            row["updated_at"] = _utc.to_representation(order.updated_at)
        rows.append(row)
    return rows


def awaiting_ship(org_id):
    """출고 대기 주문: 확정과 일부 출고(남은 수량이 있다, 2.0 계획 E2-12), 확정이 오래된 순(1-4). 행의 status가 둘을 가른다."""
    orders = SalesOrder.objects.filter(
        org_id=org_id, status__in=(OrderStatus.CONFIRMED, OrderStatus.PARTIALLY_SHIPPED)
    )
    return {"count": orders.count(), "rows": _order_rows(orders.order_by("confirmed_at", "id"), "awaiting_ship")}


def pending_approval(org_id):
    """승인 대기 발주(PENDING_APPROVAL, 2.0 I-8): 요청이 오래된 순. 금액이 있어 ADMIN에게만 보낸다(영역 자체가 ADMIN의 응답에만 있다).

    행: 발주 id와 번호, 공급처 이름, 합계(서버가 Σ 수량 x 단가로 계산), 요청한 사람의 표시 이름, 요청 시각.
    """
    orders = PurchaseOrder.objects.filter(org_id=org_id, status=PurchaseOrderStatus.PENDING_APPROVAL)
    page = annotate_po_summary(orders.select_related("supplier", "submitted_by_user").order_by("submitted_at", "id"))[:AREA_ROWS]
    rows = [
        {
            "id": str(order.id),
            "po_no": order.po_no,
            "supplier_name": order.supplier.name,
            "total_amount": order.total_amount,
            "requested_by": order.submitted_by_user.get_full_name() or order.submitted_by_user.username,
            "submitted_at": _utc.to_representation(order.submitted_at),
        }
        for order in page
    ]
    return {"count": orders.count(), "rows": rows}


def drafts(org_id):
    """초안 주문, 최근 변경 순."""
    orders = SalesOrder.objects.filter(org_id=org_id, status=OrderStatus.DRAFT)
    return {"count": orders.count(), "rows": _order_rows(orders.order_by("-updated_at", "-id"), "drafts")}


def out_of_stock(org_id):
    """판매 가능 0인 사용 중 상품, 잔고 갱신이 최근인 순(1-5). 예약은 실재고를 넘지 못하므로 판매 가능 0은 실재고 = 예약이다."""
    balances = StockBalance.objects.filter(org_id=org_id, product__is_active=True, on_hand=F("reserved"))
    page = balances.select_related("product").order_by("-updated_at", "product_id")[:AREA_ROWS]
    rows = [
        {
            "product": {"id": str(balance.product_id), "sku": balance.product.sku, "name": balance.product.name},
            "updated_at": _utc.to_representation(balance.updated_at),
        }
        for balance in page
    ]
    return {"count": balances.count(), "rows": rows}


def low_stock(org_id):
    """판매 가능이 1 이상이고 안전재고보다 작은 사용 중 상품, 판매 가능이 적은 순(2.0 기능 3).

    판매 가능 0은 위 out_of_stock이 맡아 같은 상품이 두 영역에 뜨지 않는다(3-D). 안전재고 0(사용 안 함)은 판매 가능 >= 1 < 0이 거짓이라 자연히 빠지고,
    safety_stock > 0 조건은 읽는 사람을 위해 둔다. 조직으로 좁힌 조인 쿼리이며 별도 인덱스와 복제 열은 두지 않는다(E2-28, 측정은 README).
    """
    balances = (
        StockBalance.objects.filter(org_id=org_id, product__is_active=True, product__safety_stock__gt=0)
        .alias(available=F("on_hand") - F("reserved"))
        .filter(available__gte=1, available__lt=F("product__safety_stock"))
    )
    page = balances.select_related("product").order_by("available", "product__sku", "product_id")[:AREA_ROWS]
    rows = [
        {
            "product": {"id": str(balance.product_id), "sku": balance.product.sku, "name": balance.product.name},
            "available": balance.on_hand - balance.reserved,
            "safety_stock": balance.product.safety_stock,
        }
        for balance in page
    ]
    return {"count": balances.count(), "rows": rows}


def build_dashboard(org_id, role, period, request_id):
    """응답 본문. 영역 하나가 실패해도(집계 오류) 나머지는 그대로 보내고 실패한 영역만 unavailable로 알린다."""
    now = current_time()
    today = now.astimezone(KST).date()
    first = today - datetime.timedelta(days=period - 1)
    first_previous = first - datetime.timedelta(days=period)
    money = role in MONEY_ROLES

    body = {"as_of": _utc.to_representation(now), "period": period}
    with _consistent_read():
        body["has_products"] = Product.objects.filter(org_id=org_id).exists()
        if not body["has_products"]:
            return body
        body["range"] = {"start": first.isoformat(), "end": today.isoformat()}

        unavailable = {}

        def section(name, build):
            try:
                with transaction.atomic():
                    return build()
            except Exception:
                logger.exception("대시보드 영역 실패 request_id=%s section=%s", request_id, name)
                unavailable[name] = {"code": "DASHBOARD_UNAVAILABLE", "status": 503, "request_id": request_id}
                return None

        cache = {}

        def series():
            if "series" not in cache:
                cache["series"] = daily_series(org_id, first_previous, today, money)
            return cache["series"]

        def counts():
            if "counts" not in cache:
                cache["counts"] = order_counts(org_id, first_previous, first, today)
            return cache["counts"]

        def metrics():
            return metrics_block(series(), counts(), first_previous, first, today, money)

        body["metrics"] = section("metrics", metrics)
        body["trend"] = section("trend", lambda: trend_block(series(), first, today, period, money))
        body["top_products"] = section("top_products", lambda: top_products(org_id, first, today, money))
        if money:
            body["excluded"] = section(
                "excluded",
                lambda: {
                    "shipped": counts()["unpriced_shipped"],
                    "received": counts()["unpriced_received"],
                    "returned": counts()["unpriced_returned"],
                },
            )

        areas = {}
        if role == Role.ADMIN:
            # 승인 대기 발주(2.0 I-8, 계획 X-2 b)는 ADMIN의 응답에만 있다. 화면이 영역 순서를 정한다(ADMIN은 승인 대기가 맨 앞).
            areas["pending_approval"] = section("pending_approval", lambda: pending_approval(org_id))
        if role in (Role.ADMIN, Role.WAREHOUSE):
            areas["awaiting_ship"] = section("awaiting_ship", lambda: awaiting_ship(org_id))
        # 영역 순서는 화면(S09)이 역할별로 정한다. 재고 부족은 모든 역할이 본다(2.0 기능 3).
        areas["low_stock"] = section("low_stock", lambda: low_stock(org_id))
        areas["out_of_stock"] = section("out_of_stock", lambda: out_of_stock(org_id))
        if role in MONEY_ROLES:
            areas["drafts"] = section("drafts", lambda: drafts(org_id))
        body["areas"] = areas
        if unavailable:
            body["unavailable"] = unavailable
    return body
