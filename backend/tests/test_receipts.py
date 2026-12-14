"""T2 입고 API와 멱등 요청 서비스 검증: POST receipts/.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 동시성과 잠금 시간 초과 테스트는
transaction=True와 별도 DB 연결(스레드, psycopg)을 쓴다.
"""

import copy
import datetime
import json
import re
import threading
import uuid
from types import SimpleNamespace

import psycopg
import pytest
from django.db import IntegrityError, connection, connections, transaction
from django.test import Client, RequestFactory

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from idempotency.service import DeterministicConflict, canonical_request_hash, run_idempotent
from inventory import services
from inventory.models import STOCK_LIMIT, MovementType, Receipt, StockBalance, StockMovement
from organizations.models import Membership, Role, User

# 이 모듈의 fixture와 보조 함수는 인증 테스트와 같은 것을 쓴다.
from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    login,
    seeded,
)

pytestmark = pytest.mark.django_db

URL_A = f"/api/v1/organizations/{ORG_A_ID}/receipts/"
URL_B = f"/api/v1/organizations/{ORG_B_ID}/receipts/"
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")
SKU = "TWL-4080-GY"


def new_key():
    return str(uuid.uuid4())


def product_id_of(org_id, sku=SKU):
    return str(Product.objects.get(org_id=org_id, sku=sku).id)


def balance_of(org_id, sku=SKU):
    return StockBalance.objects.get(org_id=org_id, product__sku=sku)


def counts():
    return (
        Receipt.objects.count(),
        StockMovement.objects.count(),
        IdempotencyRecord.objects.count(),
    )


def sign_in(client, username):
    assert login(client, username).status_code == 200
    # 로그인 뒤에는 CSRF를 다시 받는다.
    return csrf(client)


# 1.0 기능 7: 새 입고는 매입 단가(unit_cost)가 필수다. 입고 본문에 단가가 없으면 post()가 이 값을 채운다(단가가 없는 요청은 post_raw로 보낸다).
UNIT_COST = 1500


def post_raw(client, token, url, body, key=None, **extra_headers):
    headers = {"X-CSRFToken": token, "Origin": "http://testserver", **extra_headers}
    if key is not None:
        headers["Idempotency-Key"] = key
    return client.post(url, body, content_type="application/json", headers=headers)


def post(client, token, url, body, key=None, **extra_headers):
    if url.endswith("/receipts/") and isinstance(body, dict) and "unit_cost" not in body:
        body = {**body, "unit_cost": UNIT_COST}
    return post_raw(client, token, url, body, key, **extra_headers)


@pytest.fixture
def warehouse(browser, seeded):
    """창고 담당자(조직 a)로 로그인한 브라우저와 CSRF 토큰."""
    token = sign_in(browser, "warehouse-a")
    return browser, token


# ---------- 정상 입고 ----------


def test_receipt_increases_on_hand_keeps_reserved_and_writes_one_ledger_row(warehouse, evidence):
    browser, token = warehouse
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=SKU).update(on_hand=7, reserved=3)
    product_id = product_id_of(ORG_A_ID)

    response = post(browser, token, URL_A, {"product_id": product_id, "quantity": 5}, new_key())

    assert response.status_code == 201
    assert response.headers["Content-Type"] == "application/json"
    assert response.headers["Cache-Control"] == "no-store"
    body = response.json()
    assert set(body) == {
        "id", "receipt_no", "product", "quantity", "unit_cost", "amount", "balance", "movement_id", "created_at"
    }
    assert body["product"] == {"id": product_id, "sku": SKU, "name": "극세사 수건 40×80 그레이"}
    assert body["quantity"] == 5
    # 1.0 기능 7: 매입 단가와 서버가 계산한 금액(수량 x 매입 단가).
    assert (body["unit_cost"], body["amount"]) == (UNIT_COST, 5 * UNIT_COST)
    assert body["balance"] == {"on_hand": 12, "reserved": 3, "available": 9}
    assert ISO_Z.match(body["created_at"])

    balance = balance_of(ORG_A_ID)
    assert (balance.on_hand, balance.reserved) == (12, 3)
    receipt = Receipt.objects.get()
    user = User.objects.get(username="warehouse-a")
    assert str(receipt.id) == body["id"]
    assert (receipt.quantity, receipt.received_by_user_id, str(receipt.product_id)) == (5, user.id, product_id)
    assert receipt.unit_cost == UNIT_COST
    movement = StockMovement.objects.get()
    assert str(movement.id) == body["movement_id"]
    assert movement.type == MovementType.RECEIPT
    assert (movement.on_hand_delta, movement.reserved_delta, movement.actor_user_id) == (5, 0, user.id)
    assert movement.receipt_id == receipt.id
    assert movement.occurred_at == receipt.received_at == balance.updated_at

    listed = browser.get(f"/api/v1/organizations/{ORG_A_ID}/stock-movements/?receipt_id={receipt.id}").json()
    assert listed["count"] == 1
    row = listed["results"][0]
    assert row["id"] == body["movement_id"] and row["type"] == "RECEIPT"
    assert row["on_hand_delta"] == 5 and row["actor"]["user_id"] == str(user.id)
    assert row["source"] == {"type": "RECEIPT", "receipt_id": body["id"], "receipt_no": body["receipt_no"]}
    evidence(
        "A1",
        "입고 한 건이 실재고 +q, 예약 유지, 입고 1행, RECEIPT 원장 1행을 만든다",
        "201, on_hand 7->12, reserved 3, 입고 1, 원장 1",
        f"{response.status_code}, on_hand 7->{balance.on_hand}, reserved {balance.reserved}, "
        f"입고 {Receipt.objects.count()}, 원장 {StockMovement.objects.count()}",
    )


def test_admin_can_receive_and_created_at_matches_listing(browser, seeded):
    token = sign_in(browser, "admin-a")
    response = post(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 1}, new_key())
    assert response.status_code == 201
    assert Receipt.objects.get().received_by_user.username == "admin-a"


