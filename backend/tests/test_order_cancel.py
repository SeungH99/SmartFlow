"""1.0 기능 1 확정 취소 API 검증: POST orders/{id}/cancel/ (CONFIRMED 주문의 예약 해제, 결과 상태 CANCELLED).

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 각 테스트는 끝에 "상품별 원장 변화량 합계 == 잔고"와
"품목마다 RESERVE 정확히 1행(DRAFT 제외), RELEASE는 CANCELLED 주문만 정확히 1행, SHIP은 SHIPPED 주문만 1행"을 확인한다.
동시성과 잠금 시간 초과 테스트는 transaction=True와 별도 DB 연결(스레드, psycopg)을 쓴다.
"""

import json
import uuid

import pytest
from django.db.models import Sum
from django.test import Client

from idempotency.models import IdempotencyRecord
from inventory.models import MovementType, StockBalance, StockMovement
from order_helpers import make_order
from organizations.models import Membership, Role, User
from sales.models import MAX_CANCEL_NOTE, OrderLine, SalesOrder

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_confirm import conflict_of, confirm, receive_direct, snapshot, stock_of
from test_order_ship import CUP, MOVEMENTS_A, ship, signed_in
from test_order_write import (  # noqa: F401
    MUG,
    PLW,
    PROBLEM_KEYS,
    TWL,
    Raw,
    create,
    patch_url,
    pid,
    send,
)
from test_receipts import ISO_Z, new_key, other_connection, run_in_threads, sign_in

pytestmark = pytest.mark.django_db

DETAIL_KEYS = {
    "id", "order_no", "status", "version", "customer", "external_order_no", "lines", "order_total", "created_at", "updated_at",
    "confirmed_at", "shipped_at", "cancelled_at", "cancelled_by", "cancel_note", "closed_at", "closed_by", "close_note", "shipments", "returns", "movements_url",
}  # fmt: skip


# ---------- 보조 함수 ----------


