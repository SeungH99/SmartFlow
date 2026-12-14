"""1.0 기능 4 주문의 거래처: 초안 생성과 수정에서 선택(선택 항목), 응답과 목록의 거래처, 목록 검색의 거래처 이름.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 거래처는 같은 조직의 것만 붙고(DB 복합 FK도 막는다),
사용 안 함 거래처는 새로 고를 수 없다. 이미 붙은 거래처는 사용 안 함이 돼도 그대로 남고 그대로 다시 저장할 수 있다.
"""

import uuid

import pytest
from django.db import IntegrityError, transaction

from customers.models import Customer
from idempotency.models import IdempotencyRecord
from order_helpers import make_order
from sales.models import OrderLine, OrderStatus, SalesOrder

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_confirm import confirm, receive_direct
from test_order_write import LINE_PRICE, MUG, TWL, URL_A, URL_B, lines_of, patch_url, send
from test_receipts import new_key, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

HAEDEN = "해든유통(가상)"
MOA = "모아마트 본점(가상)"
INACTIVE = "우리집 인테리어(가상)"
REF_KEYS = {"id", "name", "is_active"}


def customer_of(name, org_id=ORG_A_ID):
    return Customer.objects.get(org_id=org_id, name=name)


def create(client, token, customer=None, key=None, org_id=ORG_A_ID, omit=False, pairs=((TWL, 2),), price=LINE_PRICE):
    body = {"lines": lines_of(*pairs, org_id=org_id, price=price)}
    if not omit:
        body["customer_id"] = None if customer is None else str(customer.id) if isinstance(customer, Customer) else customer
    return send(client, token, "post", URL_A if org_id == ORG_A_ID else URL_B, body, key or new_key())


def update(client, token, order_id, version, customer=..., pairs=((TWL, 2),), key=None):
    body = {"lines": lines_of(*pairs), "version": version}
    if customer is not ...:
        body["customer_id"] = None if customer is None else str(customer.id) if isinstance(customer, Customer) else customer
    return send(client, token, "patch", patch_url(order_id), body, key or new_key())


@pytest.fixture
def sales(browser, seeded):
    return browser, sign_in(browser, "sales-a")


# ---------- 생성 ----------


def test_create_with_a_customer_returns_it_in_the_detail_and_the_list(sales, evidence):
    browser, token = sales
    customer = customer_of(HAEDEN)

    response = create(browser, token, customer)

    assert response.status_code == 201
    body = response.json()
    assert body["customer"] == {"id": str(customer.id), "name": HAEDEN, "is_active": True}
    assert set(body["customer"]) == REF_KEYS
    assert SalesOrder.objects.get(id=body["id"]).customer_id == customer.id
    detail = browser.get(patch_url(body["id"])).json()
    assert detail["customer"] == body["customer"]
    row = browser.get(URL_A).json()["results"][0]
    assert row["id"] == body["id"] and row["customer"] == body["customer"]
    evidence(
        "A14",
        "거래처를 붙여 만든 초안은 응답, 상세, 목록 행에 같은 거래처(id, 이름, 사용 여부)를 담는다",
        "201 해든유통(가상), 상세 같음, 목록 같음",
        f"{response.status_code} {body['customer']['name']}, 상세 {'같음' if detail['customer'] == body['customer'] else '다름'}, "
        f"목록 {'같음' if row['customer'] == body['customer'] else '다름'}",
    )


@pytest.mark.parametrize("omit", [True, False])
def test_create_without_a_customer_is_allowed_and_confirms_with_no_customer(sales, omit, evidence):
    browser, token = sales
    receive_direct(TWL, 5)

    response = create(browser, token, None, omit=omit)

    assert response.status_code == 201
    body = response.json()
    assert body["customer"] is None
    assert SalesOrder.objects.get(id=body["id"]).customer_id is None
    assert browser.get(URL_A).json()["results"][0]["customer"] is None
    confirmed = confirm(browser, token, body["id"], 1)
    assert confirmed.status_code == 200 and confirmed.json()["customer"] is None
    if omit:
        evidence(
            "A14",
            "거래처 없이도 초안이 저장되고 확정된다(거래처는 선택 항목이다)",
            "201 거래처 없음, 확정 200 거래처 없음",
            f"{response.status_code} {'거래처 없음' if body['customer'] is None else '거래처 있음'}, "
            f"확정 {confirmed.status_code} {'거래처 없음' if confirmed.json()['customer'] is None else '거래처 있음'}",
        )