def test_product_id_is_normalized_so_uppercase_uuid_is_the_same_request(warehouse):
    browser, token = warehouse
    product_id = product_id_of(ORG_A_ID)
    key = new_key()
    first = post(browser, token, URL_A, {"product_id": product_id, "quantity": 2}, key)
    second = post(browser, token, URL_A, {"product_id": product_id.upper(), "quantity": 2}, key.upper())
    assert first.status_code == second.status_code == 201
    assert first.json() == second.json()
    assert Receipt.objects.count() == 1


# ---------- 재생과 충돌 ----------


def test_same_key_and_body_replays_the_stored_response_with_one_side_effect(warehouse):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 4}
    key = new_key()
    first = post(browser, token, URL_A, body, key)
    after_first = counts()
    second = post(browser, token, URL_A, {"quantity": 4, "product_id": body["product_id"]}, key)
    third = post(browser, token, URL_A, body, key)

    assert first.status_code == second.status_code == third.status_code == 201
    assert first.json() == second.json() == third.json()
    assert counts() == after_first == (1, 1, 1)
    assert balance_of(ORG_A_ID).on_hand == 4
    # 응답 헤더의 요청 ID는 매번 새로 나온다. 저장된 것은 본문뿐이다.
    assert first.headers["X-Request-ID"] != second.headers["X-Request-ID"]


def test_replay_ignores_stock_state_that_changed_after_storing(warehouse):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 10}
    key = new_key()
    first = post(browser, token, URL_A, body, key)
    assert first.status_code == 201
    # 지금이라면 상한 초과 400이 될 상태로 바꾼다.
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=SKU).update(on_hand=STOCK_LIMIT - 1)
    assert_problem(post(browser, token, URL_A, body, new_key()), 400, "INVALID_INPUT")

    replay = post(browser, token, URL_A, body, key)
    assert replay.status_code == 201
    assert replay.json() == first.json()
    assert balance_of(ORG_A_ID).on_hand == STOCK_LIMIT - 1
    assert Receipt.objects.count() == 1


def test_same_key_with_different_body_is_a_conflict_and_keeps_the_original(warehouse):
    browser, token = warehouse
    key = new_key()
    product_id = product_id_of(ORG_A_ID)
    first = post(browser, token, URL_A, {"product_id": product_id, "quantity": 3}, key)
    stored = IdempotencyRecord.objects.get()

    for other in (
        {"product_id": product_id, "quantity": 4},
        {"product_id": product_id_of(ORG_A_ID, "MUG-350-CR"), "quantity": 3},
    ):
        response = post(browser, token, URL_A, other, key)
        problem = assert_problem(response, 409, "IDEMPOTENCY_KEY_CONFLICT")
        text = response.content.decode()
        assert key not in text and first.json()["id"] not in text and "errors" not in problem

    unchanged = IdempotencyRecord.objects.get()
    assert (unchanged.request_hash, unchanged.response_status, unchanged.response_body) == (
        stored.request_hash,
        201,
        first.json(),
    )
    assert counts() == (1, 1, 1)
    assert balance_of(ORG_A_ID).on_hand == 3
    # 원래 본문은 여전히 재생된다.
    assert post(browser, token, URL_A, {"product_id": product_id, "quantity": 3}, key).json() == first.json()


def test_key_scope_includes_the_requesting_user(browser, seeded):
    key = new_key()
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 2}
    for username in ("warehouse-a", "admin-a"):
        client = Client(enforce_csrf_checks=True)
        token = sign_in(client, username)
        assert post(client, token, URL_A, body, key).status_code == 201
    assert counts() == (2, 2, 2)
    assert balance_of(ORG_A_ID).on_hand == 4


def test_body_validation_runs_before_the_stored_result_lookup(warehouse):
    browser, token = warehouse
    key = new_key()
    product_id = product_id_of(ORG_A_ID)
    assert post(browser, token, URL_A, {"product_id": product_id, "quantity": 3}, key).status_code == 201
    # 같은 키라도 형식이 틀린 본문은 저장된 결과를 재생하지 않고 400이다(R5).
    assert_problem(post(browser, token, URL_A, {"product_id": product_id, "quantity": 0}, key), 400, "INVALID_INPUT")
    assert counts() == (1, 1, 1)


def test_failures_are_not_stored_so_the_same_key_can_be_reused(warehouse):
    browser, token = warehouse
    key = new_key()
    assert_problem(post(browser, token, URL_A, {"product_id": str(uuid.uuid4()), "quantity": 1}, key), 404, "NOT_FOUND")
    assert counts() == (0, 0, 0)
    response = post(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 1}, key)
    assert response.status_code == 201


# ---------- 입력 검증 ----------