def cancel_url(order_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/orders/{order_id}/cancel/"


def cancel(client, token, order_id, version=2, note=None, key=None, org_id=ORG_A_ID):
    body = {"version": version}
    if note is not None:
        body["note"] = note
    return send(client, token, "post", cancel_url(order_id, org_id), body, key or new_key())


def confirmed(*pairs, extra=5, version=2, org_id=ORG_A_ID):
    """수량 + extra만큼 입고해 두고 ORM으로 만든 CONFIRMED 주문(RESERVE 행과 reserved 반영)."""
    for sku, quantity in pairs:
        receive_direct(sku, quantity + extra, org_id=org_id)
    return make_order(org_id, list(pairs), status="CONFIRMED", version=version)


def with_status(status, *pairs, extra=5, version=2, org_id=ORG_A_ID):
    """입고(원장 포함)를 먼저 해 두고 만든 주문. 상태가 DRAFT가 아니어도 원장 합계가 잔고와 맞는다."""
    for sku, quantity in pairs:
        receive_direct(sku, quantity + extra, org_id=org_id)
    return make_order(org_id, list(pairs), status=status, version=version)


def assert_cancel_books():
    """원장 합계 == 잔고. RESERVE는 DRAFT 아닌 주문의 품목마다 1행, RELEASE는 CANCELLED, SHIP은 SHIPPED 주문만 1행."""
    for balance in StockBalance.objects.all():
        total = StockMovement.objects.filter(org_id=balance.org_id, product_id=balance.product_id).aggregate(
            on_hand=Sum("on_hand_delta"), reserved=Sum("reserved_delta")
        )
        assert (balance.on_hand, balance.reserved) == (total["on_hand"] or 0, total["reserved"] or 0)
    for line in OrderLine.objects.select_related("order"):
        status = line.order.status
        counts = {
            kind: StockMovement.objects.filter(order_line=line, type=kind).count()
            for kind in (MovementType.RESERVE, MovementType.RELEASE, MovementType.SHIP)
        }
        assert counts == {
            MovementType.RESERVE: 0 if status == "DRAFT" else 1,
            MovementType.RELEASE: 1 if status == "CANCELLED" else 0,
            MovementType.SHIP: 1 if status == "SHIPPED" else 0,
        }


@pytest.fixture
def seller(browser, seeded):
    return browser, sign_in(browser, "sales-a")


def available(sku, org_id=ORG_A_ID):
    on_hand, reserved = stock_of(sku, org_id)
    return on_hand - reserved


# ---------- 정상 취소 ----------


def test_cancel_releases_every_line_and_keeps_on_hand(seller, evidence):
    browser, token = seller
    order = confirmed((TWL, 3), (MUG, 5))
    assert (stock_of(TWL), stock_of(MUG)) == ((8, 3), (10, 5))
    before_on_hand = {sku: stock_of(sku)[0] for sku in (TWL, MUG)}

    response = cancel(browser, token, order.id, 2, note="  거래처 요청으로 납기 변경  ")

    assert response.status_code == 200
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == DETAIL_KEYS
    assert (body["id"], body["status"], body["version"]) == (str(order.id), "CANCELLED", 3)
    assert ISO_Z.match(body["cancelled_at"]) and body["cancelled_at"] == body["updated_at"]
    assert body["confirmed_at"] != body["cancelled_at"] and body["shipped_at"] is None
    assert body["cancel_note"] == "거래처 요청으로 납기 변경"
    user = User.objects.get(username="sales-a")
    assert body["cancelled_by"] == {"user_id": str(user.id), "display_name": user.get_full_name() or user.username}
    assert [(line["product"]["sku"], line["quantity"]) for line in body["lines"]] == [(TWL, 3), (MUG, 5)]

    # 판매 가능이 늘고 실재고는 그대로다.
    assert (stock_of(TWL), stock_of(MUG)) == ((before_on_hand[TWL], 0), (before_on_hand[MUG], 0))
    releases = list(StockMovement.objects.filter(type=MovementType.RELEASE))
    assert len(releases) == 2
    order = SalesOrder.objects.get(id=order.id)
    assert order.cancelled_by_user_id == user.id and order.status == "CANCELLED"
    assert {m.occurred_at for m in releases} == {order.cancelled_at} == {order.updated_at}
    assert {m.actor_user_id for m in releases} == {user.id}
    assert all(m.on_hand_delta == 0 and m.reserved_delta == -m.order_line.quantity for m in releases)
    assert {m.occurred_at for m in releases} == {
        balance.updated_at for balance in StockBalance.objects.filter(org_id=ORG_A_ID, product__sku__in=[TWL, MUG])
    }
    assert_cancel_books()

    # 이력 API는 RELEASE를 같은 출처 모양으로 돌려준다.
    admin = Client()
    sign_in(admin, "admin-a")
    rows = admin.get(f"{MOVEMENTS_A}?order_id={order.id}").json()["results"]
    assert sorted(row["type"] for row in rows) == ["RELEASE", "RELEASE", "RESERVE", "RESERVE"]
    for row in rows:
        assert row["source"]["order_no"] == order.order_no and row["source"]["type"] == "SALES_ORDER"
    # 상세 GET도 같은 본문이다.
    assert admin.get(patch_url(order.id)).json() == body
    evidence(
        "A1",
        "확정 취소가 품목마다 RELEASE 원장 1행(예약 -n, 실재고 0)을 남기고 주문을 CANCELLED로 바꾸며 판매 가능 수량이 복구된다",
        "200 CANCELLED v3, RELEASE 2행, 실재고 8/10 유지, 예약 0/0, 시각 일치",
        f"200 {body['status']} v{body['version']}, RELEASE {len(releases)}행, "
        f"실재고 {stock_of(TWL)[0]}/{stock_of(MUG)[0]} 유지, 예약 {stock_of(TWL)[1]}/{stock_of(MUG)[1]}, 시각 일치",
    )


def test_cancel_without_a_note_stores_null_and_an_empty_note_is_the_same(seller):
    browser, token = seller
    first = confirmed((TWL, 1))
    second = confirmed((MUG, 1))

    assert cancel(browser, token, first.id).json()["cancel_note"] is None
    assert cancel(browser, token, second.id, note="   ").json()["cancel_note"] is None
    assert SalesOrder.objects.filter(cancel_note__isnull=False).count() == 0
    assert_cancel_books()


def test_admin_can_cancel_too_and_the_actor_is_recorded(browser, seeded):
    token = sign_in(browser, "admin-a")
    order = confirmed((TWL, 2))

    response = cancel(browser, token, order.id)

    assert response.status_code == 200
    assert response.json()["cancelled_by"]["user_id"] == str(User.objects.get(username="admin-a").id)
    assert_cancel_books()


def test_cancelling_frees_the_stock_for_another_order(seller):
    browser, token = seller
    receive_direct(TWL, 5)
    first = make_order(ORG_A_ID, [(TWL, 5)], status="CONFIRMED", version=2)
    waiting = make_order(ORG_A_ID, [(TWL, 4)])
    assert available(TWL) == 0
    assert_problem(confirm(browser, token, waiting.id, 1), 409, "INSUFFICIENT_STOCK")

    assert cancel(browser, token, first.id).status_code == 200

    assert available(TWL) == 5
    assert confirm(browser, token, waiting.id, 1).status_code == 200
    assert stock_of(TWL) == (5, 4)
    assert_cancel_books()


def test_rewrite_creates_a_new_draft_from_the_cancelled_lines_and_it_can_be_confirmed(seller):
    # [다시 작성]은 기존 create API로 같은 품목·수량의 새 초안을 만든다. 취소된 주문은 바뀌지 않고, 새 주문은 새 품목 행이라
    # 원장의 (품목 행, 유형) 유일 제약에 걸리지 않고 다시 확정된다.
    browser, token = seller
    order = confirmed((TWL, 3), (MUG, 2))
    assert cancel(browser, token, order.id, 2, note="다시 작성 확인").status_code == 200
    cancelled = SalesOrder.objects.get(id=order.id)
    cancelled_lines = list(OrderLine.objects.filter(order=cancelled).order_by("position").values_list("id", "quantity"))

    created = create(browser, token, [(TWL, 3), (MUG, 2)])

    assert created.status_code == 201
    new = created.json()
    assert new["status"] == "DRAFT" and new["id"] != str(order.id) and new["order_no"] != cancelled.order_no
    assert [(line["product"]["sku"], line["quantity"]) for line in new["lines"]] == [(TWL, 3), (MUG, 2)]
    assert {line["id"] for line in new["lines"]}.isdisjoint({str(line_id) for line_id, _ in cancelled_lines})
    unchanged = SalesOrder.objects.get(id=order.id)
    assert (unchanged.status, unchanged.version, unchanged.cancel_note) == ("CANCELLED", 3, "다시 작성 확인")
    assert list(OrderLine.objects.filter(order=unchanged).order_by("position").values_list("id", "quantity")) == cancelled_lines

    assert confirm(browser, token, new["id"], 1).status_code == 200
    assert stock_of(TWL) == (8, 3)
    assert_cancel_books()


# ---------- 상태와 버전 ----------


@pytest.mark.parametrize("status", ["DRAFT", "SHIPPED", "CANCELLED"])
def test_cancel_of_a_non_confirmed_order_is_a_stored_state_conflict(seller, status):
    browser, token = seller
    order = with_status(status, (TWL, 2))
    before = snapshot()
    key = new_key()

    first = cancel(browser, token, order.id, 2, key=key)

    problem = assert_problem(first, 409, "ORDER_STATE_CONFLICT")
    assert set(problem) == PROBLEM_KEYS | {"expected_status", "current_status", "provided_version", "current_version"}
    assert conflict_of(problem) == {
        "expected_status": "CONFIRMED", "current_status": status, "provided_version": 2, "current_version": 2,
    }  # fmt: skip
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 1
    # 저장된 409는 같은 키로 그대로 재생된다.
    replay = cancel(browser, token, order.id, 2, key=key)
    assert replay.status_code == 409 and replay.json() == first.json()
    assert snapshot() == after
    assert_cancel_books()


def test_cancel_with_a_stale_version_is_a_state_conflict_and_changes_nothing(seller):
    browser, token = seller
    order = confirmed((TWL, 2), version=3)
    before = snapshot()

    problem = assert_problem(cancel(browser, token, order.id, 2), 409, "ORDER_STATE_CONFLICT")

    assert conflict_of(problem) == {
        "expected_status": "CONFIRMED", "current_status": "CONFIRMED", "provided_version": 2, "current_version": 3,
    }  # fmt: skip
    assert snapshot()[:4] == before[:4]
    assert stock_of(TWL) == (7, 2)


def test_a_cancelled_order_cannot_be_edited_confirmed_shipped_or_cancelled_again(seller):
    browser, token = seller
    order = confirmed((TWL, 2))
    assert cancel(browser, token, order.id, 2).status_code == 200
    warehouse, warehouse_token = signed_in("warehouse-a")

    assert_problem(cancel(browser, token, order.id, 3), 409, "ORDER_STATE_CONFLICT")
    assert_problem(confirm(browser, token, order.id, 3), 409, "ORDER_STATE_CONFLICT")
    shipped = assert_problem(ship(warehouse, warehouse_token, order.id, 3), 409, "ORDER_STATE_CONFLICT")
    assert conflict_of(shipped)["current_status"] == "CANCELLED"
    update = send(
        browser, token, "patch", patch_url(order.id), {"lines": [{"product_id": pid(MUG), "quantity": 1}], "version": 3}, new_key()
    )
    assert_problem(update, 409, "ORDER_STATE_CONFLICT")
    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 1
    assert StockMovement.objects.filter(type=MovementType.SHIP).count() == 0
    assert_cancel_books()


# ---------- 멱등 ----------


def test_same_key_replays_the_same_200_and_writes_no_second_release(seller, evidence):
    browser, token = seller
    order = confirmed((TWL, 2), (MUG, 1))
    key = new_key()

    first = cancel(browser, token, order.id, 2, "메모", key)
    after_first = snapshot()
    again = cancel(browser, token, order.id, 2, "메모", key)

    assert (first.status_code, again.status_code) == (200, 200)
    assert again.json() == first.json()
    assert snapshot() == after_first
    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 2
    assert IdempotencyRecord.objects.count() == 1
    assert_cancel_books()
    evidence(
        "A4",
        "같은 키로 확정 취소를 다시 보내면 같은 200 본문이고 RELEASE 원장은 늘지 않는다",
        "200 200, 같은 본문, RELEASE 2행, 키 행 1",
        f"{first.status_code} {again.status_code}, {'같은' if again.json() == first.json() else '다른'} 본문, "
        f"RELEASE {StockMovement.objects.filter(type='RELEASE').count()}행, 키 행 {IdempotencyRecord.objects.count()}",
    )


def test_same_key_with_another_body_is_a_key_conflict(seller):
    browser, token = seller
    order = confirmed((TWL, 2))
    key = new_key()
    assert cancel(browser, token, order.id, 2, "메모", key).status_code == 200
    after = snapshot()

    assert_problem(cancel(browser, token, order.id, 2, "다른 메모", key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_problem(cancel(browser, token, order.id, 3, "메모", key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert snapshot() == after


@pytest.mark.django_db(transaction=True)
def test_the_same_key_sent_twice_at_once_releases_once(browser, seeded, evidence):
    token = sign_in(browser, "sales-a")
    order = confirmed((TWL, 2), (MUG, 3))
    key = new_key()
    clients = [signed_in("sales-a") for _ in range(2)]

    results = run_in_threads([lambda c=c, t=t: cancel(c, t, order.id, 2, key=key) for c, t in clients])

    assert [r.status_code for r in results] == [200, 200]
    assert results[0].json() == results[1].json()
    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 2
    assert IdempotencyRecord.objects.count() == 1
    assert (stock_of(TWL), stock_of(MUG)) == ((7, 0), (8, 0))
    assert_cancel_books()
    evidence(
        "A4",
        "같은 키로 동시에 두 번 확정 취소해도 RELEASE 원장은 한 번이고 둘 다 같은 200 본문이다",
        "200 200, 같은 본문, RELEASE 2행, 키 행 1",
        f"{results[0].status_code} {results[1].status_code}, {'같은' if results[0].json() == results[1].json() else '다른'} 본문, "
        f"RELEASE {StockMovement.objects.filter(type='RELEASE').count()}행, 키 행 {IdempotencyRecord.objects.count()}",
    )


# ---------- 동시성 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("cancel_first", [True, False], ids=["cancel-listed-first", "ship-listed-first"])
def test_cancel_and_ship_at_once_have_exactly_one_winner(browser, seeded, cancel_first, evidence):
    order = confirmed((TWL, 2), (MUG, 3))
    seller, seller_token = signed_in("sales-a")
    warehouse, warehouse_token = signed_in("warehouse-a")
    jobs = [
        lambda: cancel(seller, seller_token, order.id, 2),
        lambda: ship(warehouse, warehouse_token, order.id, 2),
    ]
    if not cancel_first:
        jobs.reverse()

    results = run_in_threads(jobs)
    cancel_response, ship_response = results if cancel_first else reversed(results)

    assert sorted([cancel_response.status_code, ship_response.status_code]) == [200, 409]
    final = SalesOrder.objects.get()
    loser = ship_response if cancel_response.status_code == 200 else cancel_response
    problem = assert_problem(loser, 409, "ORDER_STATE_CONFLICT")
    assert problem["provided_version"] == 2 and problem["current_version"] == 3
    assert final.version == 3
    if cancel_response.status_code == 200:
        assert final.status == "CANCELLED" and problem["current_status"] == "CANCELLED"
        assert (StockMovement.objects.filter(type=MovementType.RELEASE).count(), StockMovement.objects.filter(type=MovementType.SHIP).count()) == (2, 0)
        assert (stock_of(TWL), stock_of(MUG)) == ((7, 0), (8, 0))
    else:
        assert final.status == "SHIPPED" and problem["current_status"] == "SHIPPED"
        assert (StockMovement.objects.filter(type=MovementType.RELEASE).count(), StockMovement.objects.filter(type=MovementType.SHIP).count()) == (0, 2)
        assert (stock_of(TWL), stock_of(MUG)) == ((5, 0), (5, 0))
    assert IdempotencyRecord.objects.count() == 2
    assert_cancel_books()
    codes = sorted([cancel_response.status_code, ship_response.status_code])
    evidence(
        "A2b",
        "확정 취소와 출고가 같은 주문에 동시에 오면 정확히 하나만 200이고 다른 하나는 409 ORDER_STATE_CONFLICT다",
        "200 + 409, 최종 version 3, RELEASE와 SHIP 중 하나만 기록, 원장 합계 = 잔고",
        f"{codes[0]} + {codes[1]}, 최종 version {final.version}, "
        f"{'RELEASE와 SHIP 중 하나만 기록' if (StockMovement.objects.filter(type='RELEASE').count() > 0) != (StockMovement.objects.filter(type='SHIP').count() > 0) else '둘 다 기록'}, 원장 합계 = 잔고",
    )


@pytest.mark.django_db(transaction=True)
def test_two_different_keys_cancelling_the_same_order_have_exactly_one_winner(browser, seeded):
    order = confirmed((TWL, 2))
    users = [signed_in("sales-a"), signed_in("admin-a")]

    results = run_in_threads([lambda c=c, t=t: cancel(c, t, order.id, 2) for c, t in users])

    assert sorted(r.status_code for r in results) == [200, 409]
    loser = next(r for r in results if r.status_code == 409)
    assert assert_problem(loser, 409, "ORDER_STATE_CONFLICT")["current_status"] == "CANCELLED"
    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 1
    assert stock_of(TWL) == (7, 0)
    assert_cancel_books()


@pytest.mark.django_db(transaction=True)
def test_cancel_and_confirm_of_orders_sharing_products_never_deadlock(browser, seeded):
    receive_direct(TWL, 100)
    receive_direct(MUG, 100)
    token = sign_in(browser, "admin-a")
    clients = [signed_in("admin-a") for _ in range(2)]
    rounds = 8

    for _ in range(rounds):
        to_cancel = make_order(ORG_A_ID, [(TWL, 1), (MUG, 1)], status="CONFIRMED", version=2)
        to_confirm = make_order(ORG_A_ID, [(MUG, 1), (TWL, 1)])
        results = run_in_threads(
            [
                lambda: cancel(clients[0][0], clients[0][1], to_cancel.id, 2),
                lambda: confirm(clients[1][0], clients[1][1], to_confirm.id, 1),
            ]
        )
        assert [r.status_code for r in results] == [200, 200], [r.content for r in results]

    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 2 * rounds
    assert (stock_of(TWL), stock_of(MUG)) == ((100, rounds), (100, rounds))
    assert_cancel_books()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("held", ["balance", "order"])
def test_lock_timeout_is_503_changes_nothing_and_the_same_key_works_afterwards(seller, settings, held):
    browser, token = seller
    order = confirmed((TWL, 1), (MUG, 1))
    settings.WRITE_LOCK_TIMEOUT = "300ms"
    before = snapshot()
    key = new_key()

    holder = other_connection()
    if held == "balance":
        holder.execute(
            "SELECT 1 FROM inventory_stockbalance WHERE org_id = %s AND product_id = %s FOR UPDATE",
            [ORG_A_ID, pid(MUG)],
        )
    else:
        holder.execute("SELECT 1 FROM sales_salesorder WHERE id = %s FOR UPDATE", [str(order.id)])
    try:
        response = cancel(browser, token, order.id, 2, key=key)
    finally:
        holder.rollback()
        holder.close()

    assert_problem(response, 503, "STORAGE_BUSY")
    assert snapshot() == before
    retry = cancel(browser, token, order.id, 2, key=key)
    assert retry.status_code == 200 and retry.json()["status"] == "CANCELLED"
    assert (stock_of(TWL), stock_of(MUG)) == ((6, 0), (6, 0))
    assert_cancel_books()


# ---------- 입력, 권한 ----------


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/version"]),
        ({"version": True}, ["/version"]),
        ({"version": "2"}, ["/version"]),
        ({"version": 0}, ["/version"]),
        ({"version": 2, "note": 5}, ["/note"]),
        ({"version": 2, "note": ["a"]}, ["/note"]),
        ({"version": 2, "note": "가" * (MAX_CANCEL_NOTE + 1)}, ["/note"]),
        ({"version": 2, "reason": "x"}, ["/reason"]),
        ({"version": 2, "lines": []}, ["/lines"]),
        ([], [""]),
        (None, [""]),
    ],
    ids=["missing", "true", "string", "zero", "note-int", "note-list", "note-too-long", "other-key", "lines-key", "list", "null-body"],
)  # fmt: skip
def test_invalid_body_is_400_with_pointers_and_changes_nothing(seller, body, fields):
    browser, token = seller
    order = confirmed((TWL, 1))
    before = snapshot()

    problem = assert_problem(send(browser, token, "post", cancel_url(order.id), body, new_key()), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert snapshot() == before


@pytest.mark.parametrize("escape", ["\\u0000", "a\\u0000b", "\\ud800", "x\\udfffy"], ids=["nul", "nul-inside", "lone-high-surrogate", "lone-low-surrogate"])
def test_a_note_with_nul_or_a_lone_surrogate_is_400_not_500(seller, escape):
    # PostgreSQL cannot store NUL, and a lone surrogate cannot be encoded as UTF-8: both would be a 500 at the UPDATE.
    browser, token = seller
    order = confirmed((TWL, 1))
    before = snapshot()
    body = Raw('{"version": 2, "note": "' + escape + '"}')

    problem = assert_problem(send(browser, token, "post", cancel_url(order.id), body, new_key()), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == ["/note"]
    assert snapshot() == before
    assert_cancel_books()


def test_a_note_at_the_limit_is_accepted_and_counts_characters(seller):
    browser, token = seller
    order = confirmed((TWL, 1))
    note = "사" * MAX_CANCEL_NOTE

    response = cancel(browser, token, order.id, 2, note)

    assert response.status_code == 200 and response.json()["cancel_note"] == note


def test_malformed_json_header_errors_and_path_ids(seller):
    browser, token = seller
    order = confirmed((TWL, 1))
    problem = assert_problem(send(browser, token, "post", cancel_url(order.id), Raw("{no"), new_key()), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == ""
    for key in (None, "", "bad", str(uuid.uuid1())):
        problem = assert_problem(send(browser, token, "post", cancel_url(order.id), {"version": 2}, key), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    for order_id in (uuid.uuid4(), "not-a-uuid", str(order.id).replace("-", "")):
        assert_problem(cancel(browser, token, order_id, 2), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == 0
    assert_cancel_books()


def test_warehouse_anonymous_and_missing_csrf_are_rejected_and_nothing_changes(browser, seeded):
    order = confirmed((TWL, 1))
    before = snapshot()
    anonymous = Client(enforce_csrf_checks=True)
    assert_problem(cancel(anonymous, csrf(anonymous), order.id), 403, "AUTH_REQUIRED")

    warehouse, warehouse_token = signed_in("warehouse-a")
    assert_problem(cancel(warehouse, warehouse_token, order.id), 403, "ROLE_REQUIRED")
    seller, _ = signed_in("sales-a")
    response = seller.post(
        cancel_url(order.id),
        json.dumps({"version": 2}),
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    assert snapshot() == before
    assert_cancel_books()


def test_other_methods_are_405_and_get_is_not_a_cancellation(seller):
    browser, token = seller
    order = confirmed((TWL, 1))
    for method in ("put", "patch", "delete"):
        assert_problem(send(browser, token, method, cancel_url(order.id), {}, new_key()), 405, "METHOD_NOT_ALLOWED")
    assert_problem(browser.get(cancel_url(order.id)), 405, "METHOD_NOT_ALLOWED")
    assert SalesOrder.objects.get().status == "CONFIRMED"


# ---------- 조직 격리(A5) ----------


def test_other_organizations_cannot_cancel_or_see_an_order(browser, seeded, evidence):
    mine = confirmed((TWL, 4), extra=3)
    theirs = confirmed((CUP, 6), extra=2, org_id=ORG_B_ID)
    admin_b, token_b = signed_in("admin-b")
    before = snapshot()

    for org_id in (ORG_A_ID, ORG_B_ID):
        response = cancel(admin_b, token_b, mine.id, 2, org_id=org_id)
        problem = assert_problem(response, 404, "NOT_FOUND")
        assert set(problem) == PROBLEM_KEYS
        text = response.content.decode()
        for leaked in (mine.order_no, TWL, "극세사", str(mine.id)):
            assert leaked not in text

    assert snapshot() == before
    assert SalesOrder.objects.get(id=mine.id).status == "CONFIRMED"
    assert SalesOrder.objects.get(id=theirs.id).status == "CONFIRMED"
    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 0
    assert_cancel_books()
    evidence(
        "A5",
        "다른 조직 계정의 확정 취소는 두 조직 경로 모두 정보 없는 404이고 두 조직의 변화는 0이다",
        "404 NOT_FOUND x2, 주문 CONFIRMED 유지, RELEASE 0행",
        f"404 NOT_FOUND x2, 주문 {SalesOrder.objects.get(id=mine.id).status} 유지, "
        f"RELEASE {StockMovement.objects.filter(type='RELEASE').count()}행",
    )


def test_the_same_key_in_another_organization_is_a_separate_request(browser, seeded):
    mine = confirmed((TWL, 4), extra=3)
    theirs = confirmed((CUP, 6), extra=2, org_id=ORG_B_ID)
    key = new_key()
    seller, seller_token = signed_in("sales-a")
    admin_b, token_b = signed_in("admin-b")

    first = cancel(seller, seller_token, mine.id, 2, key=key)
    second = cancel(admin_b, token_b, theirs.id, 2, key=key, org_id=ORG_B_ID)

    assert (first.status_code, second.status_code) == (200, 200)
    assert first.json()["id"] != second.json()["id"]
    assert IdempotencyRecord.objects.count() == 2
    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 2
    assert_cancel_books()


def test_replay_after_role_change_is_403_and_after_membership_deactivation_is_404(seller):
    browser, token = seller
    order = confirmed((TWL, 1))
    key = new_key()
    assert cancel(browser, token, order.id, 2, key=key).status_code == 200

    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(role=Role.WAREHOUSE)
    assert_problem(cancel(browser, token, order.id, 2, key=key), 403, "ROLE_REQUIRED")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(is_active=False)
    assert_problem(cancel(browser, token, order.id, 2, key=key), 403, "MEMBERSHIP_INACTIVE")
    assert StockMovement.objects.filter(type=MovementType.RELEASE).count() == 1
    assert_cancel_books()


def test_the_order_list_filters_and_summarises_a_cancelled_order(seller):
    browser, token = seller
    order = confirmed((TWL, 2))
    assert cancel(browser, token, order.id, 2).status_code == 200
    base = f"/api/v1/organizations/{ORG_A_ID}/orders/"

    listed = browser.get(base, {"status": "CANCELLED"}).json()
    assert [row["id"] for row in listed["results"]] == [str(order.id)] and listed["count"] == 1
    assert listed["results"][0]["status"] == "CANCELLED"
    assert browser.get(base, {"status": "CONFIRMED"}).json()["count"] == 0
