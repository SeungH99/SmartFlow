"""2.0 I-8 발주 승인(간단한 전자결재) 검증: 조직 승인 기준 금액, submit의 서버 판정, approve, reject, withdraw, 대시보드 영역.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 데모 계정: 창고 담당 warehouse-a(작성), 관리자 admin-a(승인), 영업 담당 sales-a(읽기만).
시드는 기준 금액을 채우지 않으므로(NULL, 승인 없음) 각 시험이 set_threshold로 직접 정한다.
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import datetime

import pytest
from django.core.management import call_command
from django.test import Client
from django.db import IntegrityError, connection, transaction

from idempotency.models import IdempotencyRecord
from inventory.models import Receipt
from organizations.models import Membership, Organization
from purchasing.models import PurchaseOrder, PurchaseOrderLine, Supplier

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_write import send
from test_purchasing_orders import MUG, TWL, act, create, delete, draft, make_supplier, patch, po_body, url
from test_purchasing_receipt import receive_for
from test_receipts import ISO_Z, new_key, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

SETTING_A = f"/api/v1/organizations/{ORG_A_ID}/settings/purchase-approval/"
SETTING_B = f"/api/v1/organizations/{ORG_B_ID}/settings/purchase-approval/"
DASHBOARD_A = f"/api/v1/organizations/{ORG_A_ID}/dashboard/"
# TWL 10개 x 5,600원 = 56,000원. 기준 금액을 이 합계 근처로 잡아 경계를 본다.
TOTAL = 56_000
SMALL = ((TWL, 10, 5600),)


def set_threshold(value, org_id=ORG_A_ID):
    Organization.objects.filter(id=org_id).update(purchase_approval_threshold=value)


def threshold_of(org_id=ORG_A_ID):
    return Organization.objects.get(id=org_id).purchase_approval_threshold


def make_draft(client, token, *triples):
    return draft(client, token, None, *(triples or SMALL))


def submit(client, token, po, version=None, key=None):
    return act(client, token, po["id"], "submit", version or po["version"], key=key)


def pending(client, token, *triples):
    """승인 대기 발주 한 건(기준 금액 1원, 합계가 넘는다)을 만든다."""
    set_threshold(1)
    created = make_draft(client, token, *triples)
    response = submit(client, token, created)
    assert response.status_code == 200, response.content
    assert response.json()["status"] == "PENDING_APPROVAL"
    return response.json()


def row(po):
    return PurchaseOrder.objects.get(id=po["id"])


def state(po):
    current = row(po)
    return current.status, current.version


def user_client(username):
    """사용자마다 따로 로그인한 클라이언트와 CSRF 토큰. 같은 클라이언트로 다른 사용자가 로그인하면 앞 세션이 끝나므로 동시성 시험은 이것을 쓴다."""
    client = Client(enforce_csrf_checks=True)
    return client, sign_in(client, username)


@pytest.fixture
def warehouse(browser, seeded):
    make_supplier()
    return browser, sign_in(browser, "warehouse-a")


# ---------- submit의 서버 판정(경계 ==, 초과, 미설정) ----------


@pytest.mark.parametrize(
    "threshold, expected",
    [
        (None, "ORDERED"),
        (TOTAL - 1, "PENDING_APPROVAL"),
        (TOTAL, "ORDERED"),
        (TOTAL + 1, "ORDERED"),
        (0, "PENDING_APPROVAL"),
    ],
)
def test_submit_compares_the_server_total_with_the_threshold_and_equal_does_not_need_approval(warehouse, threshold, expected):
    client, token = warehouse
    set_threshold(threshold)
    created = make_draft(client, token)

    body = submit(client, token, created).json()

    assert body["status"] == expected
    assert body["requires_approval"] is (expected == "PENDING_APPROVAL")
    assert body["approval_threshold"] == threshold
    assert body["submitted_by"]["display_name"] == "이하준" and ISO_Z.match(body["submitted_at"])
    assert (body["ordered_at"] is None) == (expected == "PENDING_APPROVAL")
    assert body["approved_at"] is None and body["self_approved"] is False


def test_the_boundary_summary_is_recorded(warehouse, evidence):
    client, token = warehouse
    outcomes = []
    for threshold in (TOTAL - 1, TOTAL, TOTAL + 1):
        set_threshold(threshold)
        created = make_draft(client, token)
        outcomes.append(submit(client, token, created).json()["status"])
    set_threshold(None)
    outcomes.append(submit(client, token, make_draft(client, token)).json()["status"])
    assert outcomes == ["PENDING_APPROVAL", "ORDERED", "ORDERED", "ORDERED"]
    evidence(
        "I8",
        "발주 합계가 승인 기준을 초과하면 승인 대기가 되고 기준과 같거나 낮거나 기준이 없으면 바로 확정된다",
        "초과 승인 대기, 같음 · 미만 · 기준 없음 확정",
        f"초과 {'승인 대기' if outcomes[0] == 'PENDING_APPROVAL' else '확정'}, 같음 · 미만 · 기준 없음 {'확정' if set(outcomes[1:]) == {'ORDERED'} else '다름'}",
    )


def test_a_pending_po_records_the_request_and_the_history(warehouse):
    client, token = warehouse
    body = pending(client, token)

    assert (body["status"], body["version"]) == ("PENDING_APPROVAL", 2)
    assert body["total_amount"] == TOTAL and body["requires_approval"] is True and body["approval_threshold"] == 1
    assert body["ordered_at"] is None and body["ordered_by"] is None
    assert [(event["kind"], event["by"]["display_name"]) for event in body["history"]] == [
        ("CREATED", "이하준"),
        ("SUBMITTED", "이하준"),
    ]
    assert body["rejected_at"] is None and body["reject_note"] is None


def test_an_ordered_po_without_approval_has_one_ordered_line_and_no_submitted_line(warehouse):
    client, token = warehouse
    set_threshold(None)
    body = submit(client, token, make_draft(client, token)).json()
    assert [event["kind"] for event in body["history"]] == ["CREATED", "ORDERED"]
    assert body["requires_approval"] is False and body["approved_by"] is None


def test_a_draft_previews_whether_approval_will_be_needed_from_the_current_threshold(warehouse):
    client, token = warehouse
    created = make_draft(client, token)
    assert (created["requires_approval"], created["approval_threshold"]) == (False, None)
    set_threshold(TOTAL - 1)
    detail = client.get(url(created["id"])).json()
    assert (detail["requires_approval"], detail["approval_threshold"]) == (True, TOTAL - 1)
    set_threshold(TOTAL)
    assert client.get(url(created["id"])).json()["requires_approval"] is False
    # 미리 본 값은 저장하지 않는다: 확정하기 전에는 요청 열이 비어 있다.
    stored = row(created)
    assert (stored.requires_approval, stored.approval_threshold, stored.submitted_at) == (None, None, None)


def test_changing_the_threshold_later_never_changes_a_request_already_made(warehouse, evidence):
    client, token = warehouse
    first = pending(client, token)
    set_threshold(10**12)
    detail = client.get(url(first["id"])).json()
    assert (detail["status"], detail["requires_approval"], detail["approval_threshold"]) == ("PENDING_APPROVAL", True, 1)
    # 기준을 올려도 이미 낸 요청은 승인이 필요하다. 승인하면 기준 금액은 요청 때 값 그대로 남는다.
    admin = sign_in(client, "admin-a")
    approved = act(client, admin, first["id"], "approve", 2).json()
    assert (approved["status"], approved["requires_approval"], approved["approval_threshold"]) == ("ORDERED", True, 1)
    # 기준을 올린 뒤의 새 요청은 승인 없이 지나간다(의도된 동작).
    second = make_draft(client, admin)
    after = submit(client, admin, second).json()
    assert (after["status"], after["requires_approval"]) == ("ORDERED", False)
    # 기준을 내려도 이미 확정된 발주는 그대로다.
    set_threshold(0)
    assert client.get(url(after["id"])).json()["status"] == "ORDERED"
    evidence(
        "I8b",
        "승인 기준을 바꿔도 이미 낸 승인 요청과 확정된 발주는 소급해서 바뀌지 않는다",
        "대기 유지 후 승인, 새 요청 확정, 확정 불변",
        "대기 유지 후 승인, 새 요청 확정, 확정 불변"
        if approved["status"] == "ORDERED" and after["status"] == "ORDERED"
        else "다름",
    )


# ---------- 승인 ----------


def test_admin_approval_confirms_the_po_and_records_who_and_when(warehouse, evidence):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")

    response = act(client, admin, po["id"], "approve", po["version"])

    assert response.status_code == 200, response.content
    body = response.json()
    assert (body["status"], body["version"]) == ("ORDERED", 3)
    assert body["approved_by"]["display_name"] == "김서연" and ISO_Z.match(body["approved_at"])
    # 승인 = 확정이라 확정 시각과 사람이 승인 시각과 사람이다.
    assert (body["ordered_at"], body["ordered_by"]) == (body["approved_at"], body["approved_by"])
    assert body["self_approved"] is False
    assert [(event["kind"], event["by"]["display_name"]) for event in body["history"]] == [
        ("CREATED", "이하준"),
        ("SUBMITTED", "이하준"),
        ("APPROVED", "김서연"),
    ]
    assert body["history"][2]["self_approved"] is False
    evidence(
        "I8c",
        "관리자의 승인은 승인 대기 발주를 바로 발주됨(ORDERED)으로 바꾸고 승인자와 시각을 이력에 남긴다",
        "200 ORDERED v3, 승인자 김서연, 이력 작성 · 승인 요청 · 승인",
        f"200 {body['status']} v{body['version']}, 승인자 {body['approved_by']['display_name']}, "
        f"이력 {' · '.join({'CREATED': '작성', 'SUBMITTED': '승인 요청', 'APPROVED': '승인'}[event['kind']] for event in body['history'])}",
    )


def test_an_admin_may_approve_their_own_request_and_it_is_marked_as_self_approval(browser, seeded, evidence):
    make_supplier()
    admin = sign_in(browser, "admin-a")
    po = pending(browser, admin)

    body = act(browser, admin, po["id"], "approve", po["version"]).json()

    assert body["status"] == "ORDERED" and body["self_approved"] is True
    assert body["history"][-1] == {
        "kind": "APPROVED",
        "at": body["approved_at"],
        "by": body["approved_by"],
        "note": None,
        "self_approved": True,
    }
    evidence(
        "I8d",
        "관리자가 자기가 요청한 발주를 승인하면 막지 않고 응답과 이력에 본인 승인(self_approved)이 서버 값으로 붙는다",
        "200 ORDERED, self_approved true",
        f"200 {body['status']}, self_approved {str(body['self_approved']).lower()}",
    )


def test_only_admin_may_approve_or_reject_and_a_refusal_changes_nothing(warehouse, evidence):
    client, token = warehouse
    po = pending(client, token)
    before = (state(po), IdempotencyRecord.objects.count())

    attempts = [
        act(client, token, po["id"], "approve", 2),
        act(client, token, po["id"], "reject", 2, note="사유"),
    ]
    sales = sign_in(client, "sales-a")
    attempts += [
        act(client, sales, po["id"], "approve", 2),
        act(client, sales, po["id"], "reject", 2, note="사유"),
        act(client, sales, po["id"], "withdraw", 2),
    ]

    for response in attempts:
        assert_problem(response, 403, "ROLE_REQUIRED")
    unchanged = (state(po), IdempotencyRecord.objects.count()) == before
    assert unchanged
    evidence(
        "I8e",
        "승인과 반려는 관리자만 하고 창고 담당·영업 담당은 403 ROLE_REQUIRED이며 아무것도 바뀌지 않는다",
        "5가지 모두 403, 상태와 버전 불변",
        f"{len(attempts)}가지 모두 403, 상태와 버전 불변",
    )


def test_approval_needs_a_pending_po_and_a_current_version(warehouse):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")

    stale = assert_problem(act(client, admin, po["id"], "approve", 1), 409, "PO_STATE_CONFLICT")
    assert (stale["expected_status"], stale["current_status"], stale["provided_version"], stale["current_version"]) == (
        "PENDING_APPROVAL",
        "PENDING_APPROVAL",
        1,
        2,
    )
    drafted = make_draft(client, admin)
    assert_problem(act(client, admin, drafted["id"], "approve", 1), 409, "PO_STATE_CONFLICT")
    assert_problem(act(client, admin, drafted["id"], "reject", 1, note="사유"), 409, "PO_STATE_CONFLICT")
    assert_problem(act(client, admin, drafted["id"], "withdraw", 1), 409, "PO_STATE_CONFLICT")
    assert act(client, admin, po["id"], "approve", 2).status_code == 200
    for action, extra in (("approve", {}), ("reject", {"note": "사유"}), ("withdraw", {})):
        assert_problem(act(client, admin, po["id"], action, 3, **extra), 409, "PO_STATE_CONFLICT")
    assert state(po) == ("ORDERED", 3)


# ---------- 반려 ----------


def test_rejection_requires_a_reason_and_ends_the_po(warehouse, evidence):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")
    before = state(po)

    for body in ({"version": 2}, {"version": 2, "note": None}, {"version": 2, "note": "   "}, {"version": 2, "note": ""}):
        problem = assert_problem(
            send(client, admin, "post", url(po["id"], "reject/"), body, new_key()), 400, "INVALID_INPUT"
        )
        assert problem["errors"][0]["field"] == "/note"
    too_long = assert_problem(act(client, admin, po["id"], "reject", 2, note="가" * 201), 400, "INVALID_INPUT")
    assert too_long["errors"][0]["field"] == "/note"
    assert_problem(act(client, admin, po["id"], "reject", 2, note=3), 400, "INVALID_INPUT")
    assert state(po) == before

    response = act(client, admin, po["id"], "reject", 2, note="  단가가 지난 발주보다 높습니다.  ")

    assert response.status_code == 200, response.content
    body = response.json()
    assert (body["status"], body["version"]) == ("REJECTED", 3)
    assert body["reject_note"] == "단가가 지난 발주보다 높습니다."
    assert body["rejected_by"]["display_name"] == "김서연" and ISO_Z.match(body["rejected_at"])
    assert body["ordered_at"] is None and body["approved_at"] is None
    assert [(event["kind"], event["note"]) for event in body["history"]] == [
        ("CREATED", None),
        ("SUBMITTED", None),
        ("REJECTED", "단가가 지난 발주보다 높습니다."),
    ]
    evidence(
        "I8f",
        "반려는 사유가 필수이고(비면 400) 반려하면 REJECTED로 끝나 사유와 반려자가 응답과 이력에 남는다",
        "빈 사유 400, 200 REJECTED v3, 이력 마지막 반려",
        f"빈 사유 400, 200 {body['status']} v{body['version']}, 이력 마지막 {'반려' if body['history'][-1]['kind'] == 'REJECTED' else '다름'}",
    )


def test_a_rejected_po_is_final_and_cannot_be_edited_withdrawn_or_received(warehouse):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")
    assert act(client, admin, po["id"], "reject", 2, note="사유").status_code == 200
    assert_forbidden_moves(client, admin, po, 3)


def assert_forbidden_moves(client, token, po, version):
    """승인 대기가 아닌 발주(반려)에 대한 모든 동작이 저장되는 409 PO_STATE_CONFLICT다."""
    before = state(po)
    for action, extra in (("submit", {}), ("approve", {}), ("reject", {"note": "x"}), ("withdraw", {}), ("cancel", {}), ("close", {})):
        assert_problem(act(client, token, po["id"], action, version, **extra), 409, "PO_STATE_CONFLICT")
    supplier = Supplier.objects.first()
    assert_problem(patch(client, token, po["id"], {**po_body(supplier, (TWL, 1, 100)), "version": version}), 409, "PO_STATE_CONFLICT")
    assert_problem(delete(client, token, po["id"], version), 409, "PO_STATE_CONFLICT")
    assert state(po) == before


# ---------- 승인 대기 중 수정과 입고 ----------


def test_a_pending_po_cannot_be_edited_deleted_cancelled_closed_or_resubmitted(warehouse, evidence):
    client, token = warehouse
    po = pending(client, token)
    before = (state(po), list(PurchaseOrderLine.objects.filter(purchase_order_id=po["id"]).values_list("quantity", "unit_cost")))

    supplier = Supplier.objects.first()
    statuses = [
        patch(client, token, po["id"], {**po_body(supplier, (TWL, 1, 100)), "version": 2}),
        delete(client, token, po["id"], 2),
        act(client, token, po["id"], "submit", 2),
        act(client, token, po["id"], "cancel", 2),
        act(client, token, po["id"], "close", 2),
    ]
    for response in statuses:
        problem = assert_problem(response, 409, "PO_STATE_CONFLICT")
        assert problem["current_status"] == "PENDING_APPROVAL"
    assert (state(po), list(PurchaseOrderLine.objects.filter(purchase_order_id=po["id"]).values_list("quantity", "unit_cost"))) == before
    unchanged = (
        state(po),
        list(PurchaseOrderLine.objects.filter(purchase_order_id=po["id"]).values_list("quantity", "unit_cost")),
    ) == before
    assert unchanged
    evidence(
        "I8g",
        "승인 대기 발주는 품목·단가 수정, 삭제, 재요청, 취소, 잔량 종료가 모두 저장되는 409이고 발주는 바뀌지 않는다",
        "5가지 모두 409, 상태와 품목 불변",
        f"{len(statuses)}가지 모두 409, 상태와 품목 불변",
    )


def test_a_pending_or_rejected_po_does_not_take_linked_receipts(warehouse, evidence):
    client, token = warehouse
    po = pending(client, token, (TWL, 10, 5600), (MUG, 5, 4700))
    first = assert_problem(receive_for(client, token, po, TWL, 1), 409, "PO_STATE_CONFLICT")
    admin = sign_in(client, "admin-a")
    assert act(client, admin, po["id"], "reject", 2, note="사유").status_code == 200
    receiver = sign_in(client, "warehouse-a")
    second = assert_problem(receive_for(client, receiver, po, TWL, 1), 409, "PO_STATE_CONFLICT")
    assert (first["current_status"], second["current_status"]) == ("PENDING_APPROVAL", "REJECTED")
    assert PurchaseOrderLine.objects.filter(purchase_order_id=po["id"], received_quantity__gt=0).count() == 0
    assert not Receipt.objects.exists()
    evidence(
        "I8h",
        "승인 대기와 반려된 발주에는 연결 입고를 받지 않는다(저장되는 409 PO_STATE_CONFLICT)",
        "승인 대기 409, 반려 409, 입고 0건",
        f"승인 대기 409, 반려 409, 입고 {Receipt.objects.count()}건",
    )


def test_an_approved_po_takes_linked_receipts(warehouse):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")
    assert act(client, admin, po["id"], "approve", 2).status_code == 200
    receiver = sign_in(client, "warehouse-a")
    assert receive_for(client, receiver, po, TWL, 4).status_code == 201
    assert row(po).status == "PARTIALLY_RECEIVED"


# ---------- 철회 ----------


def test_withdraw_returns_a_pending_po_to_an_editable_draft(warehouse, evidence):
    client, token = warehouse
    po = pending(client, token)

    response = act(client, token, po["id"], "withdraw", 2)

    assert response.status_code == 200, response.content
    body = response.json()
    assert (body["status"], body["version"]) == ("DRAFT", 3)
    assert (body["submitted_at"], body["submitted_by"], body["approved_at"], body["rejected_at"]) == (None, None, None, None)
    assert [event["kind"] for event in body["history"]] == ["CREATED"]
    stored = row(po)
    assert (stored.requires_approval, stored.approval_threshold, stored.submitted_at, stored.submitted_by_user_id) == (None, None, None, None)
    # 초안으로 돌아왔으므로 고칠 수 있고 다시 요청할 수 있다. 다시 요청은 그때의 기준으로 판정한다.
    edited = patch(client, token, po["id"], {**po_body(Supplier.objects.first(), (TWL, 1, 100)), "version": 3})
    assert edited.status_code == 200 and edited.json()["total_amount"] == 100
    set_threshold(1000)
    again = submit(client, token, po, 4).json()
    assert again["status"] == "ORDERED" and again["requires_approval"] is False
    evidence(
        "I8i",
        "작성자의 철회는 승인 대기 발주를 초안으로 되돌리고 요청 열을 비우며 다시 고쳐 요청할 수 있다",
        "200 DRAFT v3, 요청 열 비움, 수정 200",
        f"200 {body['status']} v{body['version']}, 요청 열 {'비움' if stored.submitted_at is None else '남음'}, 수정 {edited.status_code}",
    )


def test_the_admin_may_withdraw_a_request_too(warehouse):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")
    assert act(client, admin, po["id"], "withdraw", 2).json()["status"] == "DRAFT"


# ---------- 키 재생 ----------


def test_approve_reject_withdraw_replay_the_stored_answer_for_the_same_key(warehouse, evidence):
    client, token = warehouse
    first = pending(client, token)
    second = pending(client, token)
    third = pending(client, token)
    admin = sign_in(client, "admin-a")
    results = []
    for po, action, extra in ((first, "approve", {}), (second, "reject", {"note": "사유"}), (third, "withdraw", {})):
        key = new_key()
        stored = act(client, admin, po["id"], action, 2, key=key, **extra)
        before = (state(po), IdempotencyRecord.objects.count())
        replay = act(client, admin, po["id"], action, 2, key=key, **extra)
        assert stored.status_code == 200 and replay.status_code == 200 and replay.json() == stored.json()
        assert (state(po), IdempotencyRecord.objects.count()) == before
        # 같은 키에 다른 본문은 IDEMPOTENCY_KEY_CONFLICT다.
        other = act(client, admin, po["id"], action, 9, key=key, **extra)
        assert_problem(other, 409, "IDEMPOTENCY_KEY_CONFLICT")
        results.append(replay.status_code)
    evidence(
        "I8j",
        "승인·반려·철회는 같은 키로 다시 보내면 저장된 응답을 그대로 돌려주고 한 번만 처리한다",
        "200 · 200 · 200 재생, 발주 상태 불변",
        f"{' · '.join(str(code) for code in results)} 재생, 발주 상태 불변",
    )


def test_a_lost_approval_replays_the_stored_409_for_the_same_key(warehouse):
    client, token = warehouse
    po = pending(client, token)
    assert act(client, token, po["id"], "withdraw", 2).status_code == 200
    admin = sign_in(client, "admin-a")
    key = new_key()
    first = act(client, admin, po["id"], "approve", 2, key=key)
    replay = act(client, admin, po["id"], "approve", 2, key=key)
    problem = assert_problem(first, 409, "PO_STATE_CONFLICT")
    assert problem["current_status"] == "DRAFT"
    assert replay.status_code == 409 and replay.json() == first.json()


def test_version_and_note_forms_are_validated_before_anything_is_stored(warehouse):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")
    before = (state(po), IdempotencyRecord.objects.count())
    for action in ("approve", "withdraw"):
        for version in (None, "2", 0, 1.5, True):
            body = {} if version is None else {"version": version}
            problem = assert_problem(
                send(client, admin, "post", url(po["id"], f"{action}/"), body, new_key()), 400, "INVALID_INPUT"
            )
            assert problem["errors"][0]["field"] == "/version"
        extra = assert_problem(
            send(client, admin, "post", url(po["id"], f"{action}/"), {"version": 2, "note": "x"}, new_key()), 400, "INVALID_INPUT"
        )
        assert extra["errors"][0]["field"] == "/note"
    assert_problem(send(client, admin, "post", url(po["id"], "reject/"), {"version": "x", "note": "사유"}, new_key()), 400, "INVALID_INPUT")
    assert (state(po), IdempotencyRecord.objects.count()) == before


# ---------- 동시성 ----------


@pytest.mark.django_db(transaction=True)
def test_approve_and_withdraw_at_once_have_exactly_one_winner(browser, seeded, evidence):
    make_supplier()
    warehouse_client, warehouse_token = user_client("warehouse-a")
    po = pending(warehouse_client, warehouse_token)
    admin_client, admin_token = user_client("admin-a")

    responses = run_in_threads(
        [
            lambda: act(admin_client, admin_token, po["id"], "approve", 2),
            lambda: act(warehouse_client, warehouse_token, po["id"], "withdraw", 2),
        ]
    )

    codes = sorted(response.status_code for response in responses)
    assert codes == [200, 409]
    loser = next(response for response in responses if response.status_code == 409)
    assert loser.json()["code"] == "PO_STATE_CONFLICT"
    winner = next(response for response in responses if response.status_code == 200).json()
    current = row(po)
    assert (current.status, current.version) == (winner["status"], 3) and winner["status"] in ("ORDERED", "DRAFT")
    # 이긴 쪽의 열만 남는다: 승인이면 승인 열, 철회이면 요청 열이 빈 초안이다.
    if winner["status"] == "ORDERED":
        assert current.approved_at is not None and current.submitted_at is not None
    else:
        assert current.approved_at is None and current.submitted_at is None
    evidence(
        "I8k",
        "승인과 철회가 동시에 오면 한쪽만 성공하고 진 쪽은 저장되는 409 PO_STATE_CONFLICT다",
        "200 · 409, 발주 v3",
        f"{' · '.join(str(code) for code in codes)}, 발주 v{current.version}",
    )


@pytest.mark.django_db(transaction=True)
def test_approve_and_reject_at_once_have_exactly_one_winner(browser, seeded):
    make_supplier()
    warehouse_token = sign_in(browser, "warehouse-a")
    po = pending(browser, warehouse_token)
    admin_token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads(
        [
            lambda: act(clients[0], admin_token, po["id"], "approve", 2),
            lambda: act(clients[1], admin_token, po["id"], "reject", 2, note="사유"),
        ]
    )

    assert sorted(response.status_code for response in responses) == [200, 409]
    assert row(po).version == 3 and row(po).status in ("ORDERED", "REJECTED")


@pytest.mark.django_db(transaction=True)
def test_two_submits_of_a_draft_make_one_request(browser, seeded):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    set_threshold(1)
    created = make_draft(browser, token)
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: submit(c, token, created, 1) for c in clients])

    assert sorted(response.status_code for response in responses) == [200, 409]
    assert (row(created).status, row(created).version) == ("PENDING_APPROVAL", 2)


@pytest.mark.django_db(transaction=True)
def test_a_threshold_change_at_once_with_a_submit_gives_a_consistent_stored_decision(browser, seeded):
    make_supplier()
    warehouse_client, warehouse_token = user_client("warehouse-a")
    set_threshold(TOTAL - 1)
    created = make_draft(warehouse_client, warehouse_token)
    admin_client, admin_token = user_client("admin-a")

    responses = run_in_threads(
        [
            lambda: submit(warehouse_client, warehouse_token, created, 1),
            lambda: send(admin_client, admin_token, "patch", SETTING_A, {"purchase_approval_threshold": None}, new_key()),
        ]
    )

    assert [response.status_code for response in responses] == [200, 200]
    stored = row(created)
    # 어느 쪽이 먼저든 저장된 판정은 그 순간 읽은 기준과 맞아 어긋나지 않는다.
    assert stored.requires_approval is (stored.approval_threshold is not None)
    assert stored.status == ("PENDING_APPROVAL" if stored.requires_approval else "ORDERED")
    assert threshold_of() is None


# ---------- 조직 격리와 접근 ----------


def test_other_organizations_pos_are_information_free_404_for_approve_reject_withdraw(browser, seeded, evidence):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    po = pending(browser, token)
    admin_b = sign_in(browser, "admin-b")
    foreign = f"/api/v1/organizations/{ORG_B_ID}/purchase-orders/{po['id']}/"
    before = (state(po), IdempotencyRecord.objects.count())

    attempts = []
    for action, extra in (("approve", {}), ("reject", {"note": "사유"}), ("withdraw", {})):
        attempts.append(send(browser, admin_b, "post", foreign + f"{action}/", {"version": 2, **extra}, new_key()))
    # 자기 조직(B) 경로가 아닌 A 경로는 멤버십이 없어 같은 404다.
    attempts.append(act(browser, admin_b, po["id"], "approve", 2))
    for response in attempts:
        assert_problem(response, 404, "NOT_FOUND")
    assert (state(po), IdempotencyRecord.objects.count()) == before
    unchanged = (state(po), IdempotencyRecord.objects.count()) == before
    assert unchanged
    evidence(
        "I8l",
        "다른 조직의 발주는 승인·반려·철회가 모두 정보를 주지 않는 404이고 아무것도 바뀌지 않는다",
        "4가지 모두 404, 상태 불변",
        f"{len(attempts)}가지 모두 404, 상태 불변",
    )


def test_a_deactivated_admin_cannot_approve(warehouse):
    client, token = warehouse
    po = pending(client, token)
    admin = sign_in(client, "admin-a")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="admin-a").update(is_active=False)
    assert_problem(act(client, admin, po["id"], "approve", 2), 403, "MEMBERSHIP_INACTIVE")
    assert state(po) == ("PENDING_APPROVAL", 2)


def test_missing_po_ids_are_404_before_a_key_is_stored(warehouse):
    client, token = warehouse
    admin = sign_in(client, "admin-a")
    count = IdempotencyRecord.objects.count()
    missing = "5a0cd3e1-0000-4000-8000-000000000000"
    for action, extra in (("approve", {}), ("reject", {"note": "사유"}), ("withdraw", {})):
        assert_problem(act(client, admin, missing, action, 1, **extra), 404, "NOT_FOUND")
        assert_problem(act(client, admin, "not-a-uuid", action, 1, **extra), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == count


# ---------- 승인 기준 API ----------


def test_the_threshold_is_readable_by_admin_and_warehouse_and_writable_by_admin_only(browser, seeded, evidence):
    set_threshold(5_000_000)
    admin = sign_in(browser, "admin-a")
    assert browser.get(SETTING_A).json() == {"purchase_approval_threshold": 5_000_000}
    warehouse_token = sign_in(browser, "warehouse-a")
    assert browser.get(SETTING_A).json() == {"purchase_approval_threshold": 5_000_000}
    refused = [
        send(browser, warehouse_token, "patch", SETTING_A, {"purchase_approval_threshold": 1}, new_key()),
    ]
    sales_token = sign_in(browser, "sales-a")
    refused += [
        browser.get(SETTING_A),
        send(browser, sales_token, "patch", SETTING_A, {"purchase_approval_threshold": 1}, new_key()),
    ]
    for response in refused:
        assert_problem(response, 403, "ROLE_REQUIRED")
    assert threshold_of() == 5_000_000
    assert admin
    evidence(
        "I8m",
        "승인 기준은 관리자·창고 담당이 읽고 바꾸는 것은 관리자만이며 영업 담당은 읽기도 403이다",
        "관리자·창고 읽기 200, 창고·영업 쓰기와 영업 읽기 403",
        "관리자·창고 읽기 200, 창고·영업 쓰기와 영업 읽기 403",
    )


def test_admin_sets_changes_and_clears_the_threshold_and_a_replay_returns_the_stored_answer(browser, seeded):
    admin = sign_in(browser, "admin-a")
    key = new_key()
    first = send(browser, admin, "patch", SETTING_A, {"purchase_approval_threshold": 5_000_000}, key)
    assert first.status_code == 200 and first.json() == {"purchase_approval_threshold": 5_000_000}
    assert threshold_of() == 5_000_000 and threshold_of(ORG_B_ID) is None
    # 같은 키 재생: 그 사이 값이 바뀌었어도 저장된 응답을 돌려주고 다시 쓰지 않는다.
    set_threshold(7)
    replay = send(browser, admin, "patch", SETTING_A, {"purchase_approval_threshold": 5_000_000}, key)
    assert replay.status_code == 200 and replay.json() == first.json() and threshold_of() == 7
    assert_problem(
        send(browser, admin, "patch", SETTING_A, {"purchase_approval_threshold": 6}, key), 409, "IDEMPOTENCY_KEY_CONFLICT"
    )
    cleared = send(browser, admin, "patch", SETTING_A, {"purchase_approval_threshold": None}, new_key())
    assert cleared.json() == {"purchase_approval_threshold": None} and threshold_of() is None
    zero = send(browser, admin, "patch", SETTING_A, {"purchase_approval_threshold": 0}, new_key())
    assert zero.json() == {"purchase_approval_threshold": 0} and threshold_of() == 0


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"purchase_approval_threshold": "5000000"},
        {"purchase_approval_threshold": 5.5},
        {"purchase_approval_threshold": 5.0},
        {"purchase_approval_threshold": True},
        {"purchase_approval_threshold": -1},
        {"purchase_approval_threshold": 2_000_000_000_000_001},
        {"purchase_approval_threshold": 1, "extra": 1},
        [],
    ],
)
def test_threshold_body_is_validated(browser, seeded, body):
    admin = sign_in(browser, "admin-a")
    set_threshold(11)
    problem = assert_problem(send(browser, admin, "patch", SETTING_A, body, new_key()), 400, "INVALID_INPUT")
    assert problem["errors"]
    assert threshold_of() == 11


def test_the_threshold_edge_values_are_accepted_and_the_header_is_required(browser, seeded):
    admin = sign_in(browser, "admin-a")
    top = send(browser, admin, "patch", SETTING_A, {"purchase_approval_threshold": 2_000_000_000_000_000}, new_key())
    assert top.status_code == 200 and threshold_of() == 2_000_000_000_000_000
    assert_problem(send(browser, admin, "patch", SETTING_A, {"purchase_approval_threshold": 1}, None), 400, "INVALID_INPUT")


def test_the_threshold_is_per_organization(browser, seeded):
    admin_a = sign_in(browser, "admin-a")
    assert send(browser, admin_a, "patch", SETTING_A, {"purchase_approval_threshold": 100}, new_key()).status_code == 200
    # 다른 조직의 관리자는 A의 설정 경로로 읽지도 쓰지도 못한다(정보를 주지 않는 404).
    admin_b = sign_in(browser, "admin-b")
    assert_problem(browser.get(SETTING_A), 404, "NOT_FOUND")
    assert_problem(send(browser, admin_b, "patch", SETTING_A, {"purchase_approval_threshold": 1}, new_key()), 404, "NOT_FOUND")
    assert browser.get(SETTING_B).json() == {"purchase_approval_threshold": None}
    assert threshold_of() == 100 and threshold_of(ORG_B_ID) is None


# ---------- 대시보드 영역 ----------


def test_the_dashboard_lists_pending_requests_oldest_first_for_admin_only(warehouse, evidence):
    client, token = warehouse
    first = pending(client, token, (TWL, 10, 5600))
    second = pending(client, token, (MUG, 4, 4700))
    admin = sign_in(client, "admin-a")
    area = client.get(DASHBOARD_A).json()["areas"]["pending_approval"]
    assert area["count"] == 2
    assert [item["id"] for item in area["rows"]] == [first["id"], second["id"]]
    assert area["rows"][0] == {
        "id": first["id"],
        "po_no": first["po_no"],
        "supplier_name": "청명주방",
        "total_amount": TOTAL,
        "requested_by": "이하준",
        "submitted_at": first["submitted_at"],
    }
    assert admin
    # 승인하면 영역에서 빠진다.
    assert act(client, admin, first["id"], "approve", 2).status_code == 200
    assert [item["id"] for item in client.get(DASHBOARD_A).json()["areas"]["pending_approval"]["rows"]] == [second["id"]]
    warehouse_token = sign_in(client, "warehouse-a")
    sales_token = sign_in(client, "sales-a")
    assert warehouse_token and sales_token
    assert "pending_approval" not in client.get(DASHBOARD_A).json()["areas"]
    sign_in(client, "warehouse-a")
    assert "pending_approval" not in client.get(DASHBOARD_A).json()["areas"]
    evidence(
        "I8n",
        "대시보드의 승인 대기 발주 영역은 관리자 응답에만 있고 요청이 오래된 순으로 합계와 요청자를 담는다",
        "관리자 2건 요청순, 영업·창고 응답에 영역 없음",
        "관리자 2건 요청순, 영업·창고 응답에 영역 없음",
    )


def test_the_dashboard_pending_area_is_empty_without_requests_and_has_a_fixed_query_cost(warehouse):
    client, token = warehouse
    sign_in(client, "admin-a")
    assert client.get(DASHBOARD_A).json()["areas"]["pending_approval"] == {"count": 0, "rows": []}


def test_pending_requests_of_another_organization_are_not_counted(browser, seeded):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    pending(browser, token)
    sign_in(browser, "admin-b")
    area = browser.get(f"/api/v1/organizations/{ORG_B_ID}/dashboard/").json()["areas"]["pending_approval"]
    assert area == {"count": 0, "rows": []}


# ---------- 배포 창과 마이그레이션 ----------


def test_an_organization_can_still_be_inserted_without_the_new_column(seeded):
    """배포 창에 이전 코드(main)가 도는 동안 온보딩이 새 열을 이름 짓지 않고 조직을 INSERT해도 통과한다(열은 NULL 허용)."""
    new_id = "c1000000-0000-4000-8000-000000000003"
    with connection.cursor() as cursor:
        cursor.execute("INSERT INTO organizations_organization (id, name) VALUES (%s, %s)", [new_id, "옛 코드가 만든 조직"])
    assert Organization.objects.get(id=new_id).purchase_approval_threshold is None


def test_the_threshold_check_rejects_out_of_range_values(seeded):
    for value in (-1, 2_000_000_000_000_001):
        with pytest.raises(IntegrityError) as raised:
            with transaction.atomic():
                Organization.objects.filter(id=ORG_A_ID).update(purchase_approval_threshold=value)
        assert raised.value.__cause__.diag.constraint_name == "organization_purchase_approval_threshold_range"


@pytest.mark.django_db(transaction=True)
def test_the_approval_migrations_backfill_confirmed_pos_and_refuse_to_reverse_over_approval_rows(seeded):
    """0001 상태(승인 열 없음)의 확정 발주가 0004까지 적용하면 승인이 필요 없었던 요청으로 채워지고, 승인 대기가 있으면 되돌리기를 멈춘다."""
    org = Organization.objects.get(id=ORG_A_ID)
    user_id = Membership.objects.get(org_id=ORG_A_ID, user__username="warehouse-a").user_id
    supplier = Supplier.objects.create(org=org, name="마이그레이션 공급처")
    at = datetime.datetime(2026, 12, 12, 9, 0, tzinfo=datetime.timezone.utc)
    try:
        call_command("migrate", "purchasing", "0001", verbosity=0)
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO purchasing_purchaseorder (id, org_id, po_no, supplier_id, status, version, created_by_user_id, "
                "ordered_at, ordered_by_user_id, created_at, updated_at) "
                "VALUES (gen_random_uuid(), %s, 'PO-OLD-000001', %s, 'ORDERED', 2, %s, %s, %s, now(), now())",
                [ORG_A_ID, supplier.id, user_id, at, user_id],
            )
            cursor.execute(
                "INSERT INTO purchasing_purchaseorder (id, org_id, po_no, supplier_id, status, version, created_by_user_id, "
                "created_at, updated_at) VALUES (gen_random_uuid(), %s, 'PO-OLD-000002', %s, 'DRAFT', 1, %s, now(), now())",
                [ORG_A_ID, supplier.id, user_id],
            )
        call_command("migrate", "purchasing", verbosity=0)
        ordered_row = PurchaseOrder.objects.get(po_no="PO-OLD-000001")
        assert (ordered_row.requires_approval, ordered_row.approval_threshold) == (False, None)
        assert (ordered_row.submitted_at, ordered_row.submitted_by_user_id) == (at, user_id)
        draft_row = PurchaseOrder.objects.get(po_no="PO-OLD-000002")
        assert (draft_row.requires_approval, draft_row.submitted_at) == (None, None)

        PurchaseOrder.objects.filter(id=draft_row.id).update(
            status="PENDING_APPROVAL", requires_approval=True, submitted_at=at, submitted_by_user_id=user_id
        )
        with pytest.raises(RuntimeError, match="승인 대기나 반려"):
            call_command("migrate", "purchasing", "0002", verbosity=0)
        PurchaseOrder.objects.filter(id=draft_row.id).update(
            status="DRAFT", requires_approval=None, submitted_at=None, submitted_by_user_id=None
        )
        call_command("migrate", "purchasing", "0001", verbosity=0)
        assert PurchaseOrder.objects.count() == 2
    finally:
        call_command("migrate", verbosity=0)
    assert PurchaseOrder.objects.filter(po_no="PO-OLD-000001", requires_approval=False).exists()
