"""T3 Task 3 주문 쓰기 API 검증: POST orders/(DRAFT 생성), PATCH orders/{id}/(DRAFT 품목 교체).

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 동시성과 잠금 시간 초과 테스트는
transaction=True와 별도 DB 연결(스레드, psycopg)을 쓴다.
"""

import datetime
import json
import re
import uuid
from types import SimpleNamespace

import pytest
from django.test import Client

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from inventory.models import StockBalance, StockMovement
from order_helpers import make_order
from organizations.models import Membership, Role
from sales import services
from sales.models import OrderLine, SalesOrder

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_receipts import (
    ISO_Z,
    new_key,
    other_connection,
    run_in_threads,
    sign_in,
    thread_client,
)

pytestmark = pytest.mark.django_db

URL_A = f"/api/v1/organizations/{ORG_A_ID}/orders/"
URL_B = f"/api/v1/organizations/{ORG_B_ID}/orders/"
TWL, MUG, PLW, BSK, PLT, RUG = "TWL-4080-GY", "MUG-350-CR", "PLW-5070-BG", "BSK-RTN-M", "PLT-26-WH", "RUG-120-NV"
ORDER_NO = re.compile(r"^SO-\d{4}-\d{6}$")
PROBLEM_KEYS = {"type", "title", "status", "detail", "code", "request_id", "recovery"}
CONFLICT_KEYS = {"expected_status", "current_status", "provided_version", "current_version"}


class Raw(str):
    """JSON으로 다시 직렬화하지 않고 그대로 보낼 본문."""


def pid(sku, org_id=ORG_A_ID):
    return str(Product.objects.get(org_id=org_id, sku=sku).id)


# 1.0 기능 7: 확정은 모든 품목에 단가가 있어야 한다. 요청 품목은 기본으로 이 단가를 싣는다(price=None이면 단가 없는 옛 모양).
LINE_PRICE = 1000


def lines_of(*pairs, org_id=ORG_A_ID, price=LINE_PRICE):
    """(sku, 수량) 쌍을 요청 품목 배열로 바꾼다. 쌍의 순서가 표시 순서다. (sku, 수량, 단가) 세 값이면 그 품목만 그 단가다."""
    items = []
    for sku, quantity, *own_price in pairs:
        item = {"product_id": pid(sku, org_id), "quantity": quantity}
        chosen = own_price[0] if own_price else price
        if chosen is not None:
            item["unit_price"] = chosen
        items.append(item)
    return items


def send(client, token, method, url, body, key=None, **extra_headers):
    # 1.0 기능 7: 새 입고는 매입 단가가 필수다. 입고 본문에 단가가 없으면 채운다.
    if url.endswith("/receipts/") and isinstance(body, dict) and "unit_cost" not in body:
        body = {**body, "unit_cost": 1500}
    headers = {"X-CSRFToken": token, "Origin": "http://testserver", **extra_headers}
    if key is not None:
        headers["Idempotency-Key"] = key
    data = body if isinstance(body, Raw) else json.dumps(body)
    return getattr(client, method)(url, data, content_type="application/json", headers=headers)


def create(client, token, pairs, key=None, org_id=ORG_A_ID):
    url = URL_A if org_id == ORG_A_ID else URL_B
    return send(client, token, "post", url, {"lines": lines_of(*pairs, org_id=org_id)}, key or new_key())


