"""1.0 기능 7 단가와 금액 검증: 주문 품목의 판매 단가, 확정 때 단가 검사(409 UNIT_PRICE_REQUIRED), 상품 기본 판매가, 금액 계산.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 입고의 매입 단가는 test_receipts.py가, reset_demo의 단가 시나리오는
test_reset_demo.py가 맡는다. 금액은 서버가 수량 x 단가로 계산한 정수 원이다(부가세는 다루지 않는다).
"""

import pytest
from django.db import IntegrityError, transaction

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from idempotency.service import canonical_request_hash
from inventory.models import MovementType, StockMovement
from order_helpers import make_order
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
from test_order_confirm import assert_books_balance, confirm, receive_direct, snapshot, stock_of
from test_order_write import BSK, LINE_PRICE, MUG, PLW, TWL, URL_A, balances, counts, create, lines_of, patch_url, pid, send, update
from test_products import BASE_A, ROW_KEYS, edit
from test_receipts import new_key, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db


@pytest.fixture
def sales(browser, seeded):
    return browser, sign_in(browser, "sales-a")


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


def _won_or_none(value):
    return "없음" if value is None else str(value)


def priced_lines(*triples):
    """(sku, 수량, 단가 또는 None) 목록을 요청 품목 배열로. 단가가 None이면 단가 키를 보내지 않는다(옛 모양)."""
    return lines_of(*triples, price=None)


def post_draft(browser, token, triples, key=None):
    return send(browser, token, "post", URL_A, {"lines": priced_lines(*triples)}, key or new_key())


# ---------- 단가 쓰기: 생성과 수정 ----------


def test_create_stores_unit_prices_and_the_server_works_out_every_amount(sales, evidence):
    browser, token = sales

    response = post_draft(browser, token, [(TWL, 120, 8900), (PLW, 30, 32000), (MUG, 48, 7500)])

    assert response.status_code == 201
    body = response.json()
    assert [(line["unit_price"], line["line_amount"]) for line in body["lines"]] == [
        (8900, 1_068_000),
        (32000, 960_000),
        (7500, 360_000),
    ]
    assert body["order_total"] == 2_388_000
    stored = list(OrderLine.objects.filter(order_id=body["id"]).order_by("position").values_list("unit_price", flat=True))
    assert stored == [8900, 32000, 7500]
    # 상세 조회가 같은 본문이다.
    assert browser.get(patch_url(body["id"])).json() == body
    evidence(
        "A16",
        "주문 초안은 품목 단가를 저장하고 응답의 품목 금액(수량 x 단가)과 주문 합계는 서버가 계산한다",
        "201, 금액 1068000 960000 360000, 합계 2388000, 상세 같음",
        f"{response.status_code}, 금액 {' '.join(str(line['line_amount']) for line in body['lines'])}, 합계 {body['order_total']}, "
        f"{'상세 같음' if browser.get(patch_url(body['id'])).json() == body else '상세 다름'}",
    )


def test_a_draft_is_saved_without_prices_and_its_amounts_are_null(sales, evidence):
    browser, token = sales

    omitted = post_draft(browser, token, [(TWL, 2, None)])
    explicit_null = send(
        browser, token, "post", URL_A, {"lines": [{**priced_lines((MUG, 1, None))[0], "unit_price": None}]}, new_key()
    )

    for response in (omitted, explicit_null):
        assert response.status_code == 201
        body = response.json()
        assert [(line["unit_price"], line["line_amount"]) for line in body["lines"]] == [(None, None)]
        assert body["order_total"] is None
    assert not OrderLine.objects.exclude(unit_price=None).exists()
    evidence(
        "A16",
        "초안은 단가가 비어도 저장되고(생략과 null이 같다) 금액과 합계는 null이다",
        "201 201, 단가 null, 금액 null, 합계 null",
        f"{omitted.status_code} {explicit_null.status_code}, 단가 null, 금액 null, 합계 null"
        if all(r.json()["order_total"] is None for r in (omitted, explicit_null))
        else "합계가 null이 아님",
    )


def test_the_total_leaves_out_the_lines_without_a_price(sales):
    browser, token = sales

    body = post_draft(browser, token, [(TWL, 10, 1000), (MUG, 7, None), (PLW, 3, 500)]).json()

    assert [line["line_amount"] for line in body["lines"]] == [10_000, None, 1_500]
    assert body["order_total"] == 11_500


