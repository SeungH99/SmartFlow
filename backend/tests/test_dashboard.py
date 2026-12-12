"""1.0 기능 6 대시보드 검증(GET dashboard/?period=30|90): 기간 경계(Asia/Seoul 자정), 13구간, 금액 집계와 excluded, 직전 기간 비교,
상위 5, 할 일 영역, 역할별 응답(WAREHOUSE는 금액 키를 서버가 뺀다), 조직 격리, 영역 격리, 쿼리 수.

날짜 경계는 서버 시간대(UTC)와 무관하게 한국 날짜다. 시각은 고정한 현재(NOW)에 상대적이라 실행 시각과 무관하다.
"""

import datetime
import json

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from catalog.models import Product
from inventory.models import MovementType, Receipt, StockBalance, StockMovement
from order_helpers import direct_receipt_no, make_order
from organizations.models import Membership, Organization, Role, User

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    fast_password_hashing,
    login,
    seeded,
)

pytestmark = pytest.mark.django_db

URL_A = f"/api/v1/organizations/{ORG_A_ID}/dashboard/"
URL_B = f"/api/v1/organizations/{ORG_B_ID}/dashboard/"
UTC = datetime.timezone.utc
# 2026-12-10 12:00 KST. 한국 날짜 오늘은 12-10이고 30일 구간은 11-11 ~ 12-10, 90일 구간은 09-12 ~ 12-10이다.
NOW = datetime.datetime(2026, 12, 10, 3, 0, 0, tzinfo=UTC)
TWL, MUG, PLW, BSK, PLT = "TWL-4080-GY", "MUG-350-CR", "PLW-5070-BG", "BSK-RTN-M", "PLT-26-WH"
MONEY_KEYS = {"revenue", "purchases", "excluded"}


@pytest.fixture(autouse=True)
def fixed_now(monkeypatch):
    monkeypatch.setattr("dashboard.services.current_time", lambda: NOW)


@pytest.fixture
def get(browser, seeded):
    def read(username, url=URL_A, **params):
        assert login(browser, username).status_code == 200
        return browser.get(url, params)

    return read


def kst(year, month, day, hour=12, minute=0, second=0):
    """한국 시각을 UTC 시각으로."""
    return datetime.datetime(year, month, day, hour, minute, second, tzinfo=datetime.timezone(datetime.timedelta(hours=9))).astimezone(UTC)


def ship(sku, quantity, price, at, org_id=ORG_A_ID, **kwargs):
    """at 시각에 출고된 주문(SHIPPED) 한 건. 출고 이동(SHIP)의 시각이 at이다."""
    return make_order(org_id, [(sku, quantity, price)], status="SHIPPED", created_at=at - datetime.timedelta(minutes=20), **kwargs)


def receive(sku, quantity, unit_cost, at, org_id=ORG_A_ID):
    product = Product.objects.get(org_id=org_id, sku=sku)
    user = User.objects.get(username="admin-a" if org_id == ORG_A_ID else "admin-b")
    receipt = Receipt.objects.create(
        org_id=org_id,
        receipt_no=direct_receipt_no(org_id, at),
        product=product,
        quantity=quantity,
        received_by_user=user,
        received_at=at,
        unit_cost=unit_cost,
    )
    StockMovement.objects.create(
        org_id=org_id,
        product=product,
        type=MovementType.RECEIPT,
        on_hand_delta=quantity,
        reserved_delta=0,
        actor_user=user,
        occurred_at=at,
        receipt=receipt,
    )
    return receipt


