"""키셋(cursor) 페이지네이션 계약 검증: products, stock-balances, stock-movements, orders 네 목록.

요청은 선택 cursor와 page_size, 응답은 count, next_cursor, previous_cursor, results다(2026-12-09 사용자 결정).
같은 검증을 네 목록에 돌리려고 목록마다 어댑터(행 만들기, 기대 순서, 맨 앞과 맨 뒤에 행 끼우기)를 둔다.
"""

import base64
import datetime
import json
import uuid

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from catalog.models import Product
from inventory.models import StockBalance, StockMovement
from order_helpers import T_ORDER, make_order
from sales.models import OrderLine, SalesOrder

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    fast_password_hashing,
    seeded,
)
from test_read_api import BASE_A, BASE_B, T0, make_receipt, set_balance, sign_in

pytestmark = pytest.mark.django_db

TWL = "TWL-4080-GY"
SIZE = 3


def minutes(n):
    return T_ORDER + datetime.timedelta(minutes=n)


def forge(payload):
    """우리 형식처럼 보이는 cursor를 직접 만든다(변조 시험용)."""
    text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False) if not isinstance(payload, str) else payload
    # surrogatepass: 짝 없는 서로게이트도 바이트로 만들어 서버가 UTF-8 해석에서 거절하는지 본다.
    return base64.urlsafe_b64encode(text.encode("utf-8", "surrogatepass")).decode().rstrip("=")


class Products:
    name, path, keys = "products", "products/", ("sku", "id")
    ties = False

    def ident(self, row):
        return row["id"]

    def seed(self):
        # 시드 상품 6개에 4개를 더해 10개로 만든다.
        for index in range(4):
            self.add(f"M-{index:03d}")

    def add(self, sku, org_id=ORG_A_ID):
        return Product.objects.create(org_id=org_id, sku=sku, name=f"가상 상품 {sku}")

    def add_head(self):
        return self.add(f"A-{uuid.uuid4().hex[:6].upper()}")

    def add_tail(self):
        return self.add(f"Z-{uuid.uuid4().hex[:6].upper()}")

    def expected(self, org_id=ORG_A_ID, sku=None, **_):
        qs = Product.objects.filter(org_id=org_id).order_by("sku", "id")
        if sku:
            qs = qs.filter(sku__startswith=sku.upper())
        return [str(i) for i in qs.values_list("id", flat=True)]


class Balances(Products):
    name, path = "stock-balances", "stock-balances/"

    def ident(self, row):
        return row["product"]["id"]

    def add(self, sku, org_id=ORG_A_ID):
        product = super().add(sku, org_id)
        StockBalance.objects.create(org_id=org_id, product=product, on_hand=2, reserved=1)
        return product

    def expected(self, org_id=ORG_A_ID, stock_state=None, **_):
        qs = StockBalance.objects.filter(org_id=org_id)
        if stock_state == "AVAILABLE":
            qs = [b for b in qs if b.on_hand - b.reserved >= 1]
        elif stock_state == "OUT_OF_STOCK":
            qs = [b for b in qs if b.on_hand == b.reserved]
        pairs = sorted((b.product.sku, str(b.product_id)) for b in qs)
        return [pid for _, pid in pairs]