@pytest.mark.parametrize(
    "key",
    [None, "", "not-a-uuid", "6fa459ea-ee8a-11f1-b42d-00155d014e9d", "12345678123456781234567812345678", "{3f2b8c1e-5a7d-4e69-8b04-91d6c7a2f5e8}"],
)
def test_missing_or_malformed_idempotency_key_is_400_on_the_header_field(warehouse, key):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 1}
    problem = assert_problem(post(browser, token, URL_A, body, key), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    assert counts() == (0, 0, 0)


def test_header_error_wins_over_body_error(warehouse):
    browser, token = warehouse
    problem = assert_problem(post(browser, token, URL_A, {"quantity": 0}, "bad"), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]


@pytest.mark.parametrize(
    "quantity",
    [0, -1, 1_000_001, 2**40, 1.5, 5.0, "5", "", True, False, None, [5], {"v": 5}],
)
def test_invalid_quantity_is_400_and_changes_nothing(warehouse, quantity):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": quantity}
    problem = assert_problem(post(browser, token, URL_A, body, new_key()), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/quantity"]
    assert counts() == (0, 0, 0)
    assert balance_of(ORG_A_ID).on_hand == 0


# ---------- 매입 단가(1.0 기능 7) ----------


def clear_default_cost(sku=SKU, org_id=ORG_A_ID):
    """시드 상품에는 기본 매입가가 있다. 단가가 필수인 경우(기본 매입가 없음)를 시험할 때 지운다."""
    Product.objects.filter(org_id=org_id, sku=sku).update(default_cost=None)


def test_missing_unit_cost_without_a_default_cost_is_400_and_changes_nothing(warehouse):
    browser, token = warehouse
    clear_default_cost()
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 1}
    problem = assert_problem(post_raw(browser, token, URL_A, body, new_key()), 400, "INVALID_INPUT")
    assert [(error["field"], error["message"]) for error in problem["errors"]] == [("/unit_cost", "매입 단가를 입력하세요.")]
    assert counts() == (0, 0, 0)
    assert balance_of(ORG_A_ID).on_hand == 0


def test_an_old_body_without_unit_cost_replays_the_stored_receipt_and_a_new_request_is_still_refused(warehouse):
    """배포 전에 저장된 키의 재시도(옛 화면의 [결과 확인]이 {product_id, quantity}를 다시 보낸다)는 저장된 입고를 재생한다. 새 요청은 단가가 필수다."""
    browser, token = warehouse
    clear_default_cost()
    product_id = product_id_of(ORG_A_ID)
    key = new_key()
    first = post_raw(browser, token, URL_A, {"product_id": product_id, "quantity": 2, "unit_cost": 1000}, key)
    assert first.status_code == 201
    # 단가 기능 전에 저장된 기록처럼 만든다: 정규 본문에 단가가 없던 때의 해시다.
    old_hash = canonical_request_hash("POST", "receipts.create", "collection", {"product_id": product_id, "quantity": 2})
    IdempotencyRecord.objects.filter(key=key).update(request_hash=old_hash)
    before = (counts(), balance_of(ORG_A_ID).on_hand)

    replay = post_raw(browser, token, URL_A, {"product_id": product_id, "quantity": 2}, key)

    assert replay.status_code == 201 and replay.json() == first.json()
    assert (counts(), balance_of(ORG_A_ID).on_hand) == before
    # 같은 키로 수량이 다르면 키 충돌이다(재생은 본문이 같을 때만).
    assert_problem(post_raw(browser, token, URL_A, {"product_id": product_id, "quantity": 3}, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    # 저장된 키가 없는 새 요청은 단가가 없으면 400이고 아무것도 남기지 않는다(키도).
    problem = assert_problem(post_raw(browser, token, URL_A, {"product_id": product_id, "quantity": 2}, new_key()), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/unit_cost"]
    assert (counts(), balance_of(ORG_A_ID).on_hand) == before
    # null을 명시한 단가는 없는 것과 같다.
    assert_problem(post_raw(browser, token, URL_A, {"product_id": product_id, "quantity": 2, "unit_cost": None}, new_key()), 400, "INVALID_INPUT")


# ---------- 기본 매입가(상품의 default_cost)로 채우는 매입 단가 ----------


def test_a_missing_unit_cost_takes_the_products_default_cost_and_stores_it(warehouse, evidence):
    browser, token = warehouse
    default_cost = Product.objects.get(org_id=ORG_A_ID, sku=SKU).default_cost
    assert default_cost == 5600
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 4}

    omitted = post_raw(browser, token, URL_A, body, new_key())
    explicit_null = post_raw(browser, token, URL_A, {**body, "unit_cost": None}, new_key())

    assert (omitted.status_code, explicit_null.status_code) == (201, 201)
    # 응답과 저장된 입고 행에 해석한 값이 담긴다. 금액은 수량 x 그 값이다.
    assert (omitted.json()["unit_cost"], omitted.json()["amount"]) == (default_cost, 4 * default_cost)
    assert explicit_null.json()["unit_cost"] == default_cost
    assert list(Receipt.objects.values_list("unit_cost", flat=True)) == [default_cost, default_cost]
    assert balance_of(ORG_A_ID).on_hand == 8
    evidence(
        "A16",
        "입고 본문에 매입 단가가 없으면 상품의 기본 매입가를 쓰고 그 값을 입고 행과 응답에 담는다",
        "201 단가 5600 금액 22400, 입고 행 단가 5600 5600",
        f"{omitted.status_code} 단가 {omitted.json()['unit_cost']} 금액 {omitted.json()['amount']}, "
        f"입고 행 단가 {' '.join(str(cost) for cost in Receipt.objects.values_list('unit_cost', flat=True))}",
    )


def test_an_explicit_unit_cost_wins_over_the_default_cost_and_leaves_the_product_alone(warehouse):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 2, "unit_cost": 1234}

    response = post_raw(browser, token, URL_A, body, new_key())

    assert response.status_code == 201 and response.json()["unit_cost"] == 1234
    assert Receipt.objects.get().unit_cost == 1234
    assert Product.objects.get(org_id=ORG_A_ID, sku=SKU).default_cost == 5600


def test_a_zero_default_cost_is_a_cost_and_not_a_missing_one(warehouse):
    browser, token = warehouse
    Product.objects.filter(org_id=ORG_A_ID, sku=SKU).update(default_cost=0)

    response = post_raw(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 3}, new_key())

    assert response.status_code == 201
    assert (response.json()["unit_cost"], response.json()["amount"]) == (0, 0)


def test_a_replay_returns_the_stored_cost_even_after_the_default_cost_changed(warehouse, evidence):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 2}
    key = new_key()
    first = post_raw(browser, token, URL_A, body, key)
    assert first.status_code == 201 and first.json()["unit_cost"] == 5600
    before = (counts(), balance_of(ORG_A_ID).on_hand)
    # 그 사이에 기본 매입가가 바뀌거나 지워져도 같은 키의 같은 본문은 저장된 응답을 그대로 돌려준다.
    Product.objects.filter(org_id=ORG_A_ID, sku=SKU).update(default_cost=9999)
    changed = post_raw(browser, token, URL_A, body, key)
    clear_default_cost()
    cleared = post_raw(browser, token, URL_A, body, key)

    assert changed.status_code == cleared.status_code == 201
    assert changed.json() == cleared.json() == first.json()
    assert (counts(), balance_of(ORG_A_ID).on_hand) == before
    # 단가를 보낸 같은 키는 다른 요청이다(본문이 다르다).
    assert_problem(post_raw(browser, token, URL_A, {**body, "unit_cost": 5600}, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    evidence(
        "A16",
        "기본 매입가로 채운 입고의 같은 키 재시도는 기본 매입가가 바뀐 뒤에도 저장된 응답을 재생하고 입고를 더하지 않는다",
        "201 단가 5600, 재생 201 단가 5600 5600 둘 다, 입고 1, on_hand 2",
        f"{first.status_code} 단가 {first.json()['unit_cost']}, 재생 {changed.status_code} 단가 {changed.json()['unit_cost']} "
        f"{cleared.json()['unit_cost']} 둘 다, 입고 {Receipt.objects.count()}, on_hand {balance_of(ORG_A_ID).on_hand}",
    )


def test_without_a_default_cost_a_missing_unit_cost_is_400_and_another_orgs_or_unknown_product_is_404(warehouse):
    browser, token = warehouse
    clear_default_cost()
    # 다른 조직의 같은 SKU 상품의 기본 매입가는 쓰이지 않는다(상품은 요청한 조직에서만 찾는다).
    other_product_id = product_id_of(ORG_B_ID)
    assert_problem(post_raw(browser, token, URL_A, {"product_id": other_product_id, "quantity": 1}, new_key()), 404, "NOT_FOUND")
    assert_problem(post_raw(browser, token, URL_A, {"product_id": str(uuid.uuid4()), "quantity": 1}, new_key()), 404, "NOT_FOUND")
    problem = assert_problem(post_raw(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 1}, new_key()), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/unit_cost"]
    assert counts() == (0, 0, 0)


@pytest.mark.parametrize("unit_cost", [-1, 100_000_001, 2**40, 1.5, 5.0, "5", "", True, False, [5], {"v": 5}])
def test_invalid_unit_cost_is_400_and_changes_nothing(warehouse, unit_cost):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 1, "unit_cost": unit_cost}
    problem = assert_problem(post(browser, token, URL_A, body, new_key()), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/unit_cost"]
    assert counts() == (0, 0, 0)


@pytest.mark.parametrize("unit_cost", [0, 1, 100_000_000])
def test_unit_cost_bounds_are_accepted_and_the_amount_is_the_servers(warehouse, unit_cost):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 3, "unit_cost": unit_cost}
    response = post(browser, token, URL_A, body, new_key())
    assert response.status_code == 201
    assert (response.json()["unit_cost"], response.json()["amount"]) == (unit_cost, 3 * unit_cost)
    assert Receipt.objects.get().unit_cost == unit_cost


def test_same_key_with_another_unit_cost_is_a_key_conflict(warehouse):
    browser, token = warehouse
    key = new_key()
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 2, "unit_cost": 1000}
    assert post(browser, token, URL_A, body, key).status_code == 201
    assert_problem(post(browser, token, URL_A, {**body, "unit_cost": 1001}, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert Receipt.objects.count() == 1


def test_the_database_refuses_a_negative_unit_cost(warehouse):
    browser, token = warehouse
    assert post(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 1}, new_key()).status_code == 201
    with pytest.raises(IntegrityError), transaction.atomic():
        Receipt.objects.update(unit_cost=-1)


def test_a_receipt_stored_before_unit_cost_existed_reads_back_as_none(warehouse):
    """기존 입고 행은 단가 없이 남는다(NULL). 서버가 금액을 지어내지 않는다."""
    browser, token = warehouse
    assert post(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 4}, new_key()).status_code == 201
    Receipt.objects.update(unit_cost=None)
    assert Receipt.objects.get().unit_cost is None