def patch_url(order_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/orders/{order_id}/"


def counts():
    """(주문, 품목, 멱등 키, 원장) 행 수."""
    return (
        SalesOrder.objects.count(),
        OrderLine.objects.count(),
        IdempotencyRecord.objects.count(),
        StockMovement.objects.count(),
    )


def balances():
    return list(StockBalance.objects.order_by("org_id", "product_id").values_list("product_id", "on_hand", "reserved"))


def line_view(order):
    """DB의 품목을 (SKU, 수량, position) 목록으로(position 순)."""
    rows = OrderLine.objects.filter(order=order).order_by("position", "id")
    return [(row.product.sku, row.quantity, row.position) for row in rows]


def freeze(monkeypatch, moment):
    """서비스가 쓰는 시계를 고정한다(전역 timezone.now는 건드리지 않는다)."""
    monkeypatch.setattr(services, "timezone", SimpleNamespace(now=lambda: moment))


def utc(*args):
    return datetime.datetime(*args, tzinfo=datetime.timezone.utc)


@pytest.fixture
def sales(browser, seeded):
    token = sign_in(browser, "sales-a")
    return browser, token


# ---------- 정상 생성 ----------


def test_create_returns_the_exact_draft_detail_and_touches_neither_balance_nor_ledger(sales):
    browser, token = sales
    before = balances()
    response = create(browser, token, [(TWL, 3), (MUG, 2)])

    assert response.status_code == 201
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == {
        "id", "order_no", "status", "version", "customer", "external_order_no", "lines", "order_total", "created_at", "updated_at",
        "confirmed_at", "shipped_at", "cancelled_at", "cancelled_by", "cancel_note", "closed_at", "closed_by", "close_note", "shipments", "returns", "movements_url",
    }  # fmt: skip
    assert body["status"] == "DRAFT" and body["version"] == 1
    assert ORDER_NO.match(body["order_no"]) and body["order_no"].endswith("-000001")
    assert body["created_at"] == body["updated_at"] and ISO_Z.match(body["created_at"])
    assert body["confirmed_at"] is None and body["shipped_at"] is None
    assert body["movements_url"] == f"/api/v1/organizations/{ORG_A_ID}/stock-movements/?order_id={body['id']}"
    assert [set(line) for line in body["lines"]] == [{"id", "product", "quantity", "shipped_quantity", "returned_quantity", "unit_price", "line_amount"}] * 2
    assert [(line["product"]["sku"], line["quantity"]) for line in body["lines"]] == [(TWL, 3), (MUG, 2)]
    # 1.0 기능 7: 단가는 요청 그대로이고 금액과 합계는 서버가 계산한다(3 x 1,000 + 2 x 1,000).
    assert [(line["unit_price"], line["line_amount"]) for line in body["lines"]] == [(1000, 3000), (1000, 2000)]
    assert body["order_total"] == 5000
    assert body["lines"][0]["product"] == {"id": pid(TWL), "sku": TWL, "name": "극세사 수건 40×80 그레이"}

    order = SalesOrder.objects.get()
    assert str(order.id) == body["id"] and order.status == "DRAFT" and order.version == 1
    assert order.created_at == order.updated_at
    assert (order.confirmed_at, order.shipped_at, order.shipped_by_user_id) == (None, None, None)
    assert counts() == (1, 2, 1, 0)
    assert balances() == before
    # 상세 조회가 같은 본문이다.
    assert browser.get(patch_url(body["id"])).json() == body


@pytest.mark.parametrize("username", ["admin-a", "sales-a"])
def test_admin_and_sales_can_create(browser, seeded, username):
    token = sign_in(browser, username)
    assert create(browser, token, [(TWL, 1)]).status_code == 201


def test_warehouse_cannot_create_and_nothing_is_written(browser, seeded):
    token = sign_in(browser, "warehouse-a")
    assert_problem(create(browser, token, [(TWL, 1)]), 403, "ROLE_REQUIRED")
    assert counts() == (0, 0, 0, 0)


def test_order_numbers_count_per_organization(browser, seeded):
    token = sign_in(browser, "sales-a")
    first = create(browser, token, [(TWL, 1)]).json()
    second = create(browser, token, [(MUG, 1)]).json()
    assert first["order_no"].endswith("-000001") and second["order_no"].endswith("-000002")
    assert first["order_no"][:8] == second["order_no"][:8]

    other = Client(enforce_csrf_checks=True)
    other_token = sign_in(other, "admin-b")
    foreign = create(other, other_token, [("CUP-200-WH", 1)], org_id=ORG_B_ID)
    assert foreign.status_code == 201
    assert foreign.json()["order_no"].endswith("-000001")


def test_lines_follow_the_request_order_not_the_sku_order(sales):
    browser, token = sales
    # SKU 순서(MUG, PLW, TWL)와 다르게 보낸다.
    body = create(browser, token, [(TWL, 1), (PLW, 2), (MUG, 3)]).json()
    assert [line["product"]["sku"] for line in body["lines"]] == [TWL, PLW, MUG]
    order = SalesOrder.objects.get()
    assert line_view(order) == [(TWL, 1, 1), (PLW, 2, 2), (MUG, 3, 3)]
    assert [line["product"]["sku"] for line in browser.get(patch_url(order.id)).json()["lines"]] == [TWL, PLW, MUG]
    listed = browser.get(URL_A).json()["results"][0]
    assert listed["first_product_name"] == "극세사 수건 40×80 그레이"


def test_reordering_alone_updates_response_and_list_first_product_name(sales):
    browser, token = sales
    order = create(browser, token, [(TWL, 1), (PLW, 2), (MUG, 3)]).json()
    reordered = lines_of((MUG, 3), (TWL, 1), (PLW, 2))
    response = send(browser, token, "patch", patch_url(order["id"]), {"lines": reordered, "version": 1}, new_key())

    assert response.status_code == 200
    body = response.json()
    assert [line["product"]["sku"] for line in body["lines"]] == [MUG, TWL, PLW]
    # 같은 상품의 품목 id는 그대로다.
    assert {line["product"]["sku"]: line["id"] for line in body["lines"]} == {
        line["product"]["sku"]: line["id"] for line in order["lines"]
    }
    assert browser.get(URL_A).json()["results"][0]["first_product_name"] == "스톤웨어 머그 350ml 크림"
    assert line_view(SalesOrder.objects.get()) == [(MUG, 3, 1), (TWL, 1, 2), (PLW, 2, 3)]


# ---------- 주문 번호 ----------


def test_order_number_year_is_the_utc_year_at_creation(sales, monkeypatch):
    browser, token = sales
    freeze(monkeypatch, utc(2026, 12, 31, 23, 59, 59))
    assert create(browser, token, [(TWL, 1)]).json()["order_no"] == "SO-2026-000001"
    freeze(monkeypatch, utc(2027, 1, 1, 0, 0, 0))
    assert create(browser, token, [(MUG, 1)]).json()["order_no"] == "SO-2027-000001"
    # 한국 시간 2027-01-01 08:00은 UTC로는 아직 2026년이다.
    kst = datetime.timezone(datetime.timedelta(hours=9))
    freeze(monkeypatch, datetime.datetime(2027, 1, 1, 8, 0, 0, tzinfo=kst))
    assert create(browser, token, [(PLW, 1)]).json()["order_no"] == "SO-2026-000002"


def test_sequence_is_the_numeric_maximum_plus_one_even_with_gaps(sales, monkeypatch):
    browser, token = sales
    freeze(monkeypatch, utc(2026, 6, 1))
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2026-000041")
    assert create(browser, token, [(MUG, 1)]).json()["order_no"] == "SO-2026-000042"

    # 번호가 중간에 비어도 최댓값 + 1이다. 다른 형식, 다른 연도, 다른 조직의 번호는 세지 않는다.
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2026-000100")
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2026-ABCDEF")
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2026-0000999")
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2025-000500")
    make_order(ORG_B_ID, [("CUP-200-WH", 1)], order_no="SO-2026-000900")
    assert create(browser, token, [(PLW, 1)]).json()["order_no"] == "SO-2026-000101"


def test_sequence_above_999999_is_a_storage_integrity_error_and_changes_nothing(sales, monkeypatch):
    browser, token = sales
    freeze(monkeypatch, utc(2026, 6, 1))
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2026-999999")
    before = counts()
    key = new_key()
    assert_problem(create(browser, token, [(MUG, 1)], key), 500, "STORAGE_INTEGRITY_ERROR")
    assert counts() == before

    # 다른 연도는 영향이 없다.
    freeze(monkeypatch, utc(2027, 1, 1))
    assert create(browser, token, [(MUG, 1)], key).json()["order_no"] == "SO-2027-000001"


@pytest.mark.django_db(transaction=True)
def test_other_connection_holding_key_share_on_the_organization_does_not_block_creation(sales):
    browser, token = sales
    # 다른 연결의 INSERT가 FK 검사로 조직 행에 잡는 잠금(FOR KEY SHARE)을 흉내 낸다.
    holder = other_connection()
    holder.execute("SELECT 1 FROM organizations_organization WHERE id = %s FOR KEY SHARE", [ORG_A_ID])
    try:
        response = create(browser, token, [(TWL, 1)])
    finally:
        holder.rollback()
        holder.close()
    assert response.status_code == 201
    assert counts()[0] == 1


@pytest.mark.django_db(transaction=True)
def test_organization_row_held_for_no_key_update_makes_creation_503_and_leaves_no_rows(sales, settings):
    browser, token = sales
    settings.WRITE_LOCK_TIMEOUT = "300ms"
    key = new_key()
    holder = other_connection()
    holder.execute("SELECT 1 FROM organizations_organization WHERE id = %s FOR NO KEY UPDATE", [ORG_A_ID])
    try:
        response = create(browser, token, [(TWL, 1)], key)
    finally:
        holder.rollback()
        holder.close()
    assert_problem(response, 503, "STORAGE_BUSY")
    assert counts() == (0, 0, 0, 0)
    # 키 행이 없으므로 같은 키로 다시 보내면 새 요청이다.
    assert create(browser, token, [(TWL, 1)], key).status_code == 201


@pytest.mark.django_db(transaction=True)
def test_concurrent_creations_with_different_keys_get_different_numbers(browser, seeded):
    token = sign_in(browser, "sales-a")
    clients = [thread_client(browser) for _ in range(2)]
    responses = run_in_threads(
        [lambda c=c, sku=sku: create(c, token, [(sku, 1)]) for c, sku in zip(clients, (TWL, MUG))]
    )
    assert [r.status_code for r in responses] == [201, 201]
    numbers = sorted(r.json()["order_no"][-6:] for r in responses)
    assert numbers == ["000001", "000002"]
    assert counts() == (2, 2, 2, 0)


# ---------- 생성 입력 검증 ----------


def make_bad_bodies():
    p = lambda sku: pid(sku)  # noqa: E731
    ok = lambda sku: {"product_id": p(sku), "quantity": 1}  # noqa: E731
    extra_lines = [{"product_id": str(uuid.uuid4()), "quantity": 1} for _ in range(21)]
    return {
        "lines-missing": ({}, ["/lines"]),
        "lines-empty": ({"lines": []}, ["/lines"]),
        "lines-21": ({"lines": extra_lines}, ["/lines"]),
        "lines-not-array": ({"lines": "x"}, ["/lines"]),
        "lines-object": ({"lines": {"product_id": p(TWL), "quantity": 1}}, ["/lines"]),
        "lines-null": ({"lines": None}, ["/lines"]),
        "item-not-object": ({"lines": [5]}, ["/lines/0"]),
        "item-null": ({"lines": [ok(TWL), None]}, ["/lines/1"]),
        "product-missing": ({"lines": [{"quantity": 1}]}, ["/lines/0/product_id"]),
        "product-not-uuid": ({"lines": [{"product_id": "abc", "quantity": 1}]}, ["/lines/0/product_id"]),
        "product-braces": ({"lines": [{"product_id": "{" + p(TWL) + "}", "quantity": 1}]}, ["/lines/0/product_id"]),
        "product-number": ({"lines": [{"product_id": 7, "quantity": 1}]}, ["/lines/0/product_id"]),
        "product-duplicate": ({"lines": [ok(TWL), ok(MUG), ok(TWL)]}, ["/lines/2/product_id"]),
        "product-duplicate-uppercase": (
            {"lines": [ok(TWL), {"product_id": p(TWL).upper(), "quantity": 2}]},
            ["/lines/1/product_id"],
        ),
        "quantity-zero": ({"lines": [{"product_id": p(TWL), "quantity": 0}]}, ["/lines/0/quantity"]),
        "quantity-negative": ({"lines": [{"product_id": p(TWL), "quantity": -1}]}, ["/lines/0/quantity"]),
        "quantity-too-large": ({"lines": [{"product_id": p(TWL), "quantity": 1000001}]}, ["/lines/0/quantity"]),
        "quantity-fraction": ({"lines": [{"product_id": p(TWL), "quantity": 1.5}]}, ["/lines/0/quantity"]),
        "quantity-float-integer": ({"lines": [{"product_id": p(TWL), "quantity": 5.0}]}, ["/lines/0/quantity"]),
        "quantity-string": ({"lines": [{"product_id": p(TWL), "quantity": "5"}]}, ["/lines/0/quantity"]),
        "quantity-boolean": ({"lines": [{"product_id": p(TWL), "quantity": True}]}, ["/lines/0/quantity"]),
        "quantity-missing": ({"lines": [{"product_id": p(TWL)}]}, ["/lines/0/quantity"]),
        "quantity-null": ({"lines": [{"product_id": p(TWL), "quantity": None}]}, ["/lines/0/quantity"]),
        "top-level-status": ({"lines": [ok(TWL)], "status": "CONFIRMED"}, ["/status"]),
        "top-level-order-no": ({"lines": [ok(TWL)], "order_no": "SO-1"}, ["/order_no"]),
        "top-level-version": ({"lines": [ok(TWL)], "version": 1}, ["/version"]),
        "item-id": ({"lines": [{"id": str(uuid.uuid4()), "product_id": p(TWL), "quantity": 1}]}, ["/lines/0/id"]),
        "item-key-with-slash": ({"lines": [{"product_id": p(TWL), "quantity": 1, "a/b~c": 1}]}, ["/lines/0/a~1b~0c"]),
        "body-list": ([], [""]),
        "body-string": ("text", [""]),
        "body-number": (3, [""]),
        "body-null": (None, [""]),
        "several-errors": (
            {
                "lines": [
                    {"product_id": "x", "quantity": 0},
                    ok(TWL),
                    {"product_id": p(TWL), "quantity": 1000001},
                    7,
                ],
                "status": "DRAFT",
            },
            ["/lines/0/product_id", "/lines/0/quantity", "/lines/2/product_id", "/lines/2/quantity", "/lines/3", "/status"],
        ),
    }  # fmt: skip


BAD_BODY_IDS = [
    "lines-missing", "lines-empty", "lines-21", "lines-not-array", "lines-object", "lines-null",
    "item-not-object", "item-null", "product-missing", "product-not-uuid", "product-braces", "product-number",
    "product-duplicate", "product-duplicate-uppercase", "quantity-zero", "quantity-negative",
    "quantity-too-large", "quantity-fraction", "quantity-float-integer", "quantity-string",
    "quantity-boolean", "quantity-missing", "quantity-null", "top-level-status", "top-level-order-no",
    "top-level-version", "item-id", "item-key-with-slash", "body-list", "body-string", "body-number",
    "body-null", "several-errors",
]  # fmt: skip


@pytest.mark.parametrize("case", BAD_BODY_IDS)
def test_invalid_create_body_is_400_with_pointers_and_changes_nothing(sales, case):
    browser, token = sales
    body, expected_fields = make_bad_bodies()[case]
    problem = assert_problem(send(browser, token, "post", URL_A, body, new_key()), 400, "INVALID_INPUT")
    assert sorted(error["field"] for error in problem["errors"]) == sorted(expected_fields)
    assert all(error["message"] for error in problem["errors"])
    assert counts() == (0, 0, 0, 0)


def test_malformed_json_is_400(sales):
    browser, token = sales
    problem = assert_problem(send(browser, token, "post", URL_A, Raw("{not json"), new_key()), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == ""
    assert counts() == (0, 0, 0, 0)


def test_twenty_lines_and_quantity_bounds_are_accepted(sales):
    browser, token = sales
    extra = [Product(org_id=ORG_A_ID, sku=f"EXT-{index:02d}", name=f"확장 상품 {index}") for index in range(14)]
    Product.objects.bulk_create(extra)
    skus = list(Product.objects.filter(org_id=ORG_A_ID).order_by("sku").values_list("sku", flat=True))
    assert len(skus) == 20
    quantities = [1, 1000000] * 10
    response = create(browser, token, list(zip(skus, quantities)))
    assert response.status_code == 201
    assert [line["quantity"] for line in response.json()["lines"]] == quantities
    assert [position for _, _, position in line_view(SalesOrder.objects.get())] == list(range(1, 21))


# ---------- 키와 재생 ----------


@pytest.mark.parametrize("key", [None, "", "not-a-uuid", "6fa459ea-ee8a-11f1-b42d-00155d014e9d", str(uuid.UUID(int=0))])
def test_missing_or_malformed_key_is_400_on_the_header_field(sales, key):
    browser, token = sales
    problem = assert_problem(send(browser, token, "post", URL_A, {"lines": lines_of((TWL, 1))}, key), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    assert counts() == (0, 0, 0, 0)


def test_header_error_wins_over_body_error(sales):
    browser, token = sales
    problem = assert_problem(send(browser, token, "post", URL_A, {"lines": []}, "bad"), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]


def test_same_key_and_body_replays_the_same_201_with_one_order(sales):
    browser, token = sales
    key = new_key()
    first = create(browser, token, [(TWL, 1), (MUG, 2)], key)
    second = create(browser, token, [(TWL, 1), (MUG, 2)], key)
    assert first.status_code == second.status_code == 201
    assert first.json() == second.json()
    assert {"id", "order_no"} <= set(second.json())
    assert counts() == (1, 2, 1, 0)


def test_lines_in_another_order_are_a_different_request(sales):
    browser, token = sales
    key = new_key()
    first = create(browser, token, [(TWL, 1), (MUG, 2), (PLW, 3)], key)
    assert first.status_code == 201
    # 품목 순서는 표시 순서(position)라서 같은 키로 순서만 바꾸면 내용이 다른 요청이다.
    second = create(browser, token, [(PLW, 3), (TWL, 1), (MUG, 2)], key)
    assert_problem(second, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert counts() == (1, 3, 1, 0)
    # 같은 순서로 다시 보내면 저장된 최초 응답이 그대로 재생된다.
    third = create(browser, token, [(TWL, 1), (MUG, 2), (PLW, 3)], key)
    assert third.status_code == 201 and third.json() == first.json()


def test_replay_ignores_state_that_changed_after_storing(sales):
    browser, token = sales
    key = new_key()
    first = create(browser, token, [(TWL, 1)], key)
    Product.objects.filter(org_id=ORG_A_ID, sku=TWL).update(name="이름이 바뀐 상품")
    create(browser, token, [(MUG, 1)])
    second = create(browser, token, [(TWL, 1)], key)
    assert second.status_code == 201 and second.json() == first.json()
    assert second.json()["lines"][0]["product"]["name"] == "극세사 수건 40×80 그레이"
    assert counts()[0] == 2


def test_same_key_with_a_different_body_is_a_conflict_and_keeps_the_original(sales):
    browser, token = sales
    key = new_key()
    first = create(browser, token, [(TWL, 1)], key)
    stored = IdempotencyRecord.objects.get()
    conflict = create(browser, token, [(TWL, 2)], key)
    assert_problem(conflict, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert counts() == (1, 1, 1, 0)
    record = IdempotencyRecord.objects.get()
    assert (record.request_hash, record.response_body) == (stored.request_hash, stored.response_body)
    assert create(browser, token, [(TWL, 1)], key).json() == first.json()


def test_body_validation_runs_before_the_stored_result_lookup(sales):
    browser, token = sales
    key = new_key()
    assert create(browser, token, [(TWL, 1)], key).status_code == 201
    bad = send(browser, token, "post", URL_A, {"lines": lines_of((TWL, 0))}, key)
    assert_problem(bad, 400, "INVALID_INPUT")
    assert counts() == (1, 1, 1, 0)


@pytest.mark.django_db(transaction=True)
def test_concurrent_requests_with_the_same_key_create_one_order_and_both_get_201(browser, seeded):
    token = sign_in(browser, "sales-a")
    key = new_key()
    clients = [thread_client(browser) for _ in range(2)]
    responses = run_in_threads([lambda c=c: create(c, token, [(TWL, 4)], key) for c in clients])
    assert [r.status_code for r in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    assert counts() == (1, 1, 1, 0)


def test_key_scope_includes_the_requesting_user(browser, seeded):
    key = new_key()
    for username in ("sales-a", "admin-a"):
        client = Client(enforce_csrf_checks=True)
        token = sign_in(client, username)
        assert create(client, token, [(TWL, 1)], key).status_code == 201
    assert counts() == (2, 2, 2, 0)


def test_replay_after_membership_deactivation_is_not_found(sales):
    browser, token = sales
    key = new_key()
    assert create(browser, token, [(TWL, 1)], key).status_code == 201
    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(is_active=False)
    assert_problem(create(browser, token, [(TWL, 1)], key), 403, "MEMBERSHIP_INACTIVE")
    assert counts() == (1, 1, 1, 0)


def test_replay_after_role_change_to_warehouse_is_forbidden(sales):
    browser, token = sales
    key = new_key()
    assert create(browser, token, [(TWL, 1)], key).status_code == 201
    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(role=Role.WAREHOUSE)
    assert_problem(create(browser, token, [(TWL, 1)], key), 403, "ROLE_REQUIRED")
    assert counts() == (1, 1, 1, 0)


# ---------- 권한과 조직 범위 ----------


def test_other_organizations_product_is_404_without_details_and_stores_nothing(sales):
    browser, token = sales
    foreign = pid("CUP-200-WH", ORG_B_ID)
    body = {"lines": [*lines_of((TWL, 1)), {"product_id": foreign, "quantity": 1}]}
    response = send(browser, token, "post", URL_A, body, new_key())
    problem = assert_problem(response, 404, "NOT_FOUND")
    assert set(problem) == PROBLEM_KEYS
    text = response.content.decode()
    assert foreign not in text and "CUP-200-WH" not in text and "한빛유통" not in text
    assert counts() == (0, 0, 0, 0)
    # 존재하지 않는 상품도 같은 404다.
    unknown = {"lines": [{"product_id": str(uuid.uuid4()), "quantity": 1}]}
    assert_problem(send(browser, token, "post", URL_A, unknown, new_key()), 404, "NOT_FOUND")


def test_non_member_gets_not_found(sales):
    browser, token = sales
    assert_problem(create(browser, token, [("CUP-200-WH", 1)], org_id=ORG_B_ID), 404, "NOT_FOUND")
    assert counts() == (0, 0, 0, 0)


def test_anonymous_is_auth_required(browser, seeded):
    token = csrf(browser)
    assert_problem(create(browser, token, [(TWL, 1)]), 403, "AUTH_REQUIRED")


def test_missing_csrf_is_rejected_before_anything_else(sales):
    browser, _ = sales
    response = browser.post(
        URL_A,
        json.dumps({"lines": lines_of((TWL, 1))}),
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    assert counts() == (0, 0, 0, 0)


# ---------- 원자성 ----------


class FlakyLineManager:
    """OrderLine.objects의 create를 fail_at번째 호출에서 실패시키고 나머지는 실제 매니저로 넘긴다."""

    def __init__(self, real, fail_at):
        self.real, self.fail_at, self.calls = real, fail_at, 0

    def create(self, **kwargs):
        self.calls += 1
        if self.calls == self.fail_at:
            raise RuntimeError("품목 생성 중간에 주입한 오류")
        return self.real.create(**kwargs)

    def __getattr__(self, name):
        return getattr(self.real, name)


def inject_line_failure(monkeypatch, fail_at):
    monkeypatch.setattr(services, "OrderLine", SimpleNamespace(objects=FlakyLineManager(OrderLine.objects, fail_at)))


def test_failure_between_line_inserts_rolls_back_order_lines_and_key(sales, monkeypatch):
    browser, token = sales
    inject_line_failure(monkeypatch, 2)
    browser.raise_request_exception = False
    key = new_key()
    assert_problem(create(browser, token, [(TWL, 1), (MUG, 2), (PLW, 3)], key), 500, "INTERNAL_ERROR")
    assert counts() == (0, 0, 0, 0)
    monkeypatch.undo()
    assert create(browser, token, [(TWL, 1), (MUG, 2), (PLW, 3)], key).status_code == 201
    assert counts() == (1, 3, 1, 0)


def test_failure_during_update_rolls_back_everything(sales, monkeypatch):
    browser, token = sales
    order = create(browser, token, [(TWL, 1), (MUG, 2)]).json()
    before_lines = line_view(SalesOrder.objects.get())
    before = SalesOrder.objects.values().get()
    # TWL은 유지(수정), MUG는 삭제, BSK는 새 품목: BSK 생성이 실패하면 앞선 수정과 삭제도 되돌아야 한다.
    inject_line_failure(monkeypatch, 1)
    browser.raise_request_exception = False
    key = new_key()
    body = {"lines": lines_of((TWL, 9), (BSK, 1)), "version": 1}
    assert_problem(send(browser, token, "patch", patch_url(order["id"]), body, key), 500, "INTERNAL_ERROR")
    assert line_view(SalesOrder.objects.get()) == before_lines
    assert SalesOrder.objects.values().get() == before
    assert counts() == (1, 2, 1, 0)
    monkeypatch.undo()
    assert send(browser, token, "patch", patch_url(order["id"]), body, key).status_code == 200


# ---------- 수정 ----------


def make_draft(browser, token, pairs=((TWL, 2), (MUG, 3), (PLW, 4))):
    return create(browser, token, list(pairs)).json()


def update(browser, token, order_id, pairs, version, key=None, org_id=ORG_A_ID):
    body = {"lines": lines_of(*pairs, org_id=org_id), "version": version}
    return send(browser, token, "patch", patch_url(order_id, org_id), body, key or new_key())


def test_update_replaces_lines_keeping_ids_for_the_same_product(sales):
    browser, token = sales
    order = make_draft(browser, token)
    ids = {line["product"]["sku"]: line["id"] for line in order["lines"]}
    before = balances()

    response = update(browser, token, order["id"], [(PLW, 9), (BSK, 1), (TWL, 5)], 1)

    assert response.status_code == 200
    body = response.json()
    assert body["version"] == 2 and body["status"] == "DRAFT"
    assert body["id"] == order["id"] and body["order_no"] == order["order_no"]
    assert body["created_at"] == order["created_at"]
    assert body["updated_at"] > order["updated_at"] and ISO_Z.match(body["updated_at"])
    assert [(line["product"]["sku"], line["quantity"]) for line in body["lines"]] == [(PLW, 9), (BSK, 1), (TWL, 5)]
    new_ids = {line["product"]["sku"]: line["id"] for line in body["lines"]}
    assert new_ids[PLW] == ids[PLW] and new_ids[TWL] == ids[TWL]
    assert new_ids[BSK] not in ids.values()
    assert line_view(SalesOrder.objects.get()) == [(PLW, 9, 1), (BSK, 1, 2), (TWL, 5, 3)]
    assert not OrderLine.objects.filter(id=ids[MUG]).exists()
    assert counts() == (1, 3, 2, 0)
    assert balances() == before
    assert browser.get(patch_url(order["id"])).json() == body


def test_update_with_identical_content_still_raises_the_version(sales):
    browser, token = sales
    order = make_draft(browser, token)
    same = [(line["product"]["sku"], line["quantity"]) for line in order["lines"]]
    response = update(browser, token, order["id"], same, 1)
    assert response.status_code == 200 and response.json()["version"] == 2
    assert response.json()["lines"] == order["lines"]
    assert response.json()["updated_at"] > order["updated_at"]


def test_update_success_replays_with_the_version_raised_once(sales):
    browser, token = sales
    order = make_draft(browser, token)
    key = new_key()
    first = update(browser, token, order["id"], [(TWL, 7)], 1, key)
    second = update(browser, token, order["id"], [(TWL, 7)], 1, key)
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert SalesOrder.objects.get().version == 2
    assert counts() == (1, 1, 2, 0)

    # 같은 키에 다른 version(다른 요청)은 키 충돌이다.
    assert_problem(update(browser, token, order["id"], [(TWL, 7)], 2, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    # 다른 키로 version 2를 보내면 새 요청이다.
    third = update(browser, token, order["id"], [(TWL, 8)], 2)
    assert third.status_code == 200 and third.json()["version"] == 3


def test_update_lines_in_another_order_are_a_different_request(sales):
    # 리뷰 지적(PR #24): 순서만 바꾼 재전송이 저장된 응답을 재생하면 순서 변경이 반영되지 않은 채 성공으로 보인다.
    browser, token = sales
    order = make_draft(browser, token)
    key = new_key()
    first = update(browser, token, order["id"], [(TWL, 1), (MUG, 2)], 1, key)
    assert first.status_code == 200
    second = update(browser, token, order["id"], [(MUG, 2), (TWL, 1)], 1, key)
    assert_problem(second, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert SalesOrder.objects.get().version == 2
    assert [line["product"]["sku"] for line in first.json()["lines"]] == [TWL, MUG]


def test_wrong_version_is_409_with_exactly_four_keys_and_changes_nothing(sales):
    browser, token = sales
    order = make_draft(browser, token)
    snapshot = (SalesOrder.objects.values().get(), line_view(SalesOrder.objects.get()))
    response = update(browser, token, order["id"], [(BSK, 1)], 5)
    problem = assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    assert set(problem) == PROBLEM_KEYS | CONFLICT_KEYS
    assert {key: problem[key] for key in CONFLICT_KEYS} == {
        "expected_status": "DRAFT",
        "current_status": "DRAFT",
        "provided_version": 5,
        "current_version": 1,
    }
    assert (SalesOrder.objects.values().get(), line_view(SalesOrder.objects.get())) == snapshot


def test_confirmed_order_cannot_be_updated_even_with_the_right_version(sales):
    browser, token = sales
    confirmed = make_order(ORG_A_ID, [(TWL, 2)], status="CONFIRMED")
    response = update(browser, token, confirmed.id, [(MUG, 1)], 1)
    problem = assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    assert {key: problem[key] for key in CONFLICT_KEYS} == {
        "expected_status": "DRAFT",
        "current_status": "CONFIRMED",
        "provided_version": 1,
        "current_version": 1,
    }
    assert line_view(confirmed) == [(TWL, 2, 1)]


def test_state_conflict_wins_over_the_product_check(sales):
    browser, token = sales
    confirmed = make_order(ORG_A_ID, [(TWL, 2)], status="CONFIRMED")
    body = {"lines": [{"product_id": pid("CUP-200-WH", ORG_B_ID), "quantity": 1}], "version": 1}
    assert_problem(send(browser, token, "patch", patch_url(confirmed.id), body, new_key()), 409, "ORDER_STATE_CONFLICT")


def test_stored_409_replays_after_the_state_changes_and_rejects_a_different_body(sales):
    browser, token = sales
    order = make_draft(browser, token)
    key = new_key()
    first = update(browser, token, order["id"], [(BSK, 1)], 9, key)
    assert_problem(first, 409, "ORDER_STATE_CONFLICT")
    # 사이에 주문이 바뀌어도(이제 version 9가 맞다) 저장된 409가 그대로 재생된다.
    SalesOrder.objects.filter(id=order["id"]).update(version=9)
    replay = update(browser, token, order["id"], [(BSK, 1)], 9, key)
    assert replay.status_code == 409
    original, again = first.json(), replay.json()
    assert again["current_version"] == original["current_version"] == 1
    assert again["request_id"] == original["request_id"]
    assert_problem(update(browser, token, order["id"], [(BSK, 2)], 9, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert SalesOrder.objects.get().version == 9
    assert counts() == (1, 3, 2, 0)


@pytest.mark.parametrize(
    "version",
    [None, 0, -1, True, False, "1", 1.0, 1.5, 2147483648],
    ids=["missing", "zero", "negative", "true", "false", "string", "float-integer", "fraction", "too-large"],
)
def test_invalid_version_is_400_on_the_version_field(sales, version):
    browser, token = sales
    order = make_draft(browser, token)
    body = {"lines": lines_of((TWL, 1))}
    if version is not None:
        body["version"] = version
    problem = assert_problem(send(browser, token, "patch", patch_url(order["id"]), body, new_key()), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/version"]
    assert counts() == (1, 3, 1, 0)


def test_largest_version_is_accepted_as_input(sales):
    browser, token = sales
    order = make_draft(browser, token)
    problem = assert_problem(update(browser, token, order["id"], [(TWL, 1)], 2147483647), 409, "ORDER_STATE_CONFLICT")
    assert problem["provided_version"] == 2147483647


@pytest.mark.parametrize("unknown", ["status", "order_no", "id", "confirmed_at"])
def test_update_rejects_unknown_keys(sales, unknown):
    browser, token = sales
    order = make_draft(browser, token)
    body = {"lines": lines_of((TWL, 1)), "version": 1, unknown: "x"}
    problem = assert_problem(send(browser, token, "patch", patch_url(order["id"]), body, new_key()), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == [f"/{unknown}"]


def test_update_reports_line_and_version_errors_together(sales):
    browser, token = sales
    order = make_draft(browser, token)
    body = {"lines": [{"product_id": "x", "quantity": 0}], "version": 0}
    problem = assert_problem(send(browser, token, "patch", patch_url(order["id"]), body, new_key()), 400, "INVALID_INPUT")
    assert sorted(error["field"] for error in problem["errors"]) == [
        "/lines/0/product_id", "/lines/0/quantity", "/version",
    ]  # fmt: skip


def test_update_header_error_wins_and_body_is_validated_before_the_order_lookup(sales):
    browser, token = sales
    missing = patch_url(uuid.uuid4())
    problem = assert_problem(send(browser, token, "patch", missing, {"lines": []}, "bad"), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    # 본문 400이 주문 404보다 먼저다.
    assert_problem(send(browser, token, "patch", missing, {"lines": []}, new_key()), 400, "INVALID_INPUT")
    assert_problem(update(browser, token, uuid.uuid4(), [(TWL, 1)], 1), 404, "NOT_FOUND")


def test_other_organizations_missing_and_malformed_orders_are_404_and_store_no_key(browser, seeded):
    other = Client(enforce_csrf_checks=True)
    other_token = sign_in(other, "admin-b")
    foreign = create(other, other_token, [("CUP-200-WH", 1)], org_id=ORG_B_ID).json()
    before = counts()
    token = sign_in(browser, "sales-a")

    for order_id in (foreign["id"], str(uuid.uuid4()), "not-a-uuid", foreign["id"].upper().replace("-", "")):
        response = update(browser, token, order_id, [(TWL, 1)], 1)
        assert_problem(response, 404, "NOT_FOUND")
    # 조직 B의 주문을 조직 B 경로로 보내도 조직 A의 멤버는 404다.
    assert_problem(update(browser, token, foreign["id"], [("CUP-200-WH", 1)], 1, org_id=ORG_B_ID), 404, "NOT_FOUND")
    assert counts() == before
    assert SalesOrder.objects.get(id=foreign["id"]).version == 1


def test_update_with_another_organizations_product_is_404_and_changes_nothing(sales):
    browser, token = sales
    order = make_draft(browser, token)
    snapshot = (SalesOrder.objects.values().get(), line_view(SalesOrder.objects.get()))
    body = {"lines": [{"product_id": pid("CUP-200-WH", ORG_B_ID), "quantity": 1}], "version": 1}
    key = new_key()
    assert_problem(send(browser, token, "patch", patch_url(order["id"]), body, key), 404, "NOT_FOUND")
    assert (SalesOrder.objects.values().get(), line_view(SalesOrder.objects.get())) == snapshot
    assert counts() == (1, 3, 1, 0)


def test_warehouse_cannot_update(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)])
    token = sign_in(browser, "warehouse-a")
    assert_problem(update(browser, token, order.id, [(MUG, 1)], 1), 403, "ROLE_REQUIRED")
    assert line_view(order) == [(TWL, 1, 1)]
    assert IdempotencyRecord.objects.count() == 0


def test_update_anonymous_csrf_and_methods(sales, browser):
    client, token = sales
    order = make_draft(client, token)
    path = patch_url(order["id"])
    response = client.patch(
        path,
        json.dumps({"lines": lines_of((TWL, 1)), "version": 1}),
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    # 상세의 DELETE는 1.0 초안 삭제다(tests/test_order_delete.py).
    for method in ("put", "post"):
        assert_problem(send(client, token, method, path, {}, new_key()), 405, "METHOD_NOT_ALLOWED")
    for method in ("put", "delete", "patch"):
        assert_problem(send(client, token, method, URL_A, {}, new_key()), 405, "METHOD_NOT_ALLOWED")
    anonymous = Client(enforce_csrf_checks=True)
    assert_problem(send(anonymous, csrf(anonymous), "patch", path, {}, new_key()), 403, "AUTH_REQUIRED")


def test_update_replay_after_membership_deactivation_is_404_and_role_change_is_403(sales):
    browser, token = sales
    order = make_draft(browser, token)
    key = new_key()
    assert update(browser, token, order["id"], [(TWL, 1)], 1, key).status_code == 200
    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(role=Role.WAREHOUSE)
    assert_problem(update(browser, token, order["id"], [(TWL, 1)], 1, key), 403, "ROLE_REQUIRED")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(role=Role.SALES, is_active=False)
    assert_problem(update(browser, token, order["id"], [(TWL, 1)], 1, key), 403, "MEMBERSHIP_INACTIVE")
    assert SalesOrder.objects.get().version == 2


# ---------- 수정 동시성과 잠금 시간 초과 ----------


@pytest.mark.django_db(transaction=True)
def test_concurrent_updates_with_the_same_version_have_one_winner_and_one_409(browser, seeded):
    token = sign_in(browser, "sales-a")
    order = make_draft(browser, token, ((TWL, 1), (MUG, 1)))
    contents = [[(PLW, 5)], [(BSK, 6)]]
    clients = [thread_client(browser) for _ in range(2)]
    responses = run_in_threads(
        [lambda c=c, pairs=pairs: update(c, token, order["id"], pairs, 1) for c, pairs in zip(clients, contents)]
    )

    statuses = sorted(r.status_code for r in responses)
    assert statuses == [200, 409]
    winner = next(i for i, r in enumerate(responses) if r.status_code == 200)
    loser = responses[1 - winner].json()
    assert responses[winner].json()["version"] == 2
    assert loser["code"] == "ORDER_STATE_CONFLICT"
    assert (loser["provided_version"], loser["current_version"]) == (1, 2)
    sku = {0: PLW, 1: BSK}[winner]
    assert [(s, q) for s, q, _ in line_view(SalesOrder.objects.get())] == [(sku, contents[winner][0][1])]
    assert SalesOrder.objects.get().version == 2


@pytest.mark.django_db(transaction=True)
def test_order_row_lock_timeout_is_503_and_the_same_key_works_afterwards(sales, settings):
    browser, token = sales
    order = make_draft(browser, token)
    settings.WRITE_LOCK_TIMEOUT = "300ms"
    snapshot = (SalesOrder.objects.values().get(), line_view(SalesOrder.objects.get()))
    before = counts()
    key = new_key()

    holder = other_connection()
    holder.execute("SELECT 1 FROM sales_salesorder WHERE id = %s FOR UPDATE", [order["id"]])
    try:
        response = update(browser, token, order["id"], [(BSK, 1)], 1, key)
    finally:
        holder.rollback()
        holder.close()

    assert_problem(response, 503, "STORAGE_BUSY")
    assert counts() == before
    assert (SalesOrder.objects.values().get(), line_view(SalesOrder.objects.get())) == snapshot

    retry = update(browser, token, order["id"], [(BSK, 1)], 1, key)
    assert retry.status_code == 200 and retry.json()["version"] == 2