class Movements:
    name, path, keys = "stock-movements", "stock-movements/", ("occurred_at", "id")
    ties = True

    def ident(self, row):
        return row["id"]

    def seed(self):
        # 10건: 시각 4가지(3, 3, 3, 1건씩 같은 시각)로 쪽 경계(3건)에 같은 시각이 걸치게 한다.
        for index in range(10):
            self.add(T0 + datetime.timedelta(minutes=index // 3))

    def add(self, at, org_id=ORG_A_ID, sku=TWL):
        username = "admin-a" if org_id == ORG_A_ID else "admin-b"
        _, movement = make_receipt(org_id, sku, username, at=at)
        return movement

    def add_head(self):
        return self.add(T0 + datetime.timedelta(days=30))

    def add_tail(self):
        return self.add(T0 - datetime.timedelta(days=30))

    def expected(self, org_id=ORG_A_ID, product_id=None, **_):
        qs = StockMovement.objects.filter(org_id=org_id)
        if product_id:
            qs = qs.filter(product_id=product_id)
        return [str(i) for i in qs.order_by("-occurred_at", "-id").values_list("id", flat=True)]


class Orders:
    name, path, keys = "orders", "orders/", ("updated_at", "id")
    ties = True

    def ident(self, row):
        return row["id"]

    def seed(self, drafts_only=False):
        # 시각 4가지(3, 3, 3, 1건씩). 지우는 시험은 품목만 지우면 되도록 초안만 만든다.
        for index in range(10):
            self.add(minutes(index // 3), status="CONFIRMED" if index % 2 and not drafts_only else "DRAFT")

    def delete(self, order_id):
        OrderLine.objects.filter(order_id=order_id).delete()
        SalesOrder.objects.filter(id=order_id).delete()

    def add(self, at, org_id=ORG_A_ID, status="DRAFT"):
        return make_order(org_id, [(TWL, 1)], status=status, updated_at=at)

    def add_head(self):
        return self.add(minutes(60 * 24 * 30))

    def add_tail(self):
        return self.add(minutes(-60 * 24 * 30))

    def bump(self, order):
        SalesOrder.objects.filter(id=order.id).update(updated_at=minutes(60 * 24 * 60))

    def expected(self, org_id=ORG_A_ID, status=None, **_):
        qs = SalesOrder.objects.filter(org_id=org_id)
        if status:
            qs = qs.filter(status=status)
        return [str(i) for i in qs.order_by("-updated_at", "-id").values_list("id", flat=True)]


ADAPTERS = {cls.name: cls for cls in (Products, Balances, Movements, Orders)}
TIED = [name for name, cls in ADAPTERS.items() if cls.ties]


@pytest.fixture(params=list(ADAPTERS))
def lst(request, browser, seeded):
    adapter = ADAPTERS[request.param]()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url = BASE_A + adapter.path
    adapter.browser = browser
    return adapter


@pytest.fixture(params=TIED)
def tied(request, browser, seeded):
    adapter = ADAPTERS[request.param]()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url = BASE_A + adapter.path
    adapter.browser = browser
    return adapter


def get(lst, **params):
    return lst.browser.get(lst.url, params)


def ids(lst, body):
    return [lst.ident(row) for row in body["results"]]


def walk(lst, start=None, size=SIZE, key="next_cursor", **params):
    """cursor를 따라 끝까지 읽는다. (쪽 본문 목록)을 돌려준다. 끝이 없으면 실패한다."""
    pages, cursor = [], start
    for _ in range(100):
        query = dict(params, page_size=size)
        if cursor:
            query["cursor"] = cursor
        response = get(lst, **query)
        assert response.status_code == 200, response.content
        body = response.json()
        pages.append(body)
        cursor = body[key]
        if cursor is None:
            return pages
    raise AssertionError("cursor가 끝나지 않는다")


# ---------- 첫 쪽, 다음, 이전, 끝의 null ----------


def test_first_page_has_no_previous_and_a_next(lst):
    body = get(lst).json()
    expected = ["count", "next_cursor", "previous_cursor"] + (["as_of"] if lst.name == "stock-balances" else []) + ["results"]
    assert list(body) == expected
    assert body["count"] == 10 and len(body["results"]) == 10
    assert body["next_cursor"] is None and body["previous_cursor"] is None
    small = get(lst, page_size=SIZE).json()
    assert small["count"] == 10 and len(small["results"]) == SIZE
    assert small["previous_cursor"] is None and small["next_cursor"]


def test_walking_next_cursors_reads_every_row_once_in_the_contract_order(lst):
    pages = walk(lst)
    assert [len(p["results"]) for p in pages] == [3, 3, 3, 1]
    flat = [lst.ident(row) for p in pages for row in p["results"]]
    assert flat == lst.expected() and len(set(flat)) == 10
    assert all(p["count"] == 10 for p in pages)
    assert pages[0]["previous_cursor"] is None
    assert all(p["previous_cursor"] for p in pages[1:])
    assert all(p["next_cursor"] for p in pages[:-1]) and pages[-1]["next_cursor"] is None


def test_walking_previous_cursors_returns_the_same_pages_backwards(lst):
    pages = walk(lst)
    back = walk(lst, start=pages[-1]["previous_cursor"], key="previous_cursor")
    # 뒤에서 앞으로 읽으면 쪽 순서만 거꾸로이고 쪽 안의 순서와 쪽 경계는 같다.
    assert [ids(lst, p) for p in back] == [ids(lst, p) for p in reversed(pages[:-1])]
    assert back[-1]["previous_cursor"] is None and back[0]["next_cursor"]
    assert all(p["count"] == 10 for p in back)


def test_next_and_previous_cursors_are_inverse_of_each_other(lst):
    first = get(lst, page_size=SIZE).json()
    second = get(lst, page_size=SIZE, cursor=first["next_cursor"]).json()
    again = get(lst, page_size=SIZE, cursor=second["previous_cursor"]).json()
    assert ids(lst, again) == ids(lst, first)
    assert again["previous_cursor"] is None and again["next_cursor"]
    third = get(lst, page_size=SIZE, cursor=again["next_cursor"]).json()
    assert ids(lst, third) == ids(lst, second)


def test_page_size_can_change_between_requests_without_moving_the_position(lst):
    first = get(lst, page_size=SIZE).json()
    rest = get(lst, page_size=100, cursor=first["next_cursor"]).json()
    assert ids(lst, first) + ids(lst, rest) == lst.expected()
    assert rest["next_cursor"] is None and rest["previous_cursor"]


def test_exact_multiple_page_size_ends_with_null_without_an_empty_page(lst):
    pages = walk(lst, size=5)
    assert [len(p["results"]) for p in pages] == [5, 5]
    assert pages[-1]["next_cursor"] is None


def test_empty_result_has_both_cursors_null(lst):
    params = {
        "products": {"sku": "ZZZ"},
        "stock-balances": {"sku": "ZZZ"},
        "stock-movements": {"product_id": str(Product.objects.get(org_id=ORG_A_ID, sku="MUG-350-CR").id)},
        "orders": {"q": "ZZZ-NOTHING"},
    }[lst.name]
    body = get(lst, **params).json()
    body.pop("as_of", None)
    assert body == {"count": 0, "next_cursor": None, "previous_cursor": None, "results": []}


# ---------- 같은 정렬 키(동률) ----------


def test_ties_on_the_sort_key_never_skip_or_repeat_across_page_boundaries(tied):
    pages = walk(tied)
    flat = [tied.ident(row) for p in pages for row in p["results"]]
    assert flat == tied.expected() and len(set(flat)) == len(flat)
    # 쪽 경계(3건)에 같은 시각이 걸린다: 한 쪽의 마지막과 다음 쪽의 처음이 같은 시각이다.
    key = {"stock-movements": "occurred_at", "orders": "updated_at"}[tied.name]
    assert pages[0]["results"][-1][key] == pages[1]["results"][0][key]
    back = walk(tied, start=pages[-1]["previous_cursor"], key="previous_cursor")
    assert [ids(tied, p) for p in back] == [ids(tied, p) for p in reversed(pages[:-1])]


# ---------- 요청 사이에 행이 바뀐 경우 ----------


def test_rows_inserted_between_requests_do_not_repeat_or_skip_unchanged_rows(lst):
    first = get(lst, page_size=SIZE).json()
    read = set(ids(lst, first))
    unread = [i for i in lst.expected() if i not in read]
    head = lst.add_head()
    tail = lst.add_tail()
    rest = walk(lst, start=first["next_cursor"])
    seen = [lst.ident(row) for p in rest for row in p["results"]]
    # 이미 읽은 행은 다시 나오지 않고, 아직 안 읽은 행은 순서대로 한 번씩 나오며, 뒤에 끼운 행도 나온다.
    assert not read & set(seen)
    assert seen == unread + [str(tail.id)]
    assert str(head.id) not in seen
    # 맨 앞에 끼운 행은 이전 cursor로 거슬러 가면 만난다.
    back = walk(lst, start=rest[0]["previous_cursor"], key="previous_cursor")
    assert str(head.id) == ids(lst, back[-1])[0]


def test_order_updated_after_being_read_does_not_reappear_or_hide_others(browser, seeded):
    adapter = Orders()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    first = get(adapter, page_size=SIZE).json()
    read = ids(adapter, first)
    unread = [i for i in adapter.expected() if i not in read]
    # 이미 읽은 주문 하나와 아직 안 읽은 주문 하나가 요청 사이에 가장 최근으로 바뀐다(updated_at 갱신).
    adapter.bump(SalesOrder.objects.get(id=read[1]))
    moved = unread[2]
    adapter.bump(SalesOrder.objects.get(id=moved))
    rest = walk(adapter, start=first["next_cursor"])
    seen = [row["id"] for p in rest for row in p["results"]]
    assert not set(read) & set(seen)
    # 바뀌지 않은 아직 안 읽은 주문은 순서대로 한 번씩 나온다. 바뀐 주문은 이미 지난 자리로 갔으므로 이번 읽기에는 없다.
    assert seen == [i for i in unread if i != moved]
    # 새로 읽으면 바뀐 두 주문이 맨 앞에 있고 전체는 중복이 없다.
    fresh = [row["id"] for p in walk(adapter) for row in p["results"]]
    assert set(fresh[:2]) == {read[1], moved} and len(set(fresh)) == 10


def test_deleted_boundary_row_still_continues_from_its_position(browser, seeded):
    adapter = Orders()
    adapter.seed(drafts_only=True)
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    first = get(adapter, page_size=SIZE).json()
    unread = [i for i in adapter.expected() if i not in set(ids(adapter, first))]
    boundary = ids(adapter, first)[-1]
    adapter.delete(boundary)
    rest = walk(adapter, start=first["next_cursor"])
    assert [row["id"] for p in rest for row in p["results"]] == unread


def test_cursor_after_the_last_rows_vanished_is_an_empty_page_that_can_step_back(browser, seeded):
    adapter = Orders()
    adapter.seed(drafts_only=True)
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    pages = walk(adapter, size=9)
    first_ids = ids(adapter, pages[0])
    cursor = get(adapter, page_size=9).json()["next_cursor"]
    adapter.delete(pages[1]["results"][0]["id"])
    gone = get(adapter, page_size=9, cursor=cursor).json()
    assert gone["results"] == [] and gone["count"] == 9 and gone["next_cursor"] is None
    # 비어 있어도 앞으로 갈 수 있고, 경계였던 마지막 행이 다시 나온다.
    back = get(adapter, page_size=9, cursor=gone["previous_cursor"]).json()
    assert ids(adapter, back) == first_ids


# ---------- 필터와 cursor ----------


def test_filter_with_cursor_walks_only_the_filtered_rows(lst):
    filters = {
        "products": {"sku": "m-"},
        "stock-balances": {"stock_state": "AVAILABLE"},
        "stock-movements": {"product_id": str(Product.objects.get(org_id=ORG_A_ID, sku=TWL).id)},
        "orders": {"status": "CONFIRMED"},
    }[lst.name]
    if lst.name == "stock-balances":
        for balance in StockBalance.objects.filter(org_id=ORG_A_ID):
            StockBalance.objects.filter(org_id=ORG_A_ID, product=balance.product).update(on_hand=5, reserved=5)
        for sku in ("BSK-RTN-M", "MUG-350-CR", "PLT-26-WH", "PLW-5070-BG", "RUG-120-NV"):
            set_balance(ORG_A_ID, sku, on_hand=4, reserved=1)
    expected = lst.expected(**filters)
    assert 2 <= len(expected) <= 10
    pages = walk(lst, size=2, **filters)
    assert [lst.ident(row) for p in pages for row in p["results"]] == expected
    assert all(p["count"] == len(expected) for p in pages)
    back = walk(lst, size=2, start=pages[-1]["previous_cursor"], key="previous_cursor", **filters)
    assert [i for p in reversed(back) for i in ids(lst, p)] == expected[: len(expected) - len(pages[-1]["results"])]


def test_a_cursor_from_another_filter_is_only_a_position_in_the_new_filter(browser, seeded):
    adapter = Orders()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    first = get(adapter, page_size=SIZE).json()
    narrowed = get(adapter, page_size=100, status="CONFIRMED", cursor=first["next_cursor"]).json()
    wanted = [i for i in adapter.expected(status="CONFIRMED") if i not in set(ids(adapter, first))]
    assert ids(adapter, narrowed) == wanted and narrowed["count"] == len(adapter.expected(status="CONFIRMED"))


# ---------- 변조, 다른 목록의 cursor, page ----------


def good_cursor(lst):
    return get(lst, page_size=SIZE).json()["next_cursor"]


def other_list_cursor(lst):
    source = ADAPTERS["products" if lst.name != "products" else "orders"]()
    if source.name == "orders":
        source.seed()
    source.url, source.browser = BASE_A + source.path, lst.browser
    return get(source, page_size=2).json()["next_cursor"]


@pytest.mark.parametrize(
    "mutate",
    [
        pytest.param(lambda c: c[:-2], id="truncated"),
        pytest.param(lambda c: c + "AAAA", id="extended"),
        pytest.param(lambda c: c[:5] + ("A" if c[5] != "A" else "B") + c[6:], id="flipped-char"),
        pytest.param(lambda c: c + "=", id="padding"),
        pytest.param(lambda c: c.replace("-", "+").replace("_", "/") + "!", id="invalid-alphabet"),
        pytest.param(lambda c: c[::-1], id="reversed"),
        pytest.param(lambda c: "", id="empty"),
        pytest.param(lambda c: "%00", id="nul"),
        pytest.param(lambda c: "x" * 5000, id="huge"),
    ],
)
def test_tampered_cursor_is_400_never_500(lst, mutate):
    cursor = mutate(good_cursor(lst))
    problem = assert_problem(get(lst, cursor=cursor), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/cursor"]


def test_a_cursor_issued_for_another_list_is_400(lst):
    assert_problem(get(lst, cursor=other_list_cursor(lst)), 400, "INVALID_INPUT")


def decoded(cursor):
    return json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))


def test_well_formed_json_with_wrong_shape_is_400(lst):
    payload = decoded(good_cursor(lst))
    good_keys = payload["k"]
    bad = [
        "not json",
        "[]",
        "null",
        "7",
        {**payload, "d": "x"},
        {**payload, "d": "n", "k": good_keys[:1]},
        {**payload, "k": good_keys + ["extra"]},
        {**payload, "k": [1, 2]},
        {**payload, "k": [None, None]},
        {**payload, "k": "string"},
        {**payload, "l": "other"},
        {**payload, "i": True},
        {**payload, "i": 0},
        {**payload, "extra": 1},
        {"d": "n", "k": good_keys},
        {**payload, "k": [good_keys[0], "not-a-uuid"] if payload["k"] and lst.name != "products" else ["\x00", good_keys[1]]},
        {**payload, "k": [good_keys[0], good_keys[1].upper()]},
        {**payload, "k": [good_keys[0], good_keys[1].replace("-", "")]},
        {**payload, "k": [good_keys[0], "00000000-0000-4000-8000-00000000000g"]},
    ]
    for item in bad:
        assert_problem(get(lst, cursor=forge(item)), 400, "INVALID_INPUT")


def test_datetime_keys_must_be_canonical_utc_iso_with_offset(browser, seeded):
    adapter = Orders()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    payload = decoded(get(adapter, page_size=SIZE).json()["next_cursor"])
    row_id = payload["k"][1]
    for stamp in (
        "2026-12-02T09:00:00",  # 오프셋 없음
        "2026-12-02T09:00:00Z",  # 우리가 내지 않는 표기
        "2026-12-02T18:00:00+09:00",  # 우리가 내지 않는 표기(UTC가 아님)
        "2026-12-02 09:00:00+00:00",
        "20261202T090000+0000",
        "0000-00-00T00:00:00+00:00",
        "9999-12-31T23:59:59.999999+14:00",
        "not-a-date",
        "",
        "2026-12-02T09:00:00+00:00" + "0" * 400,
    ):
        assert_problem(get(adapter, cursor=forge({**payload, "k": [stamp, row_id]})), 400, "INVALID_INPUT")
    # 같은 모양에 올바른 값이면 받는다.
    ok = get(adapter, cursor=forge({**payload, "k": ["2026-12-02T09:00:00+00:00", row_id]}))
    assert ok.status_code == 200


def test_string_keys_with_nul_whitespace_or_surrogates_are_400_not_500(browser, seeded):
    adapter = Products()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    payload = decoded(get(adapter, page_size=SIZE).json()["next_cursor"])
    for sku in ("\x00", "A\x00B", "\n", "A B", "\ud800", "x" * 65, ""):
        assert_problem(get(adapter, cursor=forge({**payload, "k": [sku, payload["k"][1]]})), 400, "INVALID_INPUT")
    # SQL 와일드카드나 따옴표는 값으로만 쓰이고 오류도 결과 누출도 없다. 서식 문자와 제어 문자(공백 아님)는 저장된 SKU가
    # 가질 수 있으므로 받는다.
    for sku in ("%", "_", "';DROP/**/TABLE--", "한글", "A​B", "­X", "\x01"):
        response = get(adapter, cursor=forge({**payload, "k": [sku, payload["k"][1]]}))
        assert response.status_code == 200
        assert set(ids(adapter, response.json())) <= set(adapter.expected())


@pytest.mark.parametrize("extra", [{"page": 1}, {"page": 0}, {"page": "x"}, {"page": ""}, {"page": 2, "page_size": 5}])
def test_page_parameter_is_400_on_every_list(lst, extra):
    problem = assert_problem(get(lst, **extra), 400, "INVALID_INPUT")
    assert "/page" in [error["field"] for error in problem["errors"]]
    # 올바른 cursor가 함께 있어도 page는 받지 않는다.
    assert_problem(get(lst, cursor=good_cursor(lst), **extra), 400, "INVALID_INPUT")


@pytest.mark.parametrize("value", ["0", "101", "-1", "x", "", "1.5", "+5", "9" * 5000])
def test_page_size_rules_still_apply_on_every_list(lst, value):
    problem = assert_problem(get(lst, page_size=value), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/page_size"]


def test_page_size_100_and_leading_zeros_are_accepted(lst):
    assert get(lst, page_size=100).status_code == 200
    assert len(get(lst, page_size="003").json()["results"]) == 3


# ---------- 조직 격리 ----------


def test_a_cursor_never_reaches_rows_of_another_organization(lst):
    cursor = good_cursor(lst)
    # 조직 b에도 행을 만든다(a의 cursor 경계와 같은 키 값을 일부러 맞춘다).
    if lst.name in ("products", "stock-balances"):
        lst.add("M-000", ORG_B_ID)
        lst.add("Z-OTHER", ORG_B_ID)
    elif lst.name == "stock-movements":
        lst.add(T0, ORG_B_ID, sku="CUP-200-WH")
        lst.add(T0 - datetime.timedelta(days=60), ORG_B_ID, sku="CUP-200-WH")
    else:
        lst.add(minutes(0), ORG_B_ID)
        lst.add(minutes(-60 * 24 * 60), ORG_B_ID)
    sign_in(lst.browser, "multi")
    url = BASE_B + lst.path
    body = lst.browser.get(url, {"cursor": cursor, "page_size": 100}).json()
    mine = set(lst.expected(ORG_B_ID))
    assert body["count"] == len(mine)
    assert set(ids(lst, body)) <= mine and not set(ids(lst, body)) & set(lst.expected(ORG_A_ID))
    # 반대로 조직 b의 cursor를 조직 a에서 써도 a의 행만 나온다.
    b_cursor = lst.browser.get(url, {"page_size": 1}).json()["next_cursor"]
    assert b_cursor
    body = lst.browser.get(BASE_A + lst.path, {"cursor": b_cursor, "page_size": 100}).json()
    assert set(ids(lst, body)) <= set(lst.expected(ORG_A_ID)) and body["count"] == 10


# ---------- 요청당 쿼리 수 ----------


def counted(lst, **params):
    with CaptureQueriesContext(connection) as captured:
        assert get(lst, **params).status_code == 200
    return captured


def test_query_count_is_constant_for_page_size_depth_and_row_count(lst):
    # 세션, 사용자, 멤버십 3 + 건수 + 쪽의 키 + 쪽의 행. cursor가 있으면 반대쪽 확인 1이 더해진다.
    first_small, first_large = counted(lst, page_size=1), counted(lst, page_size=100)
    assert len(first_small) == len(first_large) == 6
    cursor = get(lst, page_size=1).json()["next_cursor"]
    shallow = counted(lst, page_size=1, cursor=cursor)
    deep = counted(lst, page_size=1, cursor=walk(lst, size=1)[-2]["next_cursor"])
    big = counted(lst, page_size=100, cursor=cursor)
    assert len(shallow) == len(deep) == len(big) == 7
    # 행을 늘려도 같다.
    for _ in range(5):
        lst.add_tail()
    assert len(counted(lst, page_size=1, cursor=cursor)) == 7 and len(counted(lst, page_size=100)) == 6


def page_queries(captured):
    """세션 인증 쿼리 3개를 뺀 (건수, 쪽의 키, 반대쪽 확인, 쪽의 행) 쿼리 문자열."""
    return [q["sql"] for q in captured.captured_queries][3:]


def test_orders_summary_subqueries_run_only_for_the_returned_page(browser, seeded):
    adapter = Orders()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    cursor = get(adapter, page_size=3).json()["next_cursor"]
    count, keys, opposite, page = page_queries(counted(adapter, page_size=3, cursor=cursor))
    # 건수, 키 조회, 반대쪽 확인에는 품목 요약(서브쿼리)도 품목 테이블도 없다. 키 조건은 OFFSET 없이 걸린다.
    for sql in (count, keys, opposite):
        assert "orderline" not in sql and "line_count" not in sql and "OFFSET" not in sql
    assert "LIMIT 4" in keys
    # 요약은 쪽의 행 쿼리에만 있고, 그 쿼리는 키 조건 없이 쪽의 id 3개만 받는다.
    assert "line_count" in page and page.count("::uuid,") == 2 and "updated_at\" <" not in page


def test_movements_joins_run_only_for_the_returned_page(browser, seeded):
    adapter = Movements()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    cursor = get(adapter, page_size=3).json()["next_cursor"]
    count, keys, opposite, page = page_queries(counted(adapter, page_size=3, cursor=cursor))
    for sql in (count, keys, opposite):
        assert "JOIN" not in sql and "OFFSET" not in sql
    assert "LIMIT 4" in keys
    assert "JOIN" in page and page.count("::uuid,") == 2


def test_balances_product_join_in_the_page_query_is_only_for_the_returned_rows(browser, seeded):
    adapter = Balances()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    cursor = get(adapter, page_size=3).json()["next_cursor"]
    count, keys, opposite, page = page_queries(counted(adapter, page_size=3, cursor=cursor))
    # 사용 안 함 상품을 빼는 조건(1.0 기능 2) 때문에 건수에도 상품 조인이 있다. 상품 이름 같은 응답용 열은 건수와 키 조회에 없고
    # 쪽의 행 쿼리에만 있다.
    assert '"catalog_product"."name"' not in count and "OFFSET" not in keys
    assert '"catalog_product"."name"' not in keys and '"catalog_product"."name"' in page
    assert page.count("::uuid,") == 2


def test_json_escaped_non_ascii_cursor_is_not_canonical_and_is_400(browser, seeded):
    adapter = Products()
    adapter.seed()
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    payload = decoded(get(adapter, page_size=SIZE).json()["next_cursor"])
    escaped = json.dumps({**payload, "k": ["한글", payload["k"][1]]}, separators=(",", ":"), ensure_ascii=True)
    assert "\\ud55c" in escaped
    assert_problem(get(adapter, cursor=forge(escaped)), 400, "INVALID_INPUT")


# ---------- SKU의 문자 종류와 cursor 길이 ----------

WORST_SKUS = {
    "hangul": "가" * 64,
    "emoji": "\U0001f600" * 64,
    "control": "\x01" * 64,
    "quote": '"' * 64,
    "zero-width": "​" * 64,
    "soft-hyphen": "A" + "­" * 63,
}


def test_the_longest_legitimate_cursor_fits_the_limit_with_margin():
    from config.pagination import _MAX_CURSOR_LENGTH, DATETIME, STR, UUID, Keyset, encode_cursor

    row_id = uuid.uuid4()
    lengths = {}
    for sku_name, sku in WORST_SKUS.items():
        for name in ("products", "stock-balances"):
            keyset = Keyset(name, (("sku", STR), ("id", UUID)))
            lengths[f"{name}/{sku_name}"] = len(encode_cursor(keyset, "p", (sku, row_id), inclusive=True))
    stamp = T0.replace(microsecond=999999)
    for name in ("stock-movements", "orders"):
        keyset = Keyset(name, (("t", DATETIME), ("id", UUID)))
        lengths[name] = len(encode_cursor(keyset, "p", (stamp, row_id), inclusive=True))
    # 가장 긴 정상 cursor가 한도에서 100자 넘게 떨어져 있다.
    assert max(lengths.values()) < _MAX_CURSOR_LENGTH - 100, lengths
    assert _MAX_CURSOR_LENGTH == 768


@pytest.mark.parametrize("sku_name", list(WORST_SKUS))
@pytest.mark.parametrize("adapter_class", [Products, Balances], ids=["products", "stock-balances"])
def test_longest_and_unusual_skus_page_through_in_both_directions(browser, seeded, adapter_class, sku_name):
    adapter = adapter_class()
    adapter.seed()
    adapter.add(WORST_SKUS[sku_name])
    adapter.add("​" + "Q" + "­")  # 서식 문자가 낀 SKU
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    expected = adapter.expected()
    assert len(expected) == 12
    # 쪽 크기 1이면 모든 행이 경계다: 서버가 낸 next_cursor와 previous_cursor를 다시 받아 끝까지 간다.
    pages = walk(adapter, size=1)
    assert [adapter.ident(p["results"][0]) for p in pages] == expected
    back = walk(adapter, size=1, start=pages[-1]["previous_cursor"], key="previous_cursor")
    assert [adapter.ident(p["results"][0]) for p in back] == list(reversed(expected[:-1]))
    # 쪽 크기 3에서도 같다.
    assert [i for p in walk(adapter) for i in ids(adapter, p)] == expected


# ---------- 읽는 도중 쓰기: 키 조회와 행 조회가 같은 스냅숏이다 ----------


@pytest.mark.django_db(transaction=True)
def test_a_write_between_the_key_read_and_the_row_read_does_not_shorten_the_page(browser, seeded, monkeypatch):
    import threading

    from django.db import connection as main_connection
    from django.utils import timezone

    from sales.views import OrderList

    adapter = Orders()
    adapter.seed(drafts_only=True)
    sign_in(browser, "admin-a")
    adapter.url, adapter.browser = BASE_A + adapter.path, browser
    expected = adapter.expected(status="DRAFT")
    victim = expected[1]
    original = OrderList.prepare_page

    def write_in_another_connection():
        try:
            # 다른 연결에서 확정해 DRAFT 필터에서 빠지게 한다(키 조회가 끝난 뒤, 행 조회 전).
            SalesOrder.objects.filter(id=victim).update(status="CONFIRMED", confirmed_at=timezone.now())
        finally:
            main_connection.close()

    def prepare_then_write(self, queryset):
        thread = threading.Thread(target=write_in_another_connection)
        thread.start()
        thread.join()
        return original(self, queryset)

    monkeypatch.setattr(OrderList, "prepare_page", prepare_then_write)
    body = get(adapter, page_size=3, status="DRAFT").json()
    monkeypatch.setattr(OrderList, "prepare_page", original)
    # 읽는 중에 바뀐 주문은 읽기 시작 시점의 모습(DRAFT)으로 그 쪽에 그대로 있고 쪽은 짧아지지 않는다.
    assert ids(adapter, body) == expected[:3]
    assert [row["status"] for row in body["results"]] == ["DRAFT"] * 3
    assert body["count"] == 10
    # 다음 요청부터는 바뀐 값이 보인다.
    assert victim not in [i for p in walk(adapter, status="DRAFT") for i in ids(adapter, p)]