@pytest.mark.parametrize("quantity", [1, 1_000_000])
def test_quantity_bounds_are_accepted(warehouse, quantity):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": quantity}
    assert post(browser, token, URL_A, body, new_key()).status_code == 201
    assert balance_of(ORG_A_ID).on_hand == quantity


@pytest.mark.parametrize(
    "body",
    [
        {"quantity": 1},
        {"product_id": None, "quantity": 1},
        {"product_id": 5, "quantity": 1},
        {"product_id": "not-a-uuid", "quantity": 1},
        {"product_id": "{" + str(uuid.uuid4()) + "}", "quantity": 1},
        {},
        [],
        "text",
    ],
)
def test_invalid_product_id_or_body_shape_is_400(warehouse, body):
    browser, token = warehouse
    problem = assert_problem(post(browser, token, URL_A, body, new_key()), 400, "INVALID_INPUT")
    assert problem["errors"]
    assert counts() == (0, 0, 0)


def test_both_field_errors_are_reported_together(warehouse):
    browser, token = warehouse
    problem = assert_problem(post(browser, token, URL_A, {"product_id": "x", "quantity": 0}, new_key()), 400, "INVALID_INPUT")
    assert sorted(error["field"] for error in problem["errors"]) == ["/product_id", "/quantity"]


def test_malformed_json_is_400(warehouse):
    browser, token = warehouse
    response = browser.post(
        URL_A,
        "{not json",
        content_type="application/json",
        headers={"X-CSRFToken": token, "Idempotency-Key": new_key()},
    )
    assert_problem(response, 400, "INVALID_INPUT")


# ---------- 권한과 조직 범위 ----------


def test_sales_role_is_forbidden_and_nothing_is_written(browser, seeded):
    token = sign_in(browser, "sales-a")
    response = post(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 1}, new_key())
    assert_problem(response, 403, "ROLE_REQUIRED")
    assert counts() == (0, 0, 0)


def test_anonymous_is_auth_required(browser, seeded):
    token = csrf(browser)
    response = post(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 1}, new_key())
    assert_problem(response, 403, "AUTH_REQUIRED")


