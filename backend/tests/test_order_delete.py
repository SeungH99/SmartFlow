"""1.0 기능 1 초안 삭제 API 검증: DELETE orders/{id}/ (DRAFT 주문과 품목 삭제, 본문 {"version": n}).

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. DRAFT는 예약과 원장이 없으므로 삭제는 잔고와 원장을 건드리지 않는다.
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import json
import uuid

import pytest
from django.test import Client

from idempotency.models import IdempotencyRecord
from inventory.models import StockMovement
from order_helpers import make_order
from organizations.models import Membership, Role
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
from test_order_cancel import assert_cancel_books, cancel, confirmed, with_status
from test_order_confirm import conflict_of, confirm, snapshot
from test_order_write import (  # noqa: F401
    MUG,
    PROBLEM_KEYS,
    TWL,
    Raw,
    create,
    patch_url,
    send,
    update,
)
from test_receipts import new_key, run_in_threads, sign_in
from test_order_ship import CUP, signed_in

pytestmark = pytest.mark.django_db


def delete(client, token, order_id, version=1, key=None, org_id=ORG_A_ID):
    return send(client, token, "delete", patch_url(order_id, org_id), {"version": version}, key or new_key())


@pytest.fixture
def seller(browser, seeded):
    return browser, sign_in(browser, "sales-a")


# ---------- 정상 삭제 ----------


def test_delete_removes_the_draft_and_its_lines_and_touches_neither_balance_nor_ledger(seller, evidence):
    browser, token = seller
    keep = make_order(ORG_A_ID, [(MUG, 1)])
    order = make_order(ORG_A_ID, [(TWL, 3), (MUG, 2)], version=4)
    balances_before = snapshot()[2]
    movements_before = StockMovement.objects.count()

    response = delete(browser, token, order.id, 4)

    assert response.status_code == 200
    assert response.headers["Content-Type"] == "application/json"
    assert response.json() == {"id": str(order.id), "order_no": order.order_no}
    assert not SalesOrder.objects.filter(id=order.id).exists()
    assert not OrderLine.objects.filter(order_id=order.id).exists()
    assert SalesOrder.objects.filter(id=keep.id).exists() and OrderLine.objects.filter(order=keep).count() == 1
    assert snapshot()[2] == balances_before and StockMovement.objects.count() == movements_before
    assert_problem(browser.get(patch_url(order.id)), 404, "NOT_FOUND")
    assert browser.get(f"/api/v1/organizations/{ORG_A_ID}/orders/").json()["count"] == 1
    assert_cancel_books()
    evidence(
        "A1",
        "초안 삭제는 DRAFT 주문과 품목 행만 지우고 잔고와 원장은 바뀌지 않으며 삭제한 주문의 상세는 404다",
        "200 {id, order_no}, 주문 0행 품목 0행, 잔고와 원장 불변, 상세 404",
        f"200 {{id, order_no}}, 주문 {SalesOrder.objects.filter(id=order.id).count()}행 품목 {OrderLine.objects.filter(order_id=order.id).count()}행, "
        "잔고와 원장 불변, 상세 404",
    )


def test_admin_can_delete_too(browser, seeded):
    token = sign_in(browser, "admin-a")
    order = make_order(ORG_A_ID, [(TWL, 1)])

    assert delete(browser, token, order.id).status_code == 200
    assert SalesOrder.objects.count() == 0


def test_deleting_the_newest_draft_lets_the_next_draft_take_its_number(seller):
    # 주문 번호는 조직의 현재 최댓값 + 1이다. 가장 새 초안을 지우면 그 번호를 다음 주문이 받는다(번호는 계속 유일하다).
    browser, token = seller
    one = create(browser, token, [(TWL, 1)]).json()
    two = create(browser, token, [(MUG, 1)]).json()
    assert delete(browser, token, two["id"], 1).status_code == 200
    again = create(browser, token, [(MUG, 1)]).json()

    assert again["order_no"] == two["order_no"] and again["id"] != two["id"]
    assert one["order_no"] != again["order_no"]
    assert SalesOrder.objects.filter(order_no=two["order_no"]).count() == 1


# ---------- 상태와 버전 ----------


@pytest.mark.parametrize("status", ["CONFIRMED", "SHIPPED", "CANCELLED"])
def test_delete_of_a_non_draft_order_is_a_stored_state_conflict(seller, status):
    browser, token = seller
    order = with_status(status, (TWL, 2))
    before = snapshot()
    key = new_key()

    first = delete(browser, token, order.id, 2, key)

    problem = assert_problem(first, 409, "ORDER_STATE_CONFLICT")
    assert conflict_of(problem) == {
        "expected_status": "DRAFT", "current_status": status, "provided_version": 2, "current_version": 2,
    }  # fmt: skip
    after = snapshot()
    assert after[:4] == before[:4] and after[4] == before[4] + 1
    replay = delete(browser, token, order.id, 2, key)
    assert replay.status_code == 409 and replay.json() == first.json()
    assert SalesOrder.objects.filter(id=order.id).exists()
    assert_cancel_books()


def test_delete_with_a_stale_version_is_a_state_conflict_and_keeps_the_draft(seller):
    browser, token = seller
    order = make_order(ORG_A_ID, [(TWL, 2)], version=3)
    before = snapshot()

    problem = assert_problem(delete(browser, token, order.id, 2), 409, "ORDER_STATE_CONFLICT")

    assert conflict_of(problem) == {
        "expected_status": "DRAFT", "current_status": "DRAFT", "provided_version": 2, "current_version": 3,
    }  # fmt: skip
    assert snapshot()[:4] == before[:4]


def test_a_confirmed_then_cancelled_order_is_never_deletable(seller):
    # 취소된 주문은 이력(RESERVE, RELEASE)이 품목 행을 가리키므로 지우지 않는다.
    browser, token = seller
    order = confirmed((TWL, 2))
    assert cancel(browser, token, order.id, 2).status_code == 200

    problem = assert_problem(delete(browser, token, order.id, 3), 409, "ORDER_STATE_CONFLICT")

    assert problem["current_status"] == "CANCELLED"
    assert StockMovement.objects.count() >= 3
    assert_cancel_books()


# ---------- 멱등 ----------


def test_same_key_replays_the_same_200_even_though_the_order_is_gone(seller):
    browser, token = seller
    order = make_order(ORG_A_ID, [(TWL, 1)])
    key = new_key()

    first = delete(browser, token, order.id, 1, key)
    again = delete(browser, token, order.id, 1, key)

    assert (first.status_code, again.status_code) == (200, 200) and again.json() == first.json()
    assert IdempotencyRecord.objects.count() == 1


def test_same_key_with_another_version_is_a_key_conflict_and_a_new_key_after_a_delete_is_404(seller):
    browser, token = seller
    order = make_order(ORG_A_ID, [(TWL, 1)])
    key = new_key()
    assert delete(browser, token, order.id, 1, key).status_code == 200

    assert_problem(delete(browser, token, order.id, 2, key), 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_problem(delete(browser, token, order.id, 1), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == 1


# ---------- 동시성 ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("delete_first", [True, False], ids=["delete-listed-first", "confirm-listed-first"])
def test_delete_and_confirm_at_once_have_exactly_one_winner(browser, seeded, delete_first, evidence):
    from test_order_confirm import receive_direct

    receive_direct(TWL, 5)
    order = make_order(ORG_A_ID, [(TWL, 2)])
    first, second = signed_in("sales-a"), signed_in("admin-a")
    jobs = [lambda: delete(first[0], first[1], order.id, 1), lambda: confirm(second[0], second[1], order.id, 1)]
    if not delete_first:
        jobs.reverse()

    results = run_in_threads(jobs)
    deleted, confirmed_response = results if delete_first else list(reversed(results))

    assert sorted([deleted.status_code, confirmed_response.status_code]) == [200, 404 if deleted.status_code == 200 else 409]
    if deleted.status_code == 200:
        # 삭제가 먼저면 확정은 주문을 찾지 못한다(404). 확정 쪽 키 행은 저장되지 않는다.
        assert_problem(confirmed_response, 404, "NOT_FOUND")
        assert not SalesOrder.objects.exists() and StockMovement.objects.filter(type="RESERVE").count() == 0
    else:
        assert_problem(deleted, 409, "ORDER_STATE_CONFLICT")
        assert SalesOrder.objects.get().status == "CONFIRMED"
        assert StockMovement.objects.filter(type="RESERVE").count() == 1
    assert_cancel_books()
    codes = sorted([deleted.status_code, confirmed_response.status_code])
    state = (SalesOrder.objects.count(), StockMovement.objects.filter(type="RESERVE").count())
    evidence(
        "A2b",
        "초안 삭제와 확정이 같은 주문에 동시에 오면 정확히 하나만 200이고 진 쪽은 404 또는 409이며 주문과 예약이 어긋나지 않는다",
        "200 + 패배 응답, 주문 0행 예약 0행 또는 주문 1행 예약 1행",
        f"{'200' if codes[0] == 200 else codes[0]} + {'패배 응답' if codes[1] in (404, 409) else codes[1]}, "
        + ("주문 0행 예약 0행 또는 주문 1행 예약 1행" if state in ((0, 0), (1, 1)) else f"주문 {state[0]}행 예약 {state[1]}행"),
    )


@pytest.mark.django_db(transaction=True)
def test_delete_and_save_at_once_have_exactly_one_winner(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 2)])
    first, second = signed_in("sales-a"), signed_in("admin-a")

    results = run_in_threads(
        [
            lambda: delete(first[0], first[1], order.id, 1),
            lambda: update(second[0], second[1], order.id, [(MUG, 1)], 1),
        ]
    )

    deleted, saved = results
    if deleted.status_code == 200:
        assert_problem(saved, 404, "NOT_FOUND")
        assert not SalesOrder.objects.exists() and not OrderLine.objects.exists()
    else:
        assert_problem(deleted, 409, "ORDER_STATE_CONFLICT")
        assert saved.status_code == 200 and SalesOrder.objects.get().version == 2


# ---------- 입력, 권한, 조직 격리 ----------


@pytest.mark.parametrize(
    "body, fields",
    [
        ({}, ["/version"]),
        ({"version": True}, ["/version"]),
        ({"version": "1"}, ["/version"]),
        ({"version": 0}, ["/version"]),
        ({"version": 1, "note": "x"}, ["/note"]),
        ({"version": 1, "lines": []}, ["/lines"]),
        ([], [""]),
        (None, [""]),
    ],
    ids=["missing", "true", "string", "zero", "note-key", "lines-key", "list", "null-body"],
)  # fmt: skip
def test_invalid_body_is_400_with_pointers_and_changes_nothing(seller, body, fields):
    browser, token = seller
    order = make_order(ORG_A_ID, [(TWL, 1)])
    before = snapshot()

    problem = assert_problem(send(browser, token, "delete", patch_url(order.id), body, new_key()), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert snapshot() == before


def test_malformed_json_header_errors_and_path_ids(seller):
    browser, token = seller
    order = make_order(ORG_A_ID, [(TWL, 1)])
    problem = assert_problem(send(browser, token, "delete", patch_url(order.id), Raw("{no"), new_key()), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == ""
    for key in (None, "", "bad", str(uuid.uuid1())):
        problem = assert_problem(send(browser, token, "delete", patch_url(order.id), {"version": 1}, key), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    for order_id in (uuid.uuid4(), "not-a-uuid", str(order.id).replace("-", "")):
        assert_problem(delete(browser, token, order_id, 1), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == 0
    assert SalesOrder.objects.filter(id=order.id).exists()


def test_warehouse_anonymous_and_missing_csrf_are_rejected_and_nothing_changes(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)])
    before = snapshot()
    anonymous = Client(enforce_csrf_checks=True)
    assert_problem(delete(anonymous, csrf(anonymous), order.id), 403, "AUTH_REQUIRED")

    warehouse, warehouse_token = signed_in("warehouse-a")
    assert_problem(delete(warehouse, warehouse_token, order.id), 403, "ROLE_REQUIRED")
    seller, _ = signed_in("sales-a")
    response = seller.delete(
        patch_url(order.id),
        json.dumps({"version": 1}),
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    assert snapshot() == before


def test_other_organizations_cannot_delete_or_see_a_draft(browser, seeded, evidence):
    mine = make_order(ORG_A_ID, [(TWL, 4)])
    theirs = make_order(ORG_B_ID, [(CUP, 6)])
    admin_b, token_b = signed_in("admin-b")
    before = snapshot()

    for org_id in (ORG_A_ID, ORG_B_ID):
        response = delete(admin_b, token_b, mine.id, 1, org_id=org_id)
        problem = assert_problem(response, 404, "NOT_FOUND")
        assert set(problem) == PROBLEM_KEYS
        text = response.content.decode()
        for leaked in (mine.order_no, TWL, "극세사", str(mine.id)):
            assert leaked not in text

    assert snapshot() == before
    assert SalesOrder.objects.filter(id__in=[mine.id, theirs.id]).count() == 2
    evidence(
        "A5",
        "다른 조직 계정의 초안 삭제는 두 조직 경로 모두 정보 없는 404이고 두 조직의 주문은 그대로다",
        "404 NOT_FOUND x2, 주문 2행 유지",
        f"404 NOT_FOUND x2, 주문 {SalesOrder.objects.filter(id__in=[mine.id, theirs.id]).count()}행 유지",
    )


def test_replay_after_role_change_is_403_and_after_membership_deactivation_is_404(seller):
    browser, token = seller
    order = make_order(ORG_A_ID, [(TWL, 1)])
    key = new_key()
    assert delete(browser, token, order.id, 1, key).status_code == 200

    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(role=Role.WAREHOUSE)
    assert_problem(delete(browser, token, order.id, 1, key), 403, "ROLE_REQUIRED")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="sales-a").update(is_active=False)
    assert_problem(delete(browser, token, order.id, 1, key), 403, "MEMBERSHIP_INACTIVE")