def test_zero_is_a_price_and_the_largest_total_stays_an_exact_integer(sales):
    browser, token = sales

    free = post_draft(browser, token, [(TWL, 5, 0)]).json()
    assert (free["lines"][0]["unit_price"], free["lines"][0]["line_amount"], free["order_total"]) == (0, 0, 0)

    # 수량 1,000,000개 x 단가 100,000,000원 x 20품목 = 2 x 10^15원. JSON 숫자의 안전한 정수 범위(2^53) 안이다.
    products = [Product.objects.get(org_id=ORG_A_ID, sku=sku) for sku in (TWL, MUG, PLW, BSK, "PLT-26-WH", "RUG-120-NV")]
    extra = [Product.objects.create(org_id=ORG_A_ID, sku=f"BIG-{n:02d}", name=f"큰 상품 {n}") for n in range(14)]
    biggest = [
        {"product_id": str(product.id), "quantity": 1_000_000, "unit_price": 100_000_000} for product in [*products, *extra]
    ]
    response = send(browser, token, "post", URL_A, {"lines": biggest}, new_key())
    assert response.status_code == 201
    body = response.json()
    assert len(body["lines"]) == 20
    assert all(line["line_amount"] == 10**14 for line in body["lines"])
    assert body["order_total"] == 20 * 10**14 == 2 * 10**15
    assert body["order_total"] < 2**53