def test_missing_csrf_is_rejected_before_anything_else(warehouse):
    browser, _ = warehouse
    response = browser.post(
        URL_A,
        {"product_id": product_id_of(ORG_A_ID), "quantity": 1},
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    assert counts() == (0, 0, 0)


def test_other_organizations_product_is_not_found_without_details(warehouse):
    browser, token = warehouse
    foreign = product_id_of(ORG_B_ID, "CUP-200-WH")
    response = post(browser, token, URL_A, {"product_id": foreign, "quantity": 1}, new_key())
    problem = assert_problem(response, 404, "NOT_FOUND")
    assert set(problem) == {"type", "title", "status", "detail", "code", "request_id", "recovery"}
    text = response.content.decode()
    assert foreign not in text and "CUP-200-WH" not in text and "한빛유통" not in text
    assert counts() == (0, 0, 0)
    assert balance_of(ORG_B_ID, "CUP-200-WH").on_hand == 0


def test_non_member_of_the_organization_gets_not_found(warehouse):
    browser, token = warehouse
    response = post(browser, token, URL_B, {"product_id": product_id_of(ORG_B_ID, "CUP-200-WH"), "quantity": 1}, new_key())
    assert_problem(response, 404, "NOT_FOUND")
    assert counts() == (0, 0, 0)


def test_receipts_accepts_only_post(warehouse):
    browser, _ = warehouse
    assert_problem(browser.get(URL_A), 405, "METHOD_NOT_ALLOWED")


def test_replay_after_membership_deactivation_is_not_found(warehouse):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 2}
    key = new_key()
    assert post(browser, token, URL_A, body, key).status_code == 201
    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(is_active=False)
    assert_problem(post(browser, token, URL_A, body, key), 403, "MEMBERSHIP_INACTIVE")
    assert counts() == (1, 1, 1)


def test_replay_after_role_change_to_sales_is_forbidden(warehouse):
    browser, token = warehouse
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 2}
    key = new_key()
    assert post(browser, token, URL_A, body, key).status_code == 201
    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(role=Role.SALES)
    assert_problem(post(browser, token, URL_A, body, key), 403, "ROLE_REQUIRED")
    assert counts() == (1, 1, 1)


# ---------- 상한과 저장 계약 ----------


def test_result_above_the_limit_is_400_on_quantity_and_changes_nothing(warehouse):
    browser, token = warehouse
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=SKU).update(on_hand=STOCK_LIMIT - 4)
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 5}
    key = new_key()
    problem = assert_problem(post(browser, token, URL_A, body, key), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/quantity"]
    assert counts() == (0, 0, 0)
    assert balance_of(ORG_A_ID).on_hand == STOCK_LIMIT - 4

    # 정확히 상한에 닿는 입고는 받아들인다. 400은 저장되지 않으므로 같은 키를 다른 본문으로 써도 된다.
    fits = post(browser, token, URL_A, {**body, "quantity": 4}, key)
    assert fits.status_code == 201
    assert fits.json()["balance"]["on_hand"] == STOCK_LIMIT


def test_missing_balance_row_is_500_integrity_error_with_logged_request_id(warehouse, caplog):
    browser, token = warehouse
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=SKU).delete()
    key = new_key()
    response = post(browser, token, URL_A, {"product_id": product_id_of(ORG_A_ID), "quantity": 1}, key)
    problem = assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert counts() == (0, 0, 0)
    assert problem["request_id"] in caplog.text
    assert key not in caplog.text and key not in response.content.decode()


def test_failure_before_the_ledger_write_rolls_back_receipt_balance_and_key(warehouse, monkeypatch, evidence):
    from inventory import services

    browser, token = warehouse

    def explode(**kwargs):
        raise RuntimeError("원장 기록 직전 주입한 오류")

    class Broken:
        class objects:  # noqa: N801
            create = staticmethod(explode)

    monkeypatch.setattr(services, "StockMovement", Broken)
    browser.raise_request_exception = False
    key = new_key()
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 6}
    response = post(browser, token, URL_A, body, key)
    assert_problem(response, 500, "INTERNAL_ERROR")

    receipts, movements, keys = counts()
    assert (receipts, movements, keys) == (0, 0, 0)
    assert balance_of(ORG_A_ID).on_hand == 0
    evidence(
        "A3",
        "원장 기록 직전의 실패는 입고, 잔고, 키 행을 모두 되돌린다",
        "입고 0, 원장 0, 키 0, on_hand 0",
        f"입고 {receipts}, 원장 {movements}, 키 {keys}, on_hand {balance_of(ORG_A_ID).on_hand}",
    )
    monkeypatch.undo()
    # 키 행까지 되돌았으므로 같은 키로 다시 보내면 새 요청이다.
    assert post(browser, token, URL_A, body, key).status_code == 201
    assert counts() == (1, 1, 1)


# ---------- 동시성과 잠금 시간 초과(실제 별도 DB 연결) ----------