def test_a_draft_with_a_customer_confirms_and_the_customer_stays_on_the_order(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    order = create(browser, token, customer_of(HAEDEN)).json()

    confirmed = confirm(browser, token, order["id"], 1)

    assert confirmed.status_code == 200 and confirmed.json()["customer"]["name"] == HAEDEN


def test_another_organizations_customer_is_a_404_and_nothing_is_stored(sales, evidence):
    browser, token = sales
    foreign = customer_of("미소유통(가상)", ORG_B_ID)
    before = SalesOrder.objects.count(), OrderLine.objects.count(), IdempotencyRecord.objects.count()

    response = create(browser, token, foreign)

    problem = assert_problem(response, 404, "NOT_FOUND")
    assert "미소유통" not in str(problem)
    assert (SalesOrder.objects.count(), OrderLine.objects.count(), IdempotencyRecord.objects.count()) == before
    evidence(
        "A14",
        "다른 조직의 거래처를 붙인 주문은 정보 없는 404이고 주문, 품목, 멱등 키가 남지 않는다",
        "404 NOT_FOUND, 행 불변",
        f"{response.status_code} {problem['code']}, 행 "
        f"{'불변' if (SalesOrder.objects.count(), OrderLine.objects.count(), IdempotencyRecord.objects.count()) == before else '변함'}",
    )


def test_an_unknown_customer_id_is_a_404(sales):
    browser, token = sales
    assert_problem(create(browser, token, str(uuid.uuid4())), 404, "NOT_FOUND")


@pytest.mark.parametrize("value", ["not-a-uuid", 5, True, ["x"], "", "6B6D3A52-4F0C-4E8B-9C57-2D1A8E9F0B34x"])
def test_malformed_customer_id_is_400_with_a_json_pointer(sales, value):
    browser, token = sales
    problem = assert_problem(create(browser, token, value), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/customer_id"]


def test_an_inactive_customer_cannot_be_chosen_for_a_new_draft(sales, evidence):
    browser, token = sales
    before = SalesOrder.objects.count()

    response = create(browser, token, customer_of(INACTIVE))

    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/customer_id"]
    assert SalesOrder.objects.count() == before
    evidence(
        "A14",
        "사용 안 함 거래처를 새로 고르면 400이고 /customer_id에 연결되며 주문이 남지 않는다",
        "400 INVALID_INPUT /customer_id, 주문 불변",
        f"{response.status_code} {problem['code']} {problem['errors'][0]['field']}, 주문 {'불변' if SalesOrder.objects.count() == before else '변함'}",
    )


def test_the_database_refuses_another_organizations_customer_even_without_the_service(seeded):
    foreign = customer_of("미소유통(가상)", ORG_B_ID)
    with pytest.raises(IntegrityError):
        with transaction.atomic():
            make_order(ORG_A_ID, [(TWL, 1)], customer=foreign)
    own = make_order(ORG_A_ID, [(TWL, 1)], customer=customer_of(HAEDEN))
    assert own.customer.name == HAEDEN


def test_same_key_replays_and_a_different_customer_under_the_same_key_is_a_key_conflict(sales):
    browser, token = sales
    key = new_key()
    first = create(browser, token, customer_of(HAEDEN), key=key)
    replay = create(browser, token, customer_of(HAEDEN), key=key)
    other = create(browser, token, customer_of(MOA), key=key)

    assert first.status_code == replay.status_code == 201 and first.json() == replay.json()
    assert_problem(other, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert SalesOrder.objects.filter(customer=customer_of(HAEDEN)).count() == 1


# ---------- 수정 ----------


def test_update_sets_changes_and_clears_the_customer(sales):
    browser, token = sales
    order = create(browser, token, None).json()

    set_ = update(browser, token, order["id"], 1, customer_of(HAEDEN))
    assert set_.status_code == 200 and set_.json()["customer"]["name"] == HAEDEN and set_.json()["version"] == 2
    changed = update(browser, token, order["id"], 2, customer_of(MOA))
    assert changed.status_code == 200 and changed.json()["customer"]["name"] == MOA
    cleared = update(browser, token, order["id"], 3, None)
    assert cleared.status_code == 200 and cleared.json()["customer"] is None
    assert SalesOrder.objects.get(id=order["id"]).customer_id is None


def test_update_without_customer_id_keeps_the_customer(sales):
    browser, token = sales
    order = create(browser, token, customer_of(HAEDEN)).json()

    kept = update(browser, token, order["id"], 1, pairs=((TWL, 3), (MUG, 1)))

    assert kept.status_code == 200 and kept.json()["customer"]["name"] == HAEDEN
    assert [line["quantity"] for line in kept.json()["lines"]] == [3, 1]


def test_update_rejects_another_organizations_and_inactive_customers_without_changing_the_draft(sales):
    browser, token = sales
    order = create(browser, token, customer_of(HAEDEN)).json()
    before = SalesOrder.objects.get(id=order["id"]).version

    foreign = update(browser, token, order["id"], 1, customer_of("미소유통(가상)", ORG_B_ID))
    inactive = update(browser, token, order["id"], 1, customer_of(INACTIVE))

    assert_problem(foreign, 404, "NOT_FOUND")
    problem = assert_problem(inactive, 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/customer_id"]
    saved = SalesOrder.objects.get(id=order["id"])
    assert (saved.version, saved.customer_id) == (before, customer_of(HAEDEN).id)


def test_a_customer_that_went_inactive_stays_on_the_order_and_can_be_saved_again(sales, evidence):
    browser, token = sales
    order = create(browser, token, customer_of(HAEDEN)).json()
    Customer.objects.filter(org_id=ORG_A_ID, name=HAEDEN).update(is_active=False)

    detail = browser.get(patch_url(order["id"])).json()
    again = update(browser, token, order["id"], 1, customer_of(HAEDEN), pairs=((TWL, 4),))
    other = update(browser, token, order["id"], 2, customer_of(MOA))
    back = update(browser, token, order["id"], 3, customer_of(HAEDEN))

    assert detail["customer"] == {"id": str(customer_of(HAEDEN).id), "name": HAEDEN, "is_active": False}
    assert again.status_code == 200 and again.json()["customer"]["is_active"] is False
    assert other.status_code == 200 and other.json()["customer"]["name"] == MOA
    # 다른 거래처로 바꾼 뒤에는 사용 안 함이 된 거래처를 다시 고를 수 없다.
    assert_problem(back, 400, "INVALID_INPUT")
    evidence(
        "A14",
        "주문에 이미 붙은 거래처가 사용 안 함이 돼도 이름이 그대로 보이고 같은 거래처로 다시 저장된다. 다른 곳으로 옮기면 다시 고를 수 없다",
        "상세 사용 안 함, 다시 저장 200, 옮기기 200, 되돌리기 400",
        f"상세 {'사용 안 함' if detail['customer']['is_active'] is False else '사용'}, 다시 저장 {again.status_code}, "
        f"옮기기 {other.status_code}, 되돌리기 {back.status_code}",
    )


def test_update_with_a_stale_version_is_a_409_and_does_not_move_the_customer(sales):
    browser, token = sales
    order = create(browser, token, customer_of(HAEDEN)).json()

    stale = update(browser, token, order["id"], 5, customer_of(MOA))

    assert_problem(stale, 409, "ORDER_STATE_CONFLICT")
    assert SalesOrder.objects.get(id=order["id"]).customer_id == customer_of(HAEDEN).id


def test_a_confirmed_order_cannot_change_its_customer(sales):
    browser, token = sales
    receive_direct(TWL, 5)
    order = create(browser, token, customer_of(HAEDEN)).json()
    assert confirm(browser, token, order["id"], 1).status_code == 200

    assert_problem(update(browser, token, order["id"], 2, customer_of(MOA)), 409, "ORDER_STATE_CONFLICT")
    assert SalesOrder.objects.get(id=order["id"]).customer_id == customer_of(HAEDEN).id


def test_renaming_a_customer_shows_the_new_name_on_its_orders(sales):
    browser, token = sales
    order = create(browser, token, customer_of(HAEDEN)).json()
    Customer.objects.filter(org_id=ORG_A_ID, name=HAEDEN).update(name="해든유통 본점")

    assert browser.get(patch_url(order["id"])).json()["customer"]["name"] == "해든유통 본점"
    assert browser.get(URL_A).json()["results"][0]["customer"]["name"] == "해든유통 본점"


# ---------- 목록과 검색 ----------


def test_list_rows_carry_the_customer_or_null_and_the_query_count_does_not_grow(browser, seeded, django_assert_num_queries):
    sign_in(browser, "sales-a")
    haeden, moa = customer_of(HAEDEN), customer_of(MOA)
    make_order(ORG_A_ID, [(TWL, 1)], customer=haeden)
    make_order(ORG_A_ID, [(MUG, 1)])
    with django_assert_num_queries(6):  # 세션, 사용자, 멤버십, 건수, 쪽의 키, 쪽의 행
        rows = browser.get(URL_A).json()["results"]
    assert sorted((row["customer"] or {}).get("name", "-") for row in rows) == ["-", HAEDEN]
    for number in range(5):
        make_order(ORG_A_ID, [(TWL, 1)], customer=moa if number % 2 else haeden)
    with django_assert_num_queries(6):
        assert len(browser.get(URL_A).json()["results"]) == 7


def test_list_search_finds_orders_by_customer_name(browser, seeded, evidence):
    sign_in(browser, "sales-a")
    haeden, moa = customer_of(HAEDEN), customer_of(MOA)
    first = make_order(ORG_A_ID, [(TWL, 1), (MUG, 1)], customer=haeden, order_no="SO-2026-000101")
    second = make_order(ORG_A_ID, [(MUG, 2)], customer=moa, order_no="SO-2026-000102")
    third = make_order(ORG_A_ID, [(MUG, 3)], order_no="SO-2026-000103")

    by_name = browser.get(URL_A, {"q": "해든"}).json()
    by_part = browser.get(URL_A, {"q": "마트 본"}).json()
    by_suffix = browser.get(URL_A, {"q": "(가상)"}).json()
    by_sku = browser.get(URL_A, {"q": "MUG-350"}).json()
    by_number = browser.get(URL_A, {"q": "SO-2026-000103"}).json()
    nothing = browser.get(URL_A, {"q": "없는거래처"}).json()

    assert [row["id"] for row in by_name["results"]] == [str(first.id)]
    assert [row["id"] for row in by_part["results"]] == [str(second.id)]
    assert {row["id"] for row in by_suffix["results"]} == {str(first.id), str(second.id)}
    # 품목이 여럿 맞거나 거래처와 품목이 함께 맞아도 주문은 한 번만 나온다.
    assert {row["id"] for row in by_sku["results"]} == {str(first.id), str(second.id), str(third.id)}
    assert by_sku["count"] == 3
    assert [row["id"] for row in by_number["results"]] == [str(third.id)]
    assert nothing["count"] == 0
    evidence(
        "A14",
        "주문 목록 검색은 거래처 이름 부분 일치로도 주문을 찾고 거래처 없는 주문은 거래처 검색에 걸리지 않는다",
        "해든 1건, 마트 본 1건, (가상) 2건, 없는거래처 0건",
        f"해든 {by_name['count']}건, 마트 본 {by_part['count']}건, (가상) {by_suffix['count']}건, 없는거래처 {nothing['count']}건",
    )


def test_list_search_treats_like_wildcards_in_the_customer_name_as_plain_text(browser, seeded):
    sign_in(browser, "sales-a")
    Customer.objects.filter(org_id=ORG_A_ID, name=HAEDEN).update(name="50% 할인몰")
    order = make_order(ORG_A_ID, [(TWL, 1)], customer=customer_of("50% 할인몰"))
    make_order(ORG_A_ID, [(TWL, 1)], customer=customer_of(MOA))

    assert [row["id"] for row in browser.get(URL_A, {"q": "%"}).json()["results"]] == [str(order.id)]
    assert browser.get(URL_A, {"q": "_"}).json()["results"] == []


def test_list_search_never_reads_another_organizations_customer_names(browser, seeded):
    sign_in(browser, "admin-b")
    make_order(ORG_A_ID, [(TWL, 1)], customer=customer_of(HAEDEN))
    assert browser.get(URL_B, {"q": "해든"}).json()["count"] == 0


def test_cancelled_and_shipped_orders_keep_the_customer_too(browser, seeded):
    sign_in(browser, "sales-a")
    haeden = customer_of(HAEDEN)
    shipped = make_order(ORG_A_ID, [(TWL, 1)], status="SHIPPED", customer=haeden)
    cancelled = make_order(ORG_A_ID, [(MUG, 1)], status="CANCELLED", customer=haeden)

    for order in (shipped, cancelled):
        assert browser.get(patch_url(order.id)).json()["customer"]["name"] == HAEDEN


@pytest.mark.django_db(transaction=True)
def test_deactivating_a_customer_and_saving_a_draft_with_it_race_without_a_deadlock(browser, seeded):
    token = sign_in(browser, "admin-a")
    target = customer_of(HAEDEN)
    clients = [thread_client(browser) for _ in range(2)]

    created, deactivated = run_in_threads(
        [
            lambda: create(clients[0], token, target),
            lambda: send(clients[1], token, "patch", f"/api/v1/organizations/{ORG_A_ID}/customers/{target.id}/", {"is_active": False}, new_key()),
        ]
    )

    assert deactivated.status_code == 200
    target.refresh_from_db()
    assert target.is_active is False
    # 저장이 먼저 끝나면 거래처가 주문에 붙은 채 남고(201), 사용 안 함이 먼저면 거절된다(400). 어느 쪽이든 500이나 교착은 없다.
    assert created.status_code in (201, 400)
    attached = SalesOrder.objects.filter(customer_id=target.id).count()
    assert attached == (1 if created.status_code == 201 else 0)


# ---------- 검토 반영: 멱등 해시 호환, 검색어 검사, 이름 비교 ----------


def test_create_without_a_customer_hashes_like_a_body_stored_before_customers_existed(sales):
    from idempotency.service import canonical_request_hash

    browser, token = sales
    key = new_key()
    first = create(browser, token, None, key=key, omit=True, price=None)
    assert first.status_code == 201
    record = IdempotencyRecord.objects.get(key=key)
    # 배포 전에 저장된 요청의 정규 본문은 {"lines": [...]}뿐이었다. 같은 해시여야 그 키의 재시도가 재생된다.
    old_shape = {"lines": [{"product_id": line["product_id"], "quantity": line["quantity"]} for line in lines_of((TWL, 2))]}
    assert record.request_hash == canonical_request_hash("POST", "orders.create", "collection", old_shape)
    # 거래처 null을 명시한 요청과 생략한 요청은 같은 요청이다.
    replay = create(browser, token, None, key=key, price=None)
    assert replay.status_code == 201 and replay.json() == first.json()
    assert SalesOrder.objects.count() == 1


def test_update_keeps_omitted_and_null_customer_apart_in_the_hash(sales):
    browser, token = sales
    order = create(browser, token, customer_of(HAEDEN)).json()
    key = new_key()
    kept = update(browser, token, order["id"], 1, key=key)
    cleared = update(browser, token, order["id"], 2, None, key=key)
    assert kept.status_code == 200 and kept.json()["customer"]["name"] == HAEDEN
    assert_problem(cleared, 409, "IDEMPOTENCY_KEY_CONFLICT")


@pytest.mark.parametrize("q", ["\x00", "가" * 201, "해든\x00"])
def test_list_search_rejects_nul_and_over_long_text(browser, seeded, q):
    sign_in(browser, "sales-a")
    problem = assert_problem(browser.get(URL_A, {"q": q}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/q"]


def test_list_search_trims_the_text_and_an_empty_one_means_no_search(browser, seeded):
    sign_in(browser, "sales-a")
    order = make_order(ORG_A_ID, [(TWL, 1)], customer=customer_of(HAEDEN))
    assert [row["id"] for row in browser.get(URL_A, {"q": "  해든  "}).json()["results"]] == [str(order.id)]
    assert browser.get(URL_A, {"q": "   "}).json()["count"] == 1