@pytest.mark.parametrize(
    "price",
    [-1, 100_000_001, 2**40, 1.5, 5.0, "5", "8,900", "", True, False, [5], {"v": 5}],
)
def test_an_invalid_unit_price_is_400_on_its_line_and_changes_nothing(sales, price):
    browser, token = sales
    lines = priced_lines((TWL, 1, 1000), (MUG, 1, None))
    lines[1]["unit_price"] = price

    problem = assert_problem(send(browser, token, "post", URL_A, {"lines": lines}, new_key()), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == ["/lines/1/unit_price"]
    assert counts() == (0, 0, 0, 0)


def test_an_invalid_unit_price_on_a_save_is_400_and_the_draft_is_not_touched(sales):
    browser, token = sales
    order = post_draft(browser, token, [(TWL, 2, 1000)]).json()
    before = snapshot()

    body = {"lines": priced_lines((TWL, 2, 1000)), "version": 1}
    body["lines"][0]["unit_price"] = -5
    problem = assert_problem(send(browser, token, "patch", patch_url(order["id"]), body, new_key()), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == ["/lines/0/unit_price"]
    assert snapshot() == before


def test_a_save_replaces_the_prices_with_the_requested_ones_and_keeps_the_line_ids(sales):
    browser, token = sales
    order = post_draft(browser, token, [(TWL, 2, 1000), (MUG, 3, 500)]).json()
    ids = {line["product"]["sku"]: line["id"] for line in order["lines"]}

    # 한 품목은 단가를 바꾸고, 한 품목은 null을 명시해 지운다.
    lines = priced_lines((TWL, 4, 1250), (MUG, 3, None))
    lines[1]["unit_price"] = None
    response = send(browser, token, "patch", patch_url(order["id"]), {"lines": lines, "version": 1}, new_key())

    assert response.status_code == 200
    body = response.json()
    assert {line["product"]["sku"]: line["id"] for line in body["lines"]} == ids
    assert [(line["unit_price"], line["line_amount"]) for line in body["lines"]] == [(1250, 5000), (None, None)]
    assert body["order_total"] == 5000 and body["version"] == 2


def test_a_save_that_leaves_the_unit_price_key_out_keeps_the_saved_price(sales, evidence):
    """단가 기능 전의 번들이 연 화면이 초안을 저장해도(단가 키 없음) 저장된 단가가 지워지지 않는다. 지우려면 null을 명시한다."""
    browser, token = sales
    order = post_draft(browser, token, [(TWL, 2, 8900), (MUG, 3, 500)]).json()

    # 옛 모양 본문: 수량만 고치고 단가 키가 없다. 새로 더한 상품(PLW)은 단가가 없다.
    response = send(
        browser,
        token,
        "patch",
        patch_url(order["id"]),
        {"lines": priced_lines((TWL, 5, None), (MUG, 3, None), (PLW, 1, None)), "version": 1},
        new_key(),
    )

    assert response.status_code == 200
    body = response.json()
    assert [(line["quantity"], line["unit_price"]) for line in body["lines"]] == [(5, 8900), (3, 500), (1, None)]
    assert body["order_total"] == 5 * 8900 + 3 * 500
    # 명시한 null만 지운다.
    lines = priced_lines((TWL, 5, None), (MUG, 3, None), (PLW, 1, None))
    lines[0]["unit_price"] = None
    cleared = send(browser, token, "patch", patch_url(order["id"]), {"lines": lines, "version": 2}, new_key()).json()
    assert [line["unit_price"] for line in cleared["lines"]] == [None, 500, None]
    evidence(
        "A16",
        "수정 본문이 단가 키를 보내지 않으면 저장된 단가를 그대로 두고(새 상품은 단가 없음) 명시한 null만 단가를 지운다",
        "200 단가 8900 500 없음, null 명시 뒤 없음 500 없음",
        f"{response.status_code} 단가 {' '.join('없음' if line['unit_price'] is None else str(line['unit_price']) for line in body['lines'])}, "
        f"null 명시 뒤 {' '.join('없음' if line['unit_price'] is None else str(line['unit_price']) for line in cleared['lines'])}",
    )


def test_an_absent_price_key_and_an_explicit_null_are_different_save_requests(sales):
    browser, token = sales
    order = post_draft(browser, token, [(TWL, 2, 8900)]).json()
    key = new_key()
    absent = {"lines": priced_lines((TWL, 2, None)), "version": 1}
    explicit = {"lines": [{**priced_lines((TWL, 2, None))[0], "unit_price": None}], "version": 1}
    assert send(browser, token, "patch", patch_url(order["id"]), absent, key).status_code == 200
    # 같은 키로 null을 명시하면 다른 요청이다.
    assert_problem(send(browser, token, "patch", patch_url(order["id"]), explicit, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    record = IdempotencyRecord.objects.get(key=key)
    old_shape = {"lines": [{"product_id": pid(TWL), "quantity": 2}], "version": 1}
    assert record.request_hash == canonical_request_hash("PATCH", "orders.update", order["id"], old_shape)
    assert OrderLine.objects.get(order_id=order["id"]).unit_price == 8900


def test_a_new_line_in_a_save_gets_its_price_and_a_removed_one_takes_its_price_with_it(sales):
    browser, token = sales
    order = post_draft(browser, token, [(TWL, 2, 1000), (MUG, 3, 500)]).json()

    body = send(
        browser,
        token,
        "patch",
        patch_url(order["id"]),
        {"lines": priced_lines((PLW, 1, 32000), (TWL, 2, 1000)), "version": 1},
        new_key(),
    ).json()

    assert [(line["product"]["sku"], line["unit_price"]) for line in body["lines"]] == [(PLW, 32000), (TWL, 1000)]
    assert body["order_total"] == 34_000
    assert OrderLine.objects.filter(order_id=order["id"]).count() == 2


# ---------- 멱등 키 ----------


def test_a_body_without_unit_prices_hashes_like_a_body_stored_before_prices_existed(sales):
    """옛 모양(단가 없는) 본문은 단가 기능 전과 같은 해시라, 배포 전에 저장된 키의 재시도가 재생된다."""
    browser, token = sales
    key = new_key()
    first = send(browser, token, "post", URL_A, {"lines": lines_of((TWL, 2), price=None)}, key)
    assert first.status_code == 201
    record = IdempotencyRecord.objects.get(key=key)
    old_shape = {"lines": [{"product_id": pid(TWL), "quantity": 2}]}
    assert record.request_hash == canonical_request_hash("POST", "orders.create", "collection", old_shape)

    # null을 명시한 단가는 생략과 같은 요청이다.
    replay = send(browser, token, "post", URL_A, {"lines": [{**lines_of((TWL, 2), price=None)[0], "unit_price": None}]}, key)
    assert replay.status_code == 201 and replay.json() == first.json()
    assert counts()[0] == 1

    # 수정도 같다.
    order = first.json()
    patch_key = new_key()
    patched = send(
        browser, token, "patch", patch_url(order["id"]), {"lines": lines_of((TWL, 3), price=None), "version": 1}, patch_key
    )
    assert patched.status_code == 200
    old_patch = {"lines": [{"product_id": pid(TWL), "quantity": 3}], "version": 1}
    assert IdempotencyRecord.objects.get(key=patch_key).request_hash == canonical_request_hash(
        "PATCH", "orders.update", order["id"], old_patch
    )


def test_the_same_key_with_another_unit_price_is_a_key_conflict_and_the_same_body_replays(sales):
    browser, token = sales
    key = new_key()
    first = post_draft(browser, token, [(TWL, 2, 1000)], key)
    assert first.status_code == 201

    replay = post_draft(browser, token, [(TWL, 2, 1000)], key)
    assert replay.status_code == 201 and replay.json() == first.json()
    assert_problem(post_draft(browser, token, [(TWL, 2, 1001)], key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_problem(post_draft(browser, token, [(TWL, 2, None)], key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert counts()[0] == 1


# ---------- 확정: 예약 전에 단가를 검사한다 ----------


def test_confirm_with_a_missing_price_is_409_unit_price_required_and_nothing_changes(sales, evidence):
    browser, token = sales
    receive_direct(TWL, 100)
    receive_direct(MUG, 100)
    order = post_draft(browser, token, [(TWL, 5, 8900), (MUG, 2, None), (PLW, 1, None)]).json()
    before = (snapshot(), balances())

    response = confirm(browser, token, order["id"], 1, key=(key := new_key()))

    problem = assert_problem(response, 409, "UNIT_PRICE_REQUIRED")
    lines = {line["product"]["sku"]: line["id"] for line in order["lines"]}
    # 단가가 없는 품목만, 순번(position) 순서로 담긴다.
    assert problem["missing_prices"] == [
        {"line_id": lines[MUG], "sku": MUG, "position": 2},
        {"line_id": lines[PLW], "sku": PLW, "position": 3},
    ]
    # 재고, 원장, 주문은 그대로다. 요청 키만 결과와 함께 저장됐다.
    after_snapshot = snapshot()
    assert after_snapshot[:4] == before[0][:4] and balances() == before[1]
    assert after_snapshot[4] == before[0][4] + 1
    assert SalesOrder.objects.get(id=order["id"]).status == "DRAFT"
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 0
    assert_books_balance()

    # 같은 키 재시도는 같은 409를 재생한다(저장된다).
    replay = confirm(browser, token, order["id"], 1, key=key)
    assert replay.status_code == 409 and replay.json() == problem
    assert snapshot() == after_snapshot
    evidence(
        "A16",
        "단가가 빈 품목이 있는 초안을 확정하면 409 UNIT_PRICE_REQUIRED이고 빈 품목(품목 id, SKU, 순번)을 알리며 재고, 원장, 주문은 변하지 않고 같은 키 재시도는 같은 409다",
        "409 UNIT_PRICE_REQUIRED, 빈 품목 2건(2번 MUG-350-CR, 3번 PLW-5070-BG), 예약 0행, 주문 DRAFT, 재생 같음",
        f"{response.status_code} {problem['code']}, 빈 품목 {len(problem['missing_prices'])}건"
        f"({', '.join(str(row['position']) + '번 ' + row['sku'] for row in problem['missing_prices'])}), "
        f"예약 {StockMovement.objects.filter(type=MovementType.RESERVE).count()}행, 주문 {SalesOrder.objects.get(id=order['id']).status}, "
        f"재생 {'같음' if replay.json() == problem else '다름'}",
    )


def test_the_price_check_runs_before_the_stock_check(sales):
    """재고도 모자라고 단가도 없으면 단가가 먼저다. 예약을 시도하지 않으므로 INSUFFICIENT_STOCK은 나오지 않는다."""
    browser, token = sales
    order = post_draft(browser, token, [(TWL, 5, None)]).json()

    assert_problem(confirm(browser, token, order["id"], 1), 409, "UNIT_PRICE_REQUIRED")


def test_a_draft_with_every_price_confirms_and_the_amounts_stay(sales, evidence):
    browser, token = sales
    receive_direct(TWL, 10)
    receive_direct(MUG, 10)
    order = post_draft(browser, token, [(TWL, 5, 8900), (MUG, 2, 7500)]).json()

    response = confirm(browser, token, order["id"], 1)

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "CONFIRMED" and body["version"] == 2
    assert [(line["unit_price"], line["line_amount"]) for line in body["lines"]] == [(8900, 44_500), (7500, 15_000)]
    assert body["order_total"] == 59_500
    assert stock_of(TWL) == (10, 5)
    assert_books_balance()
    evidence(
        "A16",
        "모든 품목에 단가가 있으면 기존 확정대로 예약하고 응답에 서버가 계산한 금액과 합계가 담긴다",
        "200 CONFIRMED, 금액 44500 15000, 합계 59500, TWL 예약 5",
        f"{response.status_code} {body['status']}, 금액 {' '.join(str(line['line_amount']) for line in body['lines'])}, "
        f"합계 {body['order_total']}, TWL 예약 {stock_of(TWL)[1]}",
    )


def test_after_the_price_is_filled_in_a_new_key_confirms(sales):
    browser, token = sales
    receive_direct(TWL, 10)
    order = post_draft(browser, token, [(TWL, 5, None)]).json()
    assert_problem(confirm(browser, token, order["id"], 1), 409, "UNIT_PRICE_REQUIRED")

    saved = send(
        browser, token, "patch", patch_url(order["id"]), {"lines": priced_lines((TWL, 5, 8900)), "version": 1}, new_key()
    )
    assert saved.status_code == 200 and saved.json()["version"] == 2

    assert confirm(browser, token, order["id"], 2).status_code == 200
    assert stock_of(TWL) == (10, 5)


def test_an_inactive_product_is_reported_before_a_missing_price(sales):
    """사용 안 함 상품은 단가 검사보다 먼저 거절된다(두 검사 모두 예약 전이다)."""
    browser, token = sales
    order = post_draft(browser, token, [(TWL, 1, None)]).json()
    Product.objects.filter(org_id=ORG_A_ID, sku=TWL).update(is_active=False)

    assert_problem(confirm(browser, token, order["id"], 1), 409, "PRODUCT_INACTIVE")


def test_a_price_cannot_change_after_the_confirm(sales, evidence):
    """확정 뒤 품목은 상태 규칙(DRAFT만 수정)으로 잠긴다. 단가를 바꾸는 본문도 같다."""
    browser, token = sales
    receive_direct(TWL, 10)
    order = post_draft(browser, token, [(TWL, 5, 8900)]).json()
    confirmed = confirm(browser, token, order["id"], 1).json()
    before = snapshot()

    response = send(
        browser, token, "patch", patch_url(order["id"]), {"lines": priced_lines((TWL, 5, 1)), "version": confirmed["version"]}, new_key()
    )

    problem = assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    assert (problem["expected_status"], problem["current_status"]) == ("DRAFT", "CONFIRMED")
    assert OrderLine.objects.get(order_id=order["id"]).unit_price == 8900
    after = snapshot()
    assert after[:4] == before[:4]
    assert browser.get(patch_url(order["id"])).json()["lines"][0]["unit_price"] == 8900
    evidence(
        "A16",
        "확정된 주문의 단가를 바꾸는 저장은 409 ORDER_STATE_CONFLICT로 거절되고 단가는 그대로다",
        "409 ORDER_STATE_CONFLICT(기대 DRAFT, 현재 CONFIRMED), 단가 8900 그대로",
        f"{response.status_code} {problem['code']}(기대 {problem['expected_status']}, 현재 {problem['current_status']}), "
        f"단가 {OrderLine.objects.get(order_id=order['id']).unit_price} 그대로",
    )


# ---------- 동시성 ----------


@pytest.mark.django_db(transaction=True)
def test_a_confirm_and_a_save_of_the_price_at_the_same_time_never_confirm_an_unpriced_order(browser, seeded):
    receive_direct(TWL, 10)
    order = make_order(ORG_A_ID, [(TWL, 5)], unit_price=None)
    token = sign_in(browser, "sales-a")
    clients = [thread_client(browser) for _ in range(2)]
    save_body = {"lines": priced_lines((TWL, 5, 8900)), "version": 1}

    save, confirmed = run_in_threads(
        [
            lambda: send(clients[0], token, "patch", patch_url(order.id), save_body, new_key()),
            lambda: confirm(clients[1], token, order.id, 1),
        ]
    )

    # 주문 행 잠금이 둘을 한 줄로 세운다: 저장이 먼저면 확정은 낡은 버전이라 ORDER_STATE_CONFLICT, 확정이 먼저면 단가 없음으로 거절돼 저장이 이어진다.
    assert save.status_code == 200
    assert confirmed.status_code == 409
    assert confirmed.json()["code"] in ("ORDER_STATE_CONFLICT", "UNIT_PRICE_REQUIRED")
    stored = SalesOrder.objects.get(id=order.id)
    assert stored.status == "DRAFT"
    assert OrderLine.objects.get(order=stored).unit_price == 8900
    assert StockMovement.objects.filter(type=MovementType.RESERVE).count() == 0
    assert not SalesOrder.objects.filter(status="CONFIRMED", lines__unit_price__isnull=True).exists()
    assert_books_balance()


# ---------- 조직 격리와 권한 ----------


def test_other_organizations_orders_cannot_be_priced_or_confirmed(browser, seeded):
    token = sign_in(browser, "sales-a")
    other = make_order(ORG_B_ID, [(TWL, 1)], unit_price=None)
    before = snapshot()
    foreign_line = {"product_id": pid(TWL, ORG_B_ID), "quantity": 1, "unit_price": 1}

    patched = send(
        browser,
        token,
        "patch",
        patch_url(other.id, ORG_B_ID),
        {"lines": [foreign_line], "version": 1},
        new_key(),
    )
    confirmed = confirm(browser, token, other.id, 1, org_id=ORG_B_ID)

    # 이 조직의 구성원이 아니면 다른 조직의 경로는 정보 없는 404다.
    assert patched.status_code == 404 and confirmed.status_code == 404
    assert snapshot() == before
    # 자기 조직 경로로 다른 조직의 주문 id를 보내면 정보 없는 404다.
    assert_problem(
        send(browser, token, "patch", patch_url(other.id), {"lines": priced_lines((TWL, 1, 1)), "version": 1}, new_key()), 404, "NOT_FOUND"
    )
    assert OrderLine.objects.get(order=other).unit_price is None


def test_every_role_that_can_read_an_order_sees_its_prices_and_amounts(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 3, 8900), (MUG, 2)], status="CONFIRMED")
    for username in ("admin-a", "sales-a", "warehouse-a"):
        browser.cookies.clear()
        sign_in(browser, username)
        body = browser.get(patch_url(order.id)).json()
        assert [(line["unit_price"], line["line_amount"]) for line in body["lines"]] == [(8900, 26_700), (1000, 2000)], username
        assert body["order_total"] == 28_700, username


def test_a_warehouse_user_cannot_write_prices(browser, seeded):
    token = sign_in(browser, "warehouse-a")

    assert_problem(post_draft(browser, token, [(TWL, 1, 100)]), 403, "ROLE_REQUIRED")
    assert counts() == (0, 0, 0, 0)


# ---------- 상품 기본 판매가 ----------


def test_register_with_a_default_price_and_without(admin):
    browser, token = admin

    priced = send(browser, token, "post", BASE_A, {"sku": "NEW-1", "name": "기본 판매가 있음", "default_price": 12_300}, new_key())
    unpriced = send(browser, token, "post", BASE_A, {"sku": "NEW-2", "name": "기본 판매가 없음"}, new_key())
    explicit_null = send(browser, token, "post", BASE_A, {"sku": "NEW-3", "name": "null", "default_price": None}, new_key())

    assert [r.status_code for r in (priced, unpriced, explicit_null)] == [201, 201, 201]
    assert set(priced.json()) == ROW_KEYS
    assert priced.json()["default_price"] == 12_300
    assert unpriced.json()["default_price"] is None and explicit_null.json()["default_price"] is None
    assert Product.objects.get(org_id=ORG_A_ID, sku="NEW-1").default_price == 12_300


# ---------- 상품 기본 매입가(default_cost) ----------


def test_register_with_a_default_cost_and_without(admin):
    browser, token = admin

    costed = send(browser, token, "post", BASE_A, {"sku": "NEW-1", "name": "기본 매입가 있음", "default_cost": 7_700}, new_key())
    both = send(browser, token, "post", BASE_A, {"sku": "NEW-2", "name": "둘 다", "default_price": 9_900, "default_cost": 0}, new_key())
    plain = send(browser, token, "post", BASE_A, {"sku": "NEW-3", "name": "없음"}, new_key())
    explicit_null = send(browser, token, "post", BASE_A, {"sku": "NEW-4", "name": "null", "default_cost": None}, new_key())

    assert [r.status_code for r in (costed, both, plain, explicit_null)] == [201, 201, 201, 201]
    assert set(costed.json()) == ROW_KEYS
    assert (costed.json()["default_cost"], costed.json()["default_price"]) == (7_700, None)
    assert (both.json()["default_cost"], both.json()["default_price"]) == (0, 9_900)
    assert plain.json()["default_cost"] is None and explicit_null.json()["default_cost"] is None
    assert Product.objects.get(org_id=ORG_A_ID, sku="NEW-1").default_cost == 7_700


@pytest.mark.parametrize("cost", [-1, 100_000_001, 1.5, 5.0, "5", "", True, [5]])
def test_an_invalid_default_cost_is_400_on_the_field_and_nothing_is_created(admin, cost):
    browser, token = admin
    before = Product.objects.count()

    problem = assert_problem(
        send(browser, token, "post", BASE_A, {"sku": "BAD-1", "name": "틀린 값", "default_cost": cost}, new_key()), 400, "INVALID_INPUT"
    )

    assert [error["field"] for error in problem["errors"]] == ["/default_cost"]
    assert Product.objects.count() == before
    product = Product.objects.get(org_id=ORG_A_ID, sku=TWL)
    problem = assert_problem(edit(browser, token, product.id, {"default_cost": cost}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/default_cost"]
    assert Product.objects.get(id=product.id).default_cost == 5600


def test_edit_sets_changes_and_clears_the_default_cost_independently_of_the_default_price(admin, evidence):
    browser, token = admin
    product = Product.objects.get(org_id=ORG_A_ID, sku=TWL)
    make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")  # 이력이 있어 SKU는 잠긴다.
    assert (product.default_price, product.default_cost) == (8900, 5600)

    changed = edit(browser, token, product.id, {"default_cost": 6100})
    kept = edit(browser, token, product.id, {"name": "이름만 바꿈"})
    price_only = edit(browser, token, product.id, {"default_price": 9100})
    cleared = edit(browser, token, product.id, {"default_cost": None})
    listed = browser.get(BASE_A, {"sku": TWL}).json()["results"][0]

    assert changed.status_code == 200 and (changed.json()["default_cost"], changed.json()["default_price"]) == (6100, 8900)
    # 키를 보내지 않으면 기본 매입가는 그대로다. 기본 판매가만 바꿔도 같다.
    assert kept.status_code == 200 and kept.json()["default_cost"] == 6100
    assert price_only.status_code == 200 and (price_only.json()["default_cost"], price_only.json()["default_price"]) == (6100, 9100)
    assert cleared.status_code == 200 and cleared.json()["default_cost"] is None and cleared.json()["default_price"] == 9100
    assert (listed["default_cost"], listed["default_price"]) == (None, 9100)
    assert Product.objects.get(id=product.id).default_cost is None
    evidence(
        "A16",
        "상품의 기본 매입가는 등록과 수정으로 정하고 지울 수 있으며(SKU가 잠긴 상품도) 키를 보내지 않거나 기본 판매가만 바꾸면 그대로다",
        "200 6100, 200 6100(이름만 바꿈), 200 6100(판매가만 바꿈), 200 없음(지움), 목록 없음",
        f"{changed.status_code} {changed.json()['default_cost']}, {kept.status_code} {kept.json()['default_cost']}(이름만 바꿈), "
        f"{price_only.status_code} {price_only.json()['default_cost']}(판매가만 바꿈), "
        f"{cleared.status_code} {_won_or_none(cleared.json()['default_cost'])}(지움), 목록 {_won_or_none(listed['default_cost'])}",
    )


@pytest.mark.parametrize("price", [-1, 100_000_001, 1.5, 5.0, "5", "", True, [5]])
def test_an_invalid_default_price_is_400_on_the_field_and_nothing_is_created(admin, price):
    browser, token = admin
    before = Product.objects.count()

    problem = assert_problem(
        send(browser, token, "post", BASE_A, {"sku": "BAD-1", "name": "틀린 값", "default_price": price}, new_key()), 400, "INVALID_INPUT"
    )

    assert [error["field"] for error in problem["errors"]] == ["/default_price"]
    assert Product.objects.count() == before
    problem = assert_problem(edit(browser, token, Product.objects.get(org_id=ORG_A_ID, sku=TWL).id, {"default_price": price}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/default_price"]


def test_edit_sets_changes_and_clears_the_default_price_even_when_the_sku_is_locked(admin, evidence):
    browser, token = admin
    product = Product.objects.get(org_id=ORG_A_ID, sku=TWL)
    make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")  # 이력이 있어 SKU는 잠긴다.
    assert product.default_price == 8900

    changed = edit(browser, token, product.id, {"default_price": 9100})
    cleared = edit(browser, token, product.id, {"default_price": None})
    kept = edit(browser, token, product.id, {"name": "이름만 바꿈"})

    assert changed.status_code == 200 and changed.json()["default_price"] == 9100
    assert cleared.status_code == 200 and cleared.json()["default_price"] is None
    # 키를 보내지 않으면 기본 판매가는 그대로다(여기서는 앞에서 지운 상태).
    assert kept.status_code == 200 and kept.json()["default_price"] is None
    assert Product.objects.get(id=product.id).default_price is None
    listed = browser.get(BASE_A, {"sku": TWL}).json()["results"][0]
    assert listed["default_price"] is None
    evidence(
        "A16",
        "상품의 기본 판매가는 등록과 수정으로 정하고 지울 수 있으며(SKU가 잠긴 상품도) 키를 보내지 않으면 그대로다",
        "200 9100, 200 없음(지움), 200 없음(이름만 바꿈), 목록 없음",
        f"{changed.status_code} {changed.json()['default_price']}, {cleared.status_code} {_won_or_none(cleared.json()['default_price'])}(지움), "
        f"{kept.status_code} {_won_or_none(kept.json()['default_price'])}(이름만 바꿈), 목록 {_won_or_none(listed['default_price'])}",
    )


def test_the_database_refuses_a_negative_default_price_default_cost_and_unit_price(seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)])
    for model, filter_, field in (
        (Product, {"org_id": ORG_A_ID, "sku": TWL}, "default_price"),
        (Product, {"org_id": ORG_A_ID, "sku": TWL}, "default_cost"),
        (OrderLine, {"order": order}, "unit_price"),
    ):
        with pytest.raises(IntegrityError), transaction.atomic():
            model.objects.filter(**filter_).update(**{field: -1})


def test_changing_the_default_price_never_changes_a_saved_order_line(admin):
    browser, token = admin
    order = make_order(ORG_A_ID, [(TWL, 2, 7777)])
    product = Product.objects.get(org_id=ORG_A_ID, sku=TWL)

    assert edit(browser, token, product.id, {"default_price": 1}).status_code == 200

    assert OrderLine.objects.get(order=order).unit_price == 7777


def test_the_stock_balance_rows_carry_the_default_price_for_the_sku_picker(browser, seeded):
    sign_in(browser, "sales-a")
    Product.objects.filter(org_id=ORG_A_ID, sku=MUG).update(default_price=None)

    rows = browser.get(f"/api/v1/organizations/{ORG_A_ID}/stock-balances/", {"page_size": 100}).json()["results"]

    by_sku = {row["product"]["sku"]: row["default_price"] for row in rows}
    assert by_sku[TWL] == 8900 and by_sku[MUG] is None and by_sku[PLW] == 32000
    # 기본 매입가도 같은 행에 있다(입고 화면이 매입 단가를 채운다). 판매가와 따로 읽힌다.
    costs = {row["product"]["sku"]: row["default_cost"] for row in rows}
    assert costs[TWL] == 5600 and costs[MUG] == 4700 and costs[PLW] == 20500
    # 상품 투영(id, sku, name)에는 넣지 않는다: 행에 있다.
    assert set(rows[0]["product"]) == {"id", "sku", "name"}
    # 다른 조직의 기본 판매가는 보이지 않는다(조직마다 따로 쓴다).
    other = browser.get(f"/api/v1/organizations/{ORG_B_ID}/stock-balances/")
    assert other.status_code == 404