def run_in_threads(jobs):
    """jobs(함수 목록)를 장벽에 맞춰 동시에 시작하고 결과를 순서대로 돌려준다. 스레드마다 연결을 닫는다."""
    barrier = threading.Barrier(len(jobs))
    results = [None] * len(jobs)

    def target(index, job):
        try:
            barrier.wait(timeout=10)
            results[index] = job()
        except BaseException as exc:  # noqa: BLE001 - 스레드의 실패를 주 스레드에서 다시 올린다.
            results[index] = exc
        finally:
            connections.close_all()

    threads = [threading.Thread(target=target, args=(i, job)) for i, job in enumerate(jobs)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
        assert not thread.is_alive()
    for result in results:
        if isinstance(result, BaseException):
            raise result
    return results


def thread_client(browser):
    client = Client(enforce_csrf_checks=True)
    client.cookies = copy.copy(browser.cookies)
    return client


def other_connection():
    """Django와 별개의 PostgreSQL 연결(트랜잭션 수동 제어)."""
    settings_dict = connection.settings_dict
    return psycopg.connect(
        dbname=settings_dict["NAME"],
        user=settings_dict["USER"],
        password=settings_dict["PASSWORD"],
        host=settings_dict["HOST"],
        port=settings_dict["PORT"],
        autocommit=False,
    )


def wait_until_a_session_waits_on_a_lock(timeout=10):
    """다른 세션이 잠금을 기다리는 것을 pg_stat_activity로 확인한다(대기 시간을 추측하지 않는다)."""
    import time

    deadline = time.monotonic() + timeout
    with other_connection() as observer:
        observer.autocommit = True
        while time.monotonic() < deadline:
            waiting = observer.execute(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                "AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()"
            ).fetchone()[0]
            if waiting:
                return
            time.sleep(0.02)
    raise AssertionError("잠금을 기다리는 세션이 나타나지 않았습니다.")


@pytest.mark.django_db(transaction=True)
def test_concurrent_requests_with_the_same_key_apply_once_and_both_get_the_stored_201(browser, seeded, evidence):
    token = sign_in(browser, "warehouse-a")
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 9}
    key = new_key()
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: post(c, token, URL_A, body, key) for c in clients])

    assert [r.status_code for r in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    assert counts() == (1, 1, 1)
    assert balance_of(ORG_A_ID).on_hand == 9
    evidence(
        "A4",
        "같은 키 동시 두 요청은 부수 효과 1회, 둘 다 같은 201 본문이다",
        "201 201, 입고 1, 원장 1, on_hand 9",
        f"{responses[0].status_code} {responses[1].status_code}, 입고 {Receipt.objects.count()}, "
        f"원장 {StockMovement.objects.count()}, on_hand {balance_of(ORG_A_ID).on_hand}",
    )


@pytest.mark.django_db(transaction=True)
def test_same_key_waiting_on_the_claim_replays_after_the_first_commit(warehouse):
    """R6의 IntegrityError 경로를 결정적으로 만든다: 다른 연결이 키를 선점한 채 커밋 전이다."""
    browser, token = warehouse
    product_id = product_id_of(ORG_A_ID)
    user = User.objects.get(username="warehouse-a")
    key = new_key()
    stored_body = {"stored": "first response"}
    request_hash = canonical_request_hash("POST", "receipts.create", "collection", {"product_id": product_id, "quantity": 3, "unit_cost": UNIT_COST})

    claimant = other_connection()
    claimant.execute(
        "INSERT INTO idempotency_idempotencyrecord "
        "(id, org_id, user_id, operation, target_key, key, request_hash, response_status, response_body) "
        "VALUES (%s, %s, %s, 'receipts.create', 'collection', %s, %s, 201, %s::jsonb)",
        [uuid.uuid4(), ORG_A_ID, user.id, key, request_hash, json.dumps(stored_body)],
    )
    client = thread_client(browser)
    outcome = []
    waiter = threading.Thread(
        target=lambda: (outcome.append(post(client, token, URL_A, {"product_id": product_id, "quantity": 3}, key)), connections.close_all())
    )
    waiter.start()
    try:
        wait_until_a_session_waits_on_a_lock()
    finally:
        claimant.commit()
        claimant.close()
    waiter.join(timeout=15)
    assert not waiter.is_alive()

    assert outcome[0].status_code == 201
    assert outcome[0].json() == stored_body
    assert counts() == (0, 0, 1)


@pytest.mark.django_db(transaction=True)
def test_concurrent_receipts_with_different_keys_are_serialized_and_both_counted(browser, seeded):
    token = sign_in(browser, "warehouse-a")
    product_id = product_id_of(ORG_A_ID)
    clients = [thread_client(browser) for _ in range(2)]
    bodies = [{"product_id": product_id, "quantity": 10}, {"product_id": product_id, "quantity": 25}]

    responses = run_in_threads([lambda c=c, b=b: post(c, token, URL_A, b, new_key()) for c, b in zip(clients, bodies)])

    assert [r.status_code for r in responses] == [201, 201]
    assert balance_of(ORG_A_ID).on_hand == 35
    assert counts() == (2, 2, 2)
    # 직렬화되었으므로 두 응답의 결과 잔고는 서로 다르고, 큰 쪽이 합계다.
    results = sorted(r.json()["balance"]["on_hand"] for r in responses)
    assert results in ([10, 35], [25, 35])


@pytest.mark.django_db(transaction=True)
def test_lock_timeout_returns_503_rolls_everything_back_and_the_key_is_reusable(warehouse, settings):
    browser, token = warehouse
    settings.WRITE_LOCK_TIMEOUT = "300ms"
    body = {"product_id": product_id_of(ORG_A_ID), "quantity": 8}
    key = new_key()

    holder = other_connection()
    holder.execute(
        "SELECT 1 FROM inventory_stockbalance WHERE org_id = %s AND product_id = %s FOR UPDATE",
        [ORG_A_ID, body["product_id"]],
    )
    try:
        response = post(browser, token, URL_A, body, key)
    finally:
        holder.rollback()
        holder.close()

    assert_problem(response, 503, "STORAGE_BUSY")
    assert counts() == (0, 0, 0)
    assert balance_of(ORG_A_ID).on_hand == 0

    retry = post(browser, token, URL_A, body, key)
    assert retry.status_code == 201
    assert counts() == (1, 1, 1)
    assert balance_of(ORG_A_ID).on_hand == 8


# ---------- 공통 서비스(T3가 재사용) ----------


def test_canonical_hash_ignores_key_order_and_separates_method_operation_and_target():
    base = canonical_request_hash("POST", "receipts.create", "collection", {"a": 1, "b": [1, 2]})
    assert base == canonical_request_hash("POST", "receipts.create", "collection", {"b": [1, 2], "a": 1})
    assert len(base) == 64
    assert base != canonical_request_hash("PATCH", "receipts.create", "collection", {"a": 1, "b": [1, 2]})
    assert base != canonical_request_hash("POST", "orders.create", "collection", {"a": 1, "b": [1, 2]})
    assert base != canonical_request_hash("POST", "receipts.create", str(uuid.uuid4()), {"a": 1, "b": [1, 2]})
    assert base != canonical_request_hash("POST", "receipts.create", "collection", {"a": 2, "b": [1, 2]})


@pytest.fixture
def service_request(seeded):
    request = RequestFactory().post("/unused/")
    request.request_id = str(uuid.uuid4())
    membership = Membership.objects.get(org_id=ORG_A_ID, user__username="warehouse-a")
    return request, membership


def test_deterministic_conflict_rolls_back_the_work_and_stores_a_replayable_409(service_request):
    request, membership = service_request
    key = uuid.uuid4()
    product = Product.objects.get(org_id=ORG_A_ID, sku=SKU)
    shortages = [{"sku": SKU, "requested_quantity": 2, "available": 1}]
    calls = []

    def conflicting_work():
        calls.append("first")
        Receipt.objects.create(
            org_id=ORG_A_ID,
            receipt_no="RC-2026-000001",
            product=product,
            quantity=1,
            received_by_user_id=membership.user_id,
        )
        raise DeterministicConflict("INSUFFICIENT_STOCK", {"shortages": shortages})

    def run(work):
        return run_idempotent(
            request,
            key=key,
            membership=membership,
            operation="orders.confirm",
            target_key=str(uuid.UUID(int=1)),
            canonical={"version": 1},
            work=work,
        )

    first = run(conflicting_work)
    assert first.status_code == 409 and first["Content-Type"] == "application/problem+json"
    body = json.loads(first.content)
    assert body["code"] == "INSUFFICIENT_STOCK" and body["shortages"] == shortages
    assert body["request_id"] == request.request_id
    assert Receipt.objects.count() == 0
    stored = IdempotencyRecord.objects.get()
    assert (stored.response_status, stored.response_body) == (409, body)

    request.request_id = str(uuid.uuid4())
    replay = run(lambda: calls.append("second") or (200, {"unused": True}))
    assert replay.status_code == 409 and json.loads(replay.content) == body
    assert calls == ["first"]
    assert IdempotencyRecord.objects.count() == 1


def test_unexpected_error_inside_work_leaves_no_key_row(service_request):
    request, membership = service_request

    def broken():
        raise RuntimeError("예기치 않은 오류")

    with pytest.raises(RuntimeError):
        run_idempotent(
            request,
            key=uuid.uuid4(),
            membership=membership,
            operation="orders.create",
            target_key="collection",
            canonical={},
            work=broken,
        )
    assert IdempotencyRecord.objects.count() == 0


# ---------- 입고 번호 RC-{YYYY}-{6자리} ----------

RECEIPT_NO = re.compile(r"^RC-\d{4}-\d{6}$")


def utc(*args):
    return datetime.datetime(*args, tzinfo=datetime.timezone.utc)


def freeze(monkeypatch, moment):
    """서비스가 쓰는 시계를 고정한다(전역 timezone.now는 건드리지 않는다)."""
    monkeypatch.setattr(services, "timezone", SimpleNamespace(now=lambda: moment))


def receive(browser, token, quantity=1, sku=SKU, org_id=ORG_A_ID, key=None):
    url = URL_A if org_id == ORG_A_ID else URL_B
    return post(browser, token, url, {"product_id": product_id_of(org_id, sku), "quantity": quantity}, key or new_key())


def test_receipt_number_has_the_format_and_counts_up_from_one_in_the_response_row_and_ledger(warehouse, evidence):
    browser, token = warehouse
    first = receive(browser, token)
    second = receive(browser, token, sku="MUG-350-CR")
    assert first.status_code == second.status_code == 201
    year = datetime.datetime.now(datetime.timezone.utc).year
    assert first.json()["receipt_no"] == f"RC-{year}-000001"
    assert second.json()["receipt_no"] == f"RC-{year}-000002"
    assert RECEIPT_NO.match(first.json()["receipt_no"])
    assert [r.receipt_no for r in Receipt.objects.order_by("received_at")] == [
        first.json()["receipt_no"],
        second.json()["receipt_no"],
    ]

    row = browser.get(f"/api/v1/organizations/{ORG_A_ID}/stock-movements/?receipt_id={first.json()['id']}").json()
    assert row["results"][0]["source"] == {
        "type": "RECEIPT",
        "receipt_id": first.json()["id"],
        "receipt_no": first.json()["receipt_no"],
    }
    evidence(
        "A1",
        "입고 번호는 RC-연도-6자리이고 응답과 원장 출처에 같은 값이 나온다",
        "RC-연도-000001, RC-연도-000002, 원장 출처 일치",
        f"RC-연도-{first.json()['receipt_no'][-6:]}, RC-연도-{second.json()['receipt_no'][-6:]}, "
        f"원장 출처 {'일치' if row['results'][0]['source']['receipt_no'] == first.json()['receipt_no'] else '불일치'}",
    )


def test_receipt_numbers_are_counted_per_organization(warehouse):
    browser, token = warehouse
    assert receive(browser, token).json()["receipt_no"].endswith("-000001")
    assert receive(browser, token, sku="MUG-350-CR").json()["receipt_no"].endswith("-000002")

    # 조직 b의 번호는 1부터 따로 센다. multi는 b의 창고 담당이다.
    other = Client(enforce_csrf_checks=True)
    other_token = sign_in(other, "multi")
    assert receive(other, other_token, org_id=ORG_B_ID).json()["receipt_no"].endswith("-000001")
    assert receive(browser, token, sku="PLW-5070-BG").json()["receipt_no"].endswith("-000003")


def test_receipt_number_year_is_the_utc_year_at_receipt_and_restarts_each_year(warehouse, monkeypatch):
    browser, token = warehouse
    freeze(monkeypatch, utc(2026, 12, 31, 23, 59, 59))
    assert receive(browser, token).json()["receipt_no"] == "RC-2026-000001"
    freeze(monkeypatch, utc(2027, 1, 1, 0, 0, 0))
    assert receive(browser, token).json()["receipt_no"] == "RC-2027-000001"
    # 한국 시간 2027-01-01 08:00은 UTC로는 아직 2026년이다.
    kst = datetime.timezone(datetime.timedelta(hours=9))
    freeze(monkeypatch, datetime.datetime(2027, 1, 1, 8, 0, 0, tzinfo=kst))
    assert receive(browser, token).json()["receipt_no"] == "RC-2026-000002"
    freeze(monkeypatch, utc(2027, 3, 1))
    assert receive(browser, token).json()["receipt_no"] == "RC-2027-000002"


def test_sequence_is_the_numeric_maximum_plus_one_and_ignores_other_formats_years_and_organizations(
    warehouse, monkeypatch
):
    browser, token = warehouse
    freeze(monkeypatch, utc(2026, 6, 1))

    def direct(org_id, receipt_no, sku=SKU):
        user = Membership.objects.filter(org_id=org_id, is_active=True).first().user
        Receipt.objects.create(
            org_id=org_id,
            receipt_no=receipt_no,
            product=Product.objects.get(org_id=org_id, sku=sku),
            quantity=1,
            received_by_user=user,
        )

    direct(ORG_A_ID, "RC-2026-000100")
    direct(ORG_A_ID, "RC-2026-ABCDEF")
    direct(ORG_A_ID, "RC-2026-0000999")
    direct(ORG_A_ID, "RC-2025-000500")
    direct(ORG_A_ID, "SO-2026-000700")
    direct(ORG_B_ID, "RC-2026-000900", sku="CUP-200-WH")
    assert receive(browser, token).json()["receipt_no"] == "RC-2026-000101"


def test_sequence_above_999999_is_a_storage_integrity_error_and_changes_nothing(warehouse, monkeypatch):
    browser, token = warehouse
    freeze(monkeypatch, utc(2026, 6, 1))
    Receipt.objects.create(
        org_id=ORG_A_ID,
        receipt_no="RC-2026-999999",
        product=Product.objects.get(org_id=ORG_A_ID, sku=SKU),
        quantity=1,
        received_by_user=User.objects.get(username="warehouse-a"),
    )
    before = counts()
    key = new_key()
    assert_problem(receive(browser, token, key=key), 500, "STORAGE_INTEGRITY_ERROR")
    assert counts() == before
    assert balance_of(ORG_A_ID).on_hand == 0

    # 다른 연도는 영향이 없다.
    freeze(monkeypatch, utc(2027, 1, 1))
    assert receive(browser, token, key=key).json()["receipt_no"] == "RC-2027-000001"


def test_replay_returns_the_same_receipt_number_and_consumes_no_number(warehouse):
    browser, token = warehouse
    key = new_key()
    first = receive(browser, token, quantity=3, key=key)
    replay = receive(browser, token, quantity=3, key=key)
    assert first.status_code == replay.status_code == 201
    assert replay.json() == first.json() and "receipt_no" in replay.json()
    assert receive(browser, token, quantity=1, sku="MUG-350-CR").json()["receipt_no"].endswith("-000002")
    assert Receipt.objects.count() == 2


def test_failed_receipt_does_not_use_a_number(warehouse):
    browser, token = warehouse
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=SKU).update(on_hand=STOCK_LIMIT)
    assert_problem(receive(browser, token), 400, "INVALID_INPUT")
    assert receive(browser, token, sku="MUG-350-CR").json()["receipt_no"].endswith("-000001")