def walk(value):
    """JSON 값 안의 모든 키."""
    if isinstance(value, dict):
        for key, inner in value.items():
            yield key
            yield from walk(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from walk(inner)


def bucket_of(body, day):
    return next(b for b in body["trend"]["buckets"] if b["start"] <= day <= b["end"])


# ---------- period ----------


def test_period_missing_means_30_and_30_90_are_accepted(get):
    assert get("admin-a").json()["period"] == 30
    assert get("admin-a", period="30").json()["period"] == 30
    body = get("admin-a", period="90").json()
    assert body["period"] == 90
    assert body["trend"]["granularity"] == "week"


@pytest.mark.parametrize("value", ["7", "", "abc", "030", "30 ", "-30", "30.0", "9000"])
def test_any_other_period_is_400(get, value, evidence):
    response = get("admin-a", period=value)
    assert response.status_code == 400
    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "/period"
    if value == "7":
        evidence("A18", "대시보드 period가 30·90이 아니면 400 INVALID_INPUT", (400, "INVALID_INPUT"), (response.status_code, problem["code"]))


# ---------- 날짜 경계(Asia/Seoul) ----------


def test_kst_midnight_splits_two_shipments_seconds_apart_into_two_days(get, evidence):
    # 12-09 23:59:59 KST와 12-10 00:00:00 KST. UTC로는 둘 다 12-09다(14:59:59Z, 15:00:00Z). UTC로 자르면 같은 날이 된다.
    ship(TWL, 10, 1000, datetime.datetime(2026, 12, 9, 14, 59, 59, tzinfo=UTC))
    ship(TWL, 20, 1000, datetime.datetime(2026, 12, 9, 15, 0, 0, tzinfo=UTC))

    body = get("admin-a").json()

    day9, day10 = bucket_of(body, "2026-12-09"), bucket_of(body, "2026-12-10")
    assert (day9["start"], day9["end"], day9["revenue"]) == ("2026-12-09", "2026-12-09", 10_000)
    assert (day10["start"], day10["end"], day10["revenue"]) == ("2026-12-10", "2026-12-10", 20_000)
    evidence("A18", "KST 자정 앞(14:59:59Z)과 뒤(15:00:00Z) 출고는 다른 날 구간이다", (10_000, 20_000), (day9["revenue"], day10["revenue"]))


def test_period_starts_at_kst_midnight_of_the_first_day(get):
    ship(TWL, 5, 1000, datetime.datetime(2026, 11, 10, 14, 59, 59, tzinfo=UTC))  # 11-10 23:59:59 KST: 구간 밖(직전 기간)
    ship(TWL, 7, 1000, datetime.datetime(2026, 11, 10, 15, 0, 0, tzinfo=UTC))  # 11-11 00:00:00 KST: 첫 날

    body = get("admin-a").json()

    assert body["range"] == {"start": "2026-11-11", "end": "2026-12-10"}
    assert body["trend"]["buckets"][0]["start"] == "2026-11-11"
    assert body["trend"]["buckets"][0]["revenue"] == 7000
    assert body["metrics"]["revenue"] == {"value": 7000, "previous": 5000, "change_percent": 40, "previous_incomplete": False}


def test_the_period_ends_with_today_and_a_later_movement_is_not_counted(get):
    ship(TWL, 5, 1000, datetime.datetime(2026, 12, 10, 14, 59, 59, tzinfo=UTC))  # 오늘 23:59:59 KST
    ship(TWL, 9, 1000, datetime.datetime(2026, 12, 10, 15, 0, 0, tzinfo=UTC))  # 내일 00:00 KST (미래)

    body = get("admin-a").json()

    assert body["metrics"]["revenue"]["value"] == 5000
    assert body["trend"]["buckets"][-1]["end"] == "2026-12-10"


# ---------- 구간 ----------


def test_30_days_has_30_day_buckets_and_empty_days_are_zero(get):
    body = get("admin-a", period="30").json()

    buckets = body["trend"]["buckets"]
    assert body["trend"]["granularity"] == "day"
    assert len(buckets) == 30
    assert all(b["start"] == b["end"] for b in buckets)
    assert (buckets[0]["start"], buckets[-1]["start"]) == ("2026-11-11", "2026-12-10")
    assert all(b["revenue"] == 0 and b["purchases"] == 0 for b in buckets)


def test_90_days_has_13_buckets_and_the_first_covers_6_days(get, evidence):
    body = get("admin-a", period="90").json()

    buckets = body["trend"]["buckets"]
    assert len(buckets) == 13
    assert (buckets[0]["start"], buckets[0]["end"]) == ("2026-09-12", "2026-09-17")
    assert (buckets[1]["start"], buckets[1]["end"]) == ("2026-09-18", "2026-09-24")
    assert (buckets[-1]["start"], buckets[-1]["end"]) == ("2026-12-04", "2026-12-10")
    spans = [(datetime.date.fromisoformat(b["end"]) - datetime.date.fromisoformat(b["start"])).days + 1 for b in buckets]
    assert spans == [6] + [7] * 12
    assert body["range"] == {"start": "2026-09-12", "end": "2026-12-10"}
    evidence("A18", "90일 추세는 13구간이고 첫 구간은 6일이다", (13, 6), (len(buckets), spans[0]))


def test_weekly_bucket_sums_the_days_inside_it(get):
    ship(TWL, 1, 1000, kst(2026, 12, 4))
    ship(TWL, 2, 1000, kst(2026, 12, 10, 8))
    ship(TWL, 4, 1000, kst(2026, 12, 3, 23, 59, 59))  # 앞 구간 마지막 날

    buckets = get("admin-a", period="90").json()["trend"]["buckets"]

    assert buckets[-1]["revenue"] == 3000
    assert buckets[-2]["revenue"] == 4000


# ---------- 금액 집계 ----------


def test_revenue_and_purchases_use_the_saved_prices_of_the_ledger(get, evidence):
    ship(TWL, 10, 8900, kst(2026, 12, 8))
    ship(MUG, 3, 7500, kst(2026, 12, 8, 18))
    receive(PLT, 20, 4000, kst(2026, 12, 8, 9))
    receive(PLT, 5, 4200, kst(2026, 12, 9))

    body = get("admin-a").json()

    assert body["metrics"]["revenue"]["value"] == 10 * 8900 + 3 * 7500
    assert body["metrics"]["purchases"]["value"] == 20 * 4000 + 5 * 4200
    assert body["metrics"]["shipped_orders"]["value"] == 2
    day = bucket_of(body, "2026-12-08")
    assert (day["revenue"], day["purchases"]) == (111_500, 80_000)
    evidence("A18", "매출은 SHIP 이동 수량 x 저장된 판매 단가의 합이다", 111_500, body["metrics"]["revenue"]["value"])


def test_cancelled_and_only_confirmed_orders_are_not_revenue(get):
    make_order(ORG_A_ID, [(TWL, 10, 1000)], status="CANCELLED", created_at=kst(2026, 12, 8))
    make_order(ORG_A_ID, [(MUG, 10, 1000)], status="CONFIRMED", created_at=kst(2026, 12, 8))

    body = get("admin-a").json()

    assert body["metrics"]["revenue"]["value"] == 0
    assert body["metrics"]["shipped_orders"]["value"] == 0


def test_rows_without_a_saved_price_are_left_out_and_counted(get, evidence):
    ship(TWL, 10, 1000, kst(2026, 12, 8))
    ship(MUG, 4, None, kst(2026, 12, 8, 13))  # 단가 없는 과거 출고
    ship(PLW, 6, None, kst(2026, 12, 9))
    receive(PLT, 10, 500, kst(2026, 12, 8))
    receive(BSK, 3, None, kst(2026, 12, 9))  # 단가 없는 과거 입고

    body = get("admin-a").json()

    assert body["metrics"]["revenue"]["value"] == 10_000
    assert body["metrics"]["purchases"]["value"] == 5000
    assert body["excluded"] == {"shipped": 2, "received": 1}
    # 단가 없는 출고도 출고 주문 수에는 들어간다(수량 사실이다). 금액만 뺀다.
    assert body["metrics"]["shipped_orders"]["value"] == 3
    evidence("A18", "단가가 없는 출고·입고는 합계에서 빼고 excluded로 센다", {"shipped": 2, "received": 1}, body["excluded"])


def test_excluded_counts_only_the_current_period(get):
    ship(TWL, 1, None, kst(2026, 10, 1))  # 30일 구간 밖
    assert get("admin-a", period="30").json()["excluded"] == {"shipped": 0, "received": 0}
    assert get("admin-a", period="90").json()["excluded"] == {"shipped": 1, "received": 0}


def test_total_matches_the_order_detail_total(get, browser):
    order = ship(TWL, 12, 8900, kst(2026, 12, 8))
    body = get("admin-a").json()

    detail = browser.get(f"/api/v1/organizations/{ORG_A_ID}/orders/{order.id}/").json()

    assert body["metrics"]["revenue"]["value"] == detail["order_total"]


def test_big_amounts_are_exact_integers(get):
    ship(TWL, 1_000_000, 100_000_000, kst(2026, 12, 8))  # 10^14

    assert get("admin-a").json()["metrics"]["revenue"]["value"] == 100_000_000_000_000


# ---------- 직전 기간 비교 ----------


def test_previous_period_values_and_percent(get):
    ship(TWL, 10, 1000, kst(2026, 12, 8))  # 현재 10,000
    ship(TWL, 8, 1000, kst(2026, 10, 20))  # 직전 30일(10-12 ~ 11-10) 8,000
    receive(PLT, 10, 500, kst(2026, 12, 8))  # 현재 매입 5,000, 직전 0

    metrics = get("admin-a").json()["metrics"]

    assert metrics["revenue"] == {"value": 10_000, "previous": 8_000, "change_percent": 25, "previous_incomplete": False}
    assert metrics["purchases"] == {"value": 5000, "previous": 0, "change_percent": None, "previous_incomplete": False}
    assert metrics["shipped_orders"] == {"value": 1, "previous": 1, "change_percent": 0}


def test_a_previous_period_with_unpriced_rows_has_no_percent_but_says_why(get, evidence):
    ship(TWL, 10, 1000, kst(2026, 12, 8))  # 현재 10,000
    ship(TWL, 8, 1000, kst(2026, 10, 20))  # 직전 8,000
    ship(MUG, 5, None, kst(2026, 10, 21))  # 직전 기간에 단가 없는 출고(단가 도입 직전의 이력)
    receive(PLT, 10, 500, kst(2026, 12, 8))  # 현재 매입 5,000
    receive(PLT, 4, 500, kst(2026, 10, 20))  # 직전 매입 2,000, 단가 없는 입고는 없다

    body = get("admin-a").json()

    # 직전 합계는 8,000이지만 단가 없는 출고가 빠져 있어 퍼센트(25%)는 거짓이다: 퍼센트를 보내지 않고 이유를 알린다.
    assert body["metrics"]["revenue"] == {"value": 10_000, "previous": 8_000, "change_percent": None, "previous_incomplete": True}
    # 매입은 직전 입고에 단가 없는 행이 없으니 그대로 비교한다. 출고 주문 수는 단가와 무관하다.
    assert body["metrics"]["purchases"] == {"value": 5000, "previous": 2000, "change_percent": 150, "previous_incomplete": False}
    assert body["metrics"]["shipped_orders"] == {"value": 1, "previous": 2, "change_percent": -50}
    # excluded는 현재 기간의 건수 그대로다.
    assert body["excluded"] == {"shipped": 0, "received": 0}
    evidence("A18", "직전 기간에 단가 없는 출고가 있으면 매출 비교 퍼센트는 null이고 previous_incomplete가 참이다", (None, True), (body["metrics"]["revenue"]["change_percent"], body["metrics"]["revenue"]["previous_incomplete"]))


def test_unpriced_receipts_in_the_previous_period_hold_back_only_the_purchase_percent(get):
    ship(TWL, 10, 1000, kst(2026, 12, 8))
    ship(TWL, 5, 1000, kst(2026, 10, 20))
    receive(PLT, 10, 500, kst(2026, 12, 8))
    receive(BSK, 3, None, kst(2026, 10, 20))

    metrics = get("admin-a").json()["metrics"]

    assert metrics["revenue"]["previous_incomplete"] is False and metrics["revenue"]["change_percent"] == 100
    assert metrics["purchases"]["previous_incomplete"] is True and metrics["purchases"]["change_percent"] is None


def test_warehouse_metrics_have_no_previous_incomplete_flag(get):
    ship(TWL, 5, None, kst(2026, 10, 20))

    metrics = get("warehouse-a").json()["metrics"]

    assert set(metrics["shipped_quantity"]) == {"value", "previous", "change_percent"}


def test_percent_is_negative_for_a_decrease_and_rounded(get):
    ship(TWL, 1, 3000, kst(2026, 12, 8))
    ship(TWL, 1, 4500, kst(2026, 10, 20))  # 3000 / 4500 = -33.33%

    assert get("admin-a").json()["metrics"]["revenue"]["change_percent"] == -33


# ---------- 상위 5 ----------


def test_top_products_are_ranked_by_revenue_and_limited_to_five(get):
    ship(TWL, 10, 1000, kst(2026, 12, 8))  # 10,000
    ship(MUG, 5, 3000, kst(2026, 12, 8))  # 15,000
    ship(PLW, 1, 9000, kst(2026, 12, 8))  # 9,000
    ship(BSK, 2, 2000, kst(2026, 12, 8))  # 4,000
    ship(PLT, 1, 1000, kst(2026, 12, 8))  # 1,000
    ship("RUG-120-NV", 1, 500, kst(2026, 12, 8))  # 500, 6번째
    ship(MUG, 1, 3000, kst(2026, 12, 9))  # 같은 상품은 합산: 18,000

    rows = get("admin-a").json()["top_products"]

    assert [(r["sku"], r["revenue"]) for r in rows] == [(MUG, 18_000), (TWL, 10_000), (PLW, 9_000), (BSK, 4_000), (PLT, 1_000)]
    assert set(rows[0]) == {"product_id", "sku", "name", "revenue"}


def test_top_products_ignore_other_periods_and_unpriced_rows(get):
    ship(TWL, 10, 1000, kst(2026, 9, 20))  # 30일 밖
    ship(MUG, 10, None, kst(2026, 12, 8))

    assert get("admin-a", period="30").json()["top_products"] == []
    assert [r["sku"] for r in get("admin-a", period="90").json()["top_products"]] == [TWL]


def test_revenue_of_a_partial_shipment_is_the_shipped_quantity_at_the_ship_time_and_the_order_counts_once(get):
    """2.0 I-4(6절 위험·경합): 출고한 만큼의 SHIP 이동 시각에 금액이 잡히고 출고 주문 수는 SHIP이 있는 서로 다른 주문이다. 종결 주문의 나간 몫도 같다."""
    make_order(ORG_A_ID, [(TWL, 4, 1000)], status="PARTIALLY_SHIPPED", shipped={TWL: 3}, created_at=kst(2026, 12, 8) - datetime.timedelta(minutes=20))
    make_order(ORG_A_ID, [(MUG, 5, 2000)], status="CLOSED", shipped={MUG: 2}, created_at=kst(2026, 12, 9) - datetime.timedelta(minutes=20))
    make_order(ORG_A_ID, [(PLW, 5, 500)], status="CONFIRMED", created_at=kst(2026, 12, 9))

    metrics = get("admin-a").json()["metrics"]

    assert metrics["revenue"]["value"] == 3 * 1000 + 2 * 2000
    assert metrics["shipped_orders"]["value"] == 2


# ---------- 역할 ----------


@pytest.mark.parametrize("username", ["admin-a", "sales-a"])
def test_admin_and_sales_get_money_and_no_quantity_keys(get, username):
    ship(TWL, 10, 1000, kst(2026, 12, 8))
    receive(PLT, 10, 500, kst(2026, 12, 8))

    body = get(username).json()

    assert set(body["metrics"]) == {"revenue", "purchases", "shipped_orders"}
    assert set(body["trend"]["buckets"][0]) == {"start", "end", "revenue", "purchases"}
    assert "excluded" in body and "revenue" in body["top_products"][0]


def test_warehouse_response_has_no_money_key_anywhere(get, evidence):
    ship(TWL, 10, 1000, kst(2026, 12, 8))
    ship(MUG, 4, None, kst(2026, 12, 8))
    receive(PLT, 10, 500, kst(2026, 12, 8))

    response = get("warehouse-a", period="90")
    body = response.json()

    keys = set(walk(body))
    assert not keys & MONEY_KEYS
    assert not [key for key in keys if any(word in key for word in ("price", "cost", "amount", "revenue", "purchase", "excluded"))]
    assert "excluded" not in body
    assert set(body["metrics"]) == {"shipped_quantity", "received_quantity", "shipped_orders"}
    assert body["metrics"]["shipped_quantity"]["value"] == 14
    assert body["metrics"]["received_quantity"]["value"] == 10
    assert set(body["trend"]["buckets"][0]) == {"start", "end", "shipped_quantity", "received_quantity"}
    assert {(r["sku"], r["shipped_quantity"]) for r in body["top_products"]} == {(TWL, 10), (MUG, 4)}
    evidence("A18", "WAREHOUSE 응답에는 금액 키가 없다(서버가 뺀다)", [], sorted(keys & MONEY_KEYS))
    # 단가 값(1000, 500)이 본문 어디에도 숫자로 나오지 않는다.
    numbers = {value for value in json.loads(response.content.decode()).values() if isinstance(value, int)}
    assert not {1000, 500} & numbers
    assert '1000' not in response.content.decode() and ': 500,' not in response.content.decode()


def test_areas_by_role(get):
    make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")
    make_order(ORG_A_ID, [(MUG, 1)], status="DRAFT")

    admin = get("admin-a").json()["areas"]
    sales = get("sales-a").json()["areas"]
    warehouse = get("warehouse-a").json()["areas"]

    assert set(admin) == {"awaiting_ship", "low_stock", "out_of_stock", "drafts"}
    assert set(sales) == {"low_stock", "out_of_stock", "drafts"}
    assert set(warehouse) == {"awaiting_ship", "low_stock", "out_of_stock"}


def test_auth_and_membership_rules(browser, seeded):
    assert_problem(browser.get(URL_A), 403, "AUTH_REQUIRED")
    assert login(browser, "admin-b").status_code == 200
    assert browser.get(URL_A).status_code == 404  # 다른 조직의 존재를 알리지 않는다
    assert browser.get(URL_B).status_code == 200
    assert browser.post(URL_B, {}, content_type="application/json").status_code in (403, 405)


# ---------- 조직 격리 ----------


def test_other_organizations_activity_never_mixes_in(get, evidence):
    ship(TWL, 10, 1000, kst(2026, 12, 8), org_id=ORG_B_ID)
    receive("CUP-200-WH", 10, 500, kst(2026, 12, 8), org_id=ORG_B_ID)
    ship(MUG, 1, 2000, kst(2026, 12, 8))
    make_order(ORG_B_ID, [("CUP-200-WH", 1)], status="CONFIRMED")

    body = get("admin-a").json()

    assert body["metrics"]["revenue"]["value"] == 2000
    assert body["metrics"]["purchases"]["value"] == 0
    assert [r["sku"] for r in body["top_products"]] == [MUG]
    assert body["areas"]["awaiting_ship"]["count"] == 0
    other = get("admin-b", url=URL_B).json()
    assert other["metrics"]["revenue"]["value"] == 10_000
    evidence("A18", "다른 조직의 거래는 대시보드 집계에 섞이지 않는다", (2000, 10_000), (body["metrics"]["revenue"]["value"], other["metrics"]["revenue"]["value"]))


# ---------- 빈 조직 ----------


def test_an_organization_without_products_says_so_and_sends_no_analytics(browser, seeded):
    empty = Organization.objects.create(name="빈 조직(가상)")
    Membership.objects.create(org=empty, user=User.objects.get(username="admin-a"), role=Role.ADMIN)
    assert login(browser, "admin-a").status_code == 200

    body = browser.get(f"/api/v1/organizations/{empty.id}/dashboard/").json()

    assert body["has_products"] is False
    assert body["period"] == 30
    for key in ("metrics", "trend", "top_products", "areas", "excluded"):
        assert key not in body


def test_a_period_without_trades_is_all_zero_not_missing(get):
    body = get("admin-a").json()

    assert body["has_products"] is True
    assert body["metrics"]["revenue"] == {"value": 0, "previous": 0, "change_percent": None, "previous_incomplete": False}
    assert body["metrics"]["shipped_orders"] == {"value": 0, "previous": 0, "change_percent": None}
    assert body["top_products"] == []
    assert body["excluded"] == {"shipped": 0, "received": 0}


# ---------- 할 일 영역 ----------


def test_awaiting_ship_is_oldest_confirmation_first_with_count_and_five_rows(get):
    orders = [make_order(ORG_A_ID, [(TWL, 1 + n), (MUG, 2)], status="CONFIRMED", created_at=kst(2026, 12, 1 + n)) for n in range(7)]

    area = get("warehouse-a").json()["areas"]["awaiting_ship"]

    assert area["count"] == 7
    assert [row["id"] for row in area["rows"]] == [str(o.id) for o in orders[:5]]
    row = area["rows"][0]
    assert set(row) == {"id", "order_no", "status", "line_count", "first_product_name", "total_quantity", "confirmed_at"}
    assert (row["status"], row["line_count"], row["total_quantity"]) == ("CONFIRMED", 2, 3)
    assert row["confirmed_at"].endswith("Z")


def test_awaiting_ship_counts_partially_shipped_orders_with_their_status_and_leaves_closed_ones_out(get):
    """2.0 I-4(E2-12): 출고 대기는 CONFIRMED와 PARTIALLY_SHIPPED(남은 수량이 있다)를 확정이 오래된 순으로 센다. 행의 status가 둘을 가른다."""
    oldest = make_order(ORG_A_ID, [(TWL, 4)], status="PARTIALLY_SHIPPED", shipped={TWL: 1}, created_at=kst(2026, 12, 1))
    middle = make_order(ORG_A_ID, [(MUG, 2)], status="CONFIRMED", created_at=kst(2026, 12, 2))
    newest = make_order(ORG_A_ID, [(PLW, 5), (BSK, 1)], status="PARTIALLY_SHIPPED", shipped={PLW: 2}, created_at=kst(2026, 12, 3))
    make_order(ORG_A_ID, [(BSK, 3)], status="CLOSED", shipped={BSK: 1}, created_at=kst(2026, 12, 1))
    make_order(ORG_A_ID, [(PLW, 1)], status="SHIPPED", created_at=kst(2026, 12, 1))
    make_order(ORG_A_ID, [(TWL, 1)], status="CANCELLED", created_at=kst(2026, 12, 1))
    make_order(ORG_A_ID, [(TWL, 1)], status="DRAFT", created_at=kst(2026, 12, 1))

    for username in ("warehouse-a", "admin-a"):
        area = get(username).json()["areas"]["awaiting_ship"]
        assert area["count"] == 3
        assert [(row["id"], row["status"]) for row in area["rows"]] == [
            (str(oldest.id), "PARTIALLY_SHIPPED"),
            (str(middle.id), "CONFIRMED"),
            (str(newest.id), "PARTIALLY_SHIPPED"),
        ]
        # 행의 총 수량은 주문한 수량이다(남은 수량이 아니다).
        assert [row["total_quantity"] for row in area["rows"]] == [4, 2, 6]
    assert "awaiting_ship" not in get("sales-a").json()["areas"]


def test_drafts_are_latest_change_first_and_cancelled_shipped_are_not_listed(get):
    old = make_order(ORG_A_ID, [(TWL, 1)], status="DRAFT", updated_at=kst(2026, 12, 1))
    new = make_order(ORG_A_ID, [(MUG, 1)], status="DRAFT", updated_at=kst(2026, 12, 5))
    make_order(ORG_A_ID, [(PLW, 1)], status="CANCELLED")
    make_order(ORG_A_ID, [(BSK, 1)], status="SHIPPED")

    area = get("sales-a").json()["areas"]["drafts"]

    assert area["count"] == 2
    assert [row["id"] for row in area["rows"]] == [str(new.id), str(old.id)]
    assert set(area["rows"][0]) == {"id", "order_no", "line_count", "first_product_name", "total_quantity", "updated_at"}


def test_out_of_stock_is_the_most_recently_zeroed_first_and_skips_inactive_products(get):
    StockBalance.objects.filter(org_id=ORG_A_ID).update(on_hand=10, reserved=0)
    balances = {sku: StockBalance.objects.get(org_id=ORG_A_ID, product__sku=sku) for sku in (TWL, MUG, PLW, "RUG-120-NV")}
    for sku, (on_hand, reserved) in {TWL: (5, 5), MUG: (5, 5), PLW: (9, 3), "RUG-120-NV": (0, 0)}.items():
        StockBalance.objects.filter(pk=balances[sku].pk).update(on_hand=on_hand, reserved=reserved, updated_at=kst(2026, 12, 2 if sku == TWL else 6))
    Product.objects.filter(org_id=ORG_A_ID, sku="RUG-120-NV").update(is_active=False)

    area = get("sales-a").json()["areas"]["out_of_stock"]

    skus = [row["product"]["sku"] for row in area["rows"]]
    assert skus[:2] == [MUG, TWL]
    assert PLW not in skus and "RUG-120-NV" not in skus
    assert set(area["rows"][0]) == {"product", "updated_at"}
    assert set(area["rows"][0]["product"]) == {"id", "sku", "name"}
    assert area["count"] == len(area["rows"])


def test_areas_are_the_same_for_both_periods(get):
    make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")
    assert get("admin-a", period="30").json()["areas"] == get("admin-a", period="90").json()["areas"]


# ---------- 영역 격리 ----------


def test_one_failing_section_is_reported_and_the_others_stay(get, monkeypatch, evidence):
    ship(TWL, 1, 1000, kst(2026, 12, 8))

    def boom(*args, **kwargs):
        raise RuntimeError("집계 실패(시험)")

    monkeypatch.setattr("dashboard.services.top_products", boom)

    response = get("admin-a")

    assert response.status_code == 200
    body = response.json()
    assert body["top_products"] is None
    problem = body["unavailable"]["top_products"]
    assert problem["code"] == "DASHBOARD_UNAVAILABLE" and problem["status"] == 503
    assert problem["request_id"] == response.headers["X-Request-ID"]
    assert body["metrics"]["revenue"]["value"] == 1000
    assert body["areas"]["out_of_stock"]["count"] >= 0
    evidence("A18", "집계 한 영역이 실패해도 나머지는 그대로 오고 실패한 영역만 unavailable로 알린다", ("DASHBOARD_UNAVAILABLE", True), (problem["code"], body["metrics"]["revenue"]["value"] == 1000))


def test_no_section_failure_means_no_unavailable_key(get):
    assert "unavailable" not in get("admin-a").json()


# ---------- 쿼리 수 ----------


def test_query_count_does_not_grow_with_the_data(browser, seeded):
    assert login(browser, "admin-a").status_code == 200
    browser.get(URL_A)  # 세션 준비

    with CaptureQueriesContext(connection) as small:
        assert browser.get(URL_A, {"period": "90"}).status_code == 200

    for n in range(12):
        ship(TWL, 1, 1000, kst(2026, 11, 1 + n))
        receive(PLT, 1, 500, kst(2026, 11, 1 + n))
        make_order(ORG_A_ID, [(MUG, 1), (PLW, 2)], status="CONFIRMED", created_at=kst(2026, 11, 1 + n))
        make_order(ORG_A_ID, [(BSK, 1)], status="DRAFT")

    with CaptureQueriesContext(connection) as large:
        assert browser.get(URL_A, {"period": "90"}).status_code == 200

    assert len(large) == len(small)
    assert len(large) <= 31  # 세션, 사용자, 멤버십, 집계 6곳과 영역 격리용 SAVEPOINT 쌍(27건이었다. 재고 부족 영역이 쿼리 둘과 SAVEPOINT 쌍을 더해 31건이다)