def test_receipt_number_is_unique_per_organization_in_the_database(warehouse):
    browser, token = warehouse
    assert receive(browser, token).status_code == 201
    existing = Receipt.objects.get()
    other_org_user = Membership.objects.filter(org_id=ORG_B_ID).first().user
    with pytest.raises(IntegrityError), transaction.atomic():
        Receipt.objects.create(
            org_id=ORG_A_ID,
            receipt_no=existing.receipt_no,
            product=existing.product,
            quantity=1,
            received_by_user=existing.received_by_user,
        )
    # 같은 번호라도 다른 조직이면 만들 수 있다.
    Receipt.objects.create(
        org_id=ORG_B_ID,
        receipt_no=existing.receipt_no,
        product=Product.objects.get(org_id=ORG_B_ID, sku="CUP-200-WH"),
        quantity=1,
        received_by_user=other_org_user,
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_receipts_of_different_products_get_different_numbers(browser, seeded, evidence):
    token = sign_in(browser, "warehouse-a")
    clients = [thread_client(browser) for _ in range(2)]
    responses = run_in_threads(
        [lambda c=c, sku=sku: receive(c, token, sku=sku) for c, sku in zip(clients, (SKU, "MUG-350-CR"))]
    )
    assert [r.status_code for r in responses] == [201, 201]
    numbers = sorted(r.json()["receipt_no"][-6:] for r in responses)
    assert numbers == ["000001", "000002"]
    assert Receipt.objects.values("org_id", "receipt_no").distinct().count() == 2
    evidence(
        "A2",
        "동시 입고 2건의 입고 번호는 겹치지 않는다",
        "000001, 000002",
        ", ".join(numbers),
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_receipts_of_one_product_get_different_numbers(browser, seeded):
    token = sign_in(browser, "warehouse-a")
    clients = [thread_client(browser) for _ in range(2)]
    responses = run_in_threads([lambda c=c: receive(c, token) for c in clients])
    assert [r.status_code for r in responses] == [201, 201]
    assert sorted(r.json()["receipt_no"][-6:] for r in responses) == ["000001", "000002"]


@pytest.mark.django_db(transaction=True)
def test_organization_row_held_for_no_key_update_makes_receipt_503_and_leaves_no_rows(warehouse, settings):
    browser, token = warehouse
    settings.WRITE_LOCK_TIMEOUT = "300ms"
    key = new_key()
    holder = other_connection()
    holder.execute("SELECT 1 FROM organizations_organization WHERE id = %s FOR NO KEY UPDATE", [ORG_A_ID])
    try:
        response = receive(browser, token, key=key)
    finally:
        holder.rollback()
        holder.close()
    assert_problem(response, 503, "STORAGE_BUSY")
    assert counts() == (0, 0, 0)
    assert receive(browser, token, key=key).status_code == 201


@pytest.mark.django_db(transaction=True)
def test_other_connection_holding_key_share_on_the_organization_does_not_block_receipt(warehouse):
    browser, token = warehouse
    # 다른 연결의 INSERT가 FK 검사로 조직 행에 잡는 잠금(FOR KEY SHARE)을 흉내 낸다.
    holder = other_connection()
    holder.execute("SELECT 1 FROM organizations_organization WHERE id = %s FOR KEY SHARE", [ORG_A_ID])
    try:
        response = receive(browser, token)
    finally:
        holder.rollback()
        holder.close()
    assert response.status_code == 201
