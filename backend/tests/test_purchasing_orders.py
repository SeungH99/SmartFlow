"""2.0 I-6 발주 쓰기 API 검증: POST/GET purchase-orders/, GET/PATCH/DELETE purchase-orders/{id}/, POST submit/, cancel/, close/.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 쓰기는 ADMIN과 WAREHOUSE이고 읽기는 모든 역할이다(1-H).
승인(I-8)은 test_purchasing_approval.py가 다룬다: 이 파일의 조직은 승인 기준이 없어 submit이 바로 ORDERED다. PARTIALLY_RECEIVED는 이 파일에서 DB에 직접 만든다.
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import datetime
import re
import uuid

import pytest
from django.db import connection
from django.db.models import F
from django.test.utils import CaptureQueriesContext

from catalog.models import Product
from config.numbering import next_sequence_no
from idempotency.models import IdempotencyRecord
from inventory.models import StockBalance, StockMovement
from organizations.models import Membership
from purchasing import services
from purchasing.models import PurchaseOrder, PurchaseOrderLine, PurchaseOrderStatus, Supplier

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_write import CONFLICT_KEYS, PROBLEM_KEYS, Raw, send
from test_receipts import ISO_Z, new_key, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

BASE_A = f"/api/v1/organizations/{ORG_A_ID}/purchase-orders/"
BASE_B = f"/api/v1/organizations/{ORG_B_ID}/purchase-orders/"
TWL, MUG, PLW, BSK = "TWL-4080-GY", "MUG-350-CR", "PLW-5070-BG", "BSK-RTN-M"
PO_NO = re.compile(r"^PO-\d{4}-\d{6}$")
DETAIL_KEYS = {
    "id", "po_no", "status", "version", "supplier", "note", "lines", "total_amount", "created_at", "created_by", "updated_at",
    "ordered_at", "ordered_by", "cancelled_at", "cancelled_by", "cancel_note", "closed_at", "closed_by", "close_note", "history", "receipts",
    "requires_approval", "approval_threshold", "submitted_at", "submitted_by", "approved_at", "approved_by", "self_approved",
    "rejected_at", "rejected_by", "reject_note",
}  # fmt: skip
LIST_KEYS = {"id", "po_no", "status", "supplier", "total_amount", "line_count", "received_line_count", "updated_at"}


def pid(sku, org_id=ORG_A_ID):
    return str(Product.objects.get(org_id=org_id, sku=sku).id)


def make_supplier(name="청명주방", org_id=ORG_A_ID, **extra):
    return Supplier.objects.create(org_id=org_id, name=name, **extra)


def lines_of(*triples, org_id=ORG_A_ID):
    """(sku, 수량, 단가) 목록을 요청 품목 배열로 바꾼다. 순서가 표시 순서다."""
    return [{"product_id": pid(sku, org_id), "quantity": quantity, "unit_cost": cost} for sku, quantity, cost in triples]


def po_body(supplier, *triples, **extra):
    return {"supplier_id": str(supplier.id), "lines": lines_of(*triples), **extra}


def url(po_id, suffix="", org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/purchase-orders/{po_id}/{suffix}"


def create(client, token, body, key=None, org_id=ORG_A_ID):
    return send(client, token, "post", BASE_A if org_id == ORG_A_ID else BASE_B, body, key or new_key())


def patch(client, token, po_id, body, key=None, org_id=ORG_A_ID):
    return send(client, token, "patch", url(po_id, org_id=org_id), body, key or new_key())


def act(client, token, po_id, action, version, key=None, org_id=ORG_A_ID, **extra):
    return send(client, token, "post", url(po_id, f"{action}/", org_id), {"version": version, **extra}, key or new_key())


def delete(client, token, po_id, version, key=None, org_id=ORG_A_ID):
    return send(client, token, "delete", url(po_id, org_id=org_id), {"version": version}, key or new_key())


def counts():
    """(발주, 품목, 멱등 키) 행 수."""
    return PurchaseOrder.objects.count(), PurchaseOrderLine.objects.count(), IdempotencyRecord.objects.count()


def draft(client, token, supplier=None, *triples):
    supplier = supplier or Supplier.objects.filter(org_id=ORG_A_ID).first() or make_supplier()
    response = create(client, token, po_body(supplier, *(triples or ((TWL, 10, 5600), (MUG, 5, 4700)))))
    assert response.status_code == 201, response.content
    return response.json()


def ordered(client, token, supplier=None, *triples):
    created = draft(client, token, supplier, *triples)
    response = act(client, token, created["id"], "submit", created["version"])
    assert response.status_code == 200, response.content
    return response.json()


def make_partially_received(po_id, received=3):
    """I-7(연결 입고) 전이라 API로 도달하지 못하는 PARTIALLY_RECEIVED를 DB에 직접 만든다(첫 품목에 입고 누계만 올린다)."""
    po = PurchaseOrder.objects.get(id=po_id)
    line = po.lines.order_by("position").first()
    PurchaseOrderLine.objects.filter(id=line.id).update(received_quantity=received)
    PurchaseOrder.objects.filter(id=po_id).update(status="PARTIALLY_RECEIVED")
    return PurchaseOrder.objects.get(id=po_id)


@pytest.fixture
def warehouse(browser, seeded):
    make_supplier()
    return browser, sign_in(browser, "warehouse-a")


@pytest.fixture
def admin(browser, seeded):
    make_supplier()
    return browser, sign_in(browser, "admin-a")


# ---------- 작성 ----------


def test_create_makes_a_numbered_draft_with_lines_in_request_order_and_server_totals(warehouse, evidence):
    client, token = warehouse
    supplier = Supplier.objects.get()

    response = create(client, token, po_body(supplier, (MUG, 5, 4700), (TWL, 10, 5600), note="  월요일 입고  "))

    assert response.status_code == 201
    body = response.json()
    assert set(body) == DETAIL_KEYS
    assert PO_NO.match(body["po_no"]) and body["po_no"].endswith("000001")
    assert (body["status"], body["version"], body["note"]) == ("DRAFT", 1, "월요일 입고")
    assert body["supplier"] == {"id": str(supplier.id), "name": "청명주방", "is_active": True}
    assert [(line["product"]["sku"], line["quantity"], line["unit_cost"], line["line_amount"]) for line in body["lines"]] == [
        (MUG, 5, 4700, 23500),
        (TWL, 10, 5600, 56000),
    ]
    assert all(line["received_quantity"] == 0 and line["remaining_quantity"] == line["quantity"] for line in body["lines"])
    assert body["total_amount"] == 79500
    assert ISO_Z.match(body["created_at"]) and body["created_at"] == body["updated_at"]
    assert body["created_by"]["display_name"] == "이하준"
    assert body["ordered_at"] is None and body["cancelled_at"] is None and body["closed_at"] is None
    assert [event["kind"] for event in body["history"]] == ["CREATED"]
    assert client.get(url(body["id"])).json() == body
    evidence(
        "I6e",
        "창고 담당이 발주 초안을 쓰면 PO 번호와 서버 합계가 붙고 품목은 요청 순서대로 저장된다",
        "201 DRAFT v1 PO-연도-000001, 품목 2행, 합계 79,500원",
        f"{response.status_code} {body['status']} v{body['version']} PO-연도-{body['po_no'][-6:]}, 품목 {len(body['lines'])}행, 합계 {body['total_amount']:,}원",
    )


def test_po_numbers_count_up_per_organization_and_restart_each_utc_year(browser, seeded):
    make_supplier()
    make_supplier("B 공급처", org_id=ORG_B_ID)
    token_a = sign_in(browser, "admin-a")
    first = draft(browser, token_a)
    second = draft(browser, token_a)
    token_b = sign_in(browser, "admin-b")
    other_org = create(
        browser, token_b, {"supplier_id": str(Supplier.objects.get(org_id=ORG_B_ID).id), "lines": lines_of((TWL, 1, 100), org_id=ORG_B_ID)}, org_id=ORG_B_ID
    ).json()

    year = datetime.datetime.now(datetime.timezone.utc).year
    assert (first["po_no"], second["po_no"]) == (f"PO-{year}-000001", f"PO-{year}-000002")
    assert other_org["po_no"] == f"PO-{year}-000001"
    # 해가 바뀌면 1부터 다시 센다(번호 규칙은 config.numbering이 정한다).
    new_year = datetime.datetime(year + 1, 1, 1, 0, 30, tzinfo=datetime.timezone.utc)
    assert next_sequence_no(PurchaseOrder, "po_no", "PO", ORG_A_ID, new_year) == f"PO-{year + 1}-000001"


@pytest.mark.parametrize(
    "mutate, fields",
    [
        (lambda b: b.pop("supplier_id"), ["/supplier_id"]),
        (lambda b: b.update(supplier_id="not-a-uuid"), ["/supplier_id"]),
        (lambda b: b.update(supplier_id=5), ["/supplier_id"]),
        (lambda b: b.pop("lines"), ["/lines"]),
        (lambda b: b.update(lines=[]), ["/lines"]),
        (lambda b: b.update(lines="x"), ["/lines"]),
        (lambda b: b.update(lines=[b["lines"][0]] * 21), ["/lines"]),
        (lambda b: b.update(lines=[b["lines"][0], b["lines"][0]]), ["/lines/1/product_id"]),
        (lambda b: b["lines"][0].pop("quantity"), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=0), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=1000001), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=1.5), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].update(quantity=True), ["/lines/0/quantity"]),
        (lambda b: b["lines"][0].pop("unit_cost"), ["/lines/0/unit_cost"]),
        (lambda b: b["lines"][0].update(unit_cost=None), ["/lines/0/unit_cost"]),
        (lambda b: b["lines"][0].update(unit_cost=-1), ["/lines/0/unit_cost"]),
        (lambda b: b["lines"][0].update(unit_cost=100000001), ["/lines/0/unit_cost"]),
        (lambda b: b["lines"][0].update(unit_cost=5.0), ["/lines/0/unit_cost"]),
        (lambda b: b["lines"][0].update(unit_cost="100"), ["/lines/0/unit_cost"]),
        (lambda b: b["lines"][0].update(extra=1), ["/lines/0/extra"]),
        (lambda b: b.update(note=5), ["/note"]),
        (lambda b: b.update(note="가" * 201), ["/note"]),
        (lambda b: b.update(other=1), ["/other"]),
        (lambda b: b.update(version=1), ["/version"]),
    ],
)
def test_create_rejects_malformed_bodies_with_json_pointer_errors_and_stores_nothing(warehouse, mutate, fields):
    client, token = warehouse
    body = po_body(Supplier.objects.get(), (TWL, 10, 5600), (MUG, 5, 4700))
    mutate(body)

    problem = assert_problem(create(client, token, body), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == fields
    assert counts() == (0, 0, 0)


@pytest.mark.parametrize("body", [[], "text", 3, None])
def test_create_rejects_a_body_that_is_not_a_json_object(warehouse, body):
    client, token = warehouse
    problem = assert_problem(send(client, token, "post", BASE_A, body, new_key()), 400, "INVALID_INPUT")
    assert problem["errors"] == [{"field": "", "message": "JSON 객체를 입력하세요."}]


def test_a_supplier_of_another_organization_or_an_unknown_one_is_404_and_stores_nothing(warehouse, evidence):
    client, token = warehouse
    foreign = make_supplier("남의 공급처", org_id=ORG_B_ID)

    foreign_supplier = create(client, token, po_body(foreign, (TWL, 1, 100)))
    unknown_supplier = create(client, token, {"supplier_id": str(uuid.uuid4()), "lines": lines_of((TWL, 1, 100))})
    foreign_product = create(
        client, token, {"supplier_id": str(Supplier.objects.get(org_id=ORG_A_ID).id), "lines": lines_of(("CUP-200-WH", 1, 100), org_id=ORG_B_ID)}
    )

    assert_problem(foreign_supplier, 404, "NOT_FOUND")
    assert_problem(unknown_supplier, 404, "NOT_FOUND")
    assert_problem(foreign_product, 404, "NOT_FOUND")
    assert counts() == (0, 0, 0)
    evidence(
        "I6f",
        "다른 조직의 공급처나 상품으로 발주를 쓰면 정보를 주지 않는 404이고 아무것도 저장되지 않는다",
        "404 · 404 · 404, 발주 0행 키 0행",
        f"{foreign_supplier.status_code} · {unknown_supplier.status_code} · {foreign_product.status_code}, 발주 {PurchaseOrder.objects.count()}행 키 {IdempotencyRecord.objects.count()}행",
    )


def test_an_inactive_supplier_cannot_be_picked_for_a_new_draft(warehouse):
    client, token = warehouse
    supplier = Supplier.objects.get()
    Supplier.objects.filter(id=supplier.id).update(is_active=False)

    problem = assert_problem(create(client, token, po_body(supplier, (TWL, 1, 100))), 400, "INVALID_INPUT")

    assert problem["errors"] == [{"field": "/supplier_id", "message": "사용 안 함 공급처는 고를 수 없습니다."}]
    assert counts() == (0, 0, 0)


def test_the_supplier_of_a_draft_may_be_switched_off_later_and_the_draft_still_saves_and_submits(warehouse):
    client, token = warehouse
    created = draft(client, token)
    Supplier.objects.filter(id=created["supplier"]["id"]).update(is_active=False)

    saved = patch(client, token, created["id"], {**po_body(Supplier.objects.get(), (TWL, 12, 5600)), "version": 1})
    submitted = act(client, token, created["id"], "submit", 2)

    assert saved.status_code == 200 and saved.json()["supplier"]["is_active"] is False
    assert submitted.status_code == 200 and submitted.json()["status"] == "ORDERED"
    # 다른 공급처로 바꿀 때는 사용 중이어야 한다.
    other = make_supplier("꺼진 공급처", is_active=False)
    second = draft(client, token, make_supplier("세 번째"))
    problem = assert_problem(
        patch(client, token, second["id"], {**po_body(other, (TWL, 1, 100)), "version": 1}), 400, "INVALID_INPUT"
    )
    assert problem["errors"][0]["field"] == "/supplier_id"


def test_create_replays_the_stored_201_for_the_same_key_and_conflicts_on_a_different_body(warehouse, evidence):
    client, token = warehouse
    supplier = Supplier.objects.get()
    key = new_key()

    first = create(client, token, po_body(supplier, (TWL, 10, 5600)), key=key)
    replay = create(client, token, po_body(supplier, (TWL, 10, 5600)), key=key)
    changed = create(client, token, po_body(supplier, (TWL, 11, 5600)), key=key)
    note_added = create(client, token, po_body(supplier, (TWL, 10, 5600), note="메모"), key=key)

    assert first.status_code == replay.status_code == 201
    assert replay.json() == first.json()
    assert_problem(changed, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_problem(note_added, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert PurchaseOrder.objects.count() == 1
    evidence(
        "I6g",
        "같은 키와 같은 본문은 저장된 201을 재생하고 발주는 하나뿐이며, 다른 본문은 IDEMPOTENCY_KEY_CONFLICT다",
        "201 재생 같은 응답, 409 IDEMPOTENCY_KEY_CONFLICT 둘, 발주 1행",
        f"{first.status_code} 재생 {'같은' if replay.json() == first.json() else '다른'} 응답, 409 {changed.json()['code']} 둘, 발주 {PurchaseOrder.objects.count()}행",
    )


def test_create_requires_an_idempotency_key_and_a_header_error_wins_over_a_body_error(warehouse):
    client, token = warehouse
    supplier = Supplier.objects.get()
    problem = assert_problem(send(client, token, "post", BASE_A, po_body(supplier, (TWL, 1, 100))), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "Idempotency-Key"
    both = assert_problem(send(client, token, "post", BASE_A, {"lines": []}), 400, "INVALID_INPUT")
    assert [error["field"] for error in both["errors"]] == ["Idempotency-Key"]
    assert counts() == (0, 0, 0)


# ---------- 수정과 삭제(초안만) ----------


def test_update_replaces_supplier_and_lines_keeps_line_ids_and_bumps_the_version(warehouse):
    client, token = warehouse
    created = draft(client, token, None, (TWL, 10, 5600), (MUG, 5, 4700))
    other = make_supplier("다온패브릭")
    twl_line = next(line for line in created["lines"] if line["product"]["sku"] == TWL)

    response = patch(
        client, token, created["id"], {**po_body(other, (PLW, 2, 20500), (TWL, 12, 5700)), "version": 1, "note": "바뀜"}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["version"] == 2 and body["supplier"]["id"] == str(other.id) and body["note"] == "바뀜"
    assert [(line["product"]["sku"], line["quantity"], line["unit_cost"]) for line in body["lines"]] == [
        (PLW, 2, 20500),
        (TWL, 12, 5700),
    ]
    assert next(line["id"] for line in body["lines"] if line["product"]["sku"] == TWL) == twl_line["id"]
    assert PurchaseOrderLine.objects.filter(purchase_order_id=created["id"]).count() == 2
    assert body["updated_at"] >= created["updated_at"]


def test_update_with_a_stale_version_or_a_non_draft_is_a_stored_po_state_conflict(warehouse, evidence):
    client, token = warehouse
    created = draft(client, token)
    stale = patch(client, token, created["id"], {**po_body(Supplier.objects.get(), (TWL, 1, 100)), "version": 5})
    submitted = act(client, token, created["id"], "submit", 1).json()
    after_submit = patch(client, token, created["id"], {**po_body(Supplier.objects.get(), (TWL, 1, 100)), "version": 2})

    problem = assert_problem(stale, 409, "PO_STATE_CONFLICT")
    assert set(problem) == PROBLEM_KEYS | CONFLICT_KEYS
    assert (problem["expected_status"], problem["current_status"], problem["provided_version"], problem["current_version"]) == (
        "DRAFT", "DRAFT", 5, 1,
    )  # fmt: skip
    later = assert_problem(after_submit, 409, "PO_STATE_CONFLICT")
    assert (later["current_status"], later["current_version"]) == ("ORDERED", 2)
    assert PurchaseOrder.objects.get(id=created["id"]).version == submitted["version"] == 2
    evidence(
        "I6h",
        "낡은 version이나 초안이 아닌 발주의 수정은 저장되는 409 PO_STATE_CONFLICT이고 현재 상태와 버전을 알려 준다",
        "409 DRAFT v1 대 v5, 409 ORDERED v2, 발주 v2 유지",
        f"409 {problem['current_status']} v{problem['current_version']} 대 v{problem['provided_version']}, 409 {later['current_status']} v{later['current_version']}, 발주 v{PurchaseOrder.objects.get(id=created['id']).version} 유지",
    )


def test_update_missing_or_foreign_po_is_404_and_stores_no_key(warehouse):
    client, token = warehouse
    body = {**po_body(Supplier.objects.get(), (TWL, 1, 100)), "version": 1}
    assert_problem(patch(client, token, uuid.uuid4(), body), 404, "NOT_FOUND")
    assert_problem(patch(client, token, "not-a-uuid", body), 404, "NOT_FOUND")
    assert IdempotencyRecord.objects.count() == 0


def test_delete_removes_the_draft_and_its_lines_and_replays_for_the_same_key(warehouse):
    client, token = warehouse
    created = draft(client, token)
    key = new_key()

    first = delete(client, token, created["id"], 1, key=key)
    replay = delete(client, token, created["id"], 1, key=key)

    assert first.status_code == replay.status_code == 200
    assert first.json() == replay.json() == {"id": created["id"], "po_no": created["po_no"]}
    assert (PurchaseOrder.objects.count(), PurchaseOrderLine.objects.count()) == (0, 0)
    assert_problem(client.get(url(created["id"])), 404, "NOT_FOUND")


def test_delete_of_a_non_draft_or_stale_version_is_a_stored_409_and_a_missing_po_is_404(warehouse):
    client, token = warehouse
    created = ordered(client, token)

    problem = assert_problem(delete(client, token, created["id"], 2), 409, "PO_STATE_CONFLICT")
    assert problem["current_status"] == "ORDERED"
    assert_problem(delete(client, token, uuid.uuid4(), 1), 404, "NOT_FOUND")
    assert PurchaseOrder.objects.filter(id=created["id"]).exists()


# ---------- 전이 표 ----------


def test_submit_moves_a_draft_to_ordered_and_records_who_and_when(warehouse, evidence):
    client, token = warehouse
    created = draft(client, token)

    response = act(client, token, created["id"], "submit", 1)

    assert response.status_code == 200
    body = response.json()
    assert (body["status"], body["version"]) == ("ORDERED", 2)
    assert ISO_Z.match(body["ordered_at"]) and body["ordered_by"]["display_name"] == "이하준"
    assert body["total_amount"] == created["total_amount"]
    assert [(event["kind"], event["by"]["display_name"]) for event in body["history"]] == [
        ("CREATED", "이하준"),
        ("ORDERED", "이하준"),
    ]
    # 재고와 잔고, 원장은 건드리지 않는다.
    assert StockMovement.objects.count() == 0
    assert not StockBalance.objects.exclude(on_hand=0).exists()
    evidence(
        "I6i",
        "발주 확정(submit)은 승인 없이 바로 ORDERED가 되고 확정 시각과 사람을 남기며 재고는 건드리지 않는다",
        "200 ORDERED v2, 확정자 이하준, 원장 0행",
        f"200 {body['status']} v{body['version']}, 확정자 {body['ordered_by']['display_name']}, 원장 {StockMovement.objects.count()}행",
    )


def test_transition_table_every_forbidden_move_is_a_stored_409_and_changes_nothing(warehouse, evidence):
    client, token = warehouse
    summary = {}

    # 상태마다 하나씩 발주를 만든다: DRAFT, ORDERED, PARTIALLY_RECEIVED, RECEIVED, CLOSED, CANCELLED.
    po_draft = draft(client, token)
    po_ordered = ordered(client, token)
    po_partial = ordered(client, token)
    make_partially_received(po_partial["id"])
    po_received = ordered(client, token)
    PurchaseOrderLine.objects.filter(purchase_order_id=po_received["id"]).update(received_quantity=F("quantity"))
    PurchaseOrder.objects.filter(id=po_received["id"]).update(status="RECEIVED")
    po_closed = ordered(client, token)
    make_partially_received(po_closed["id"])
    assert act(client, token, po_closed["id"], "close", 2).status_code == 200
    po_cancelled = ordered(client, token)
    assert act(client, token, po_cancelled["id"], "cancel", 2).status_code == 200

    def current(po):
        row = PurchaseOrder.objects.get(id=po["id"])
        return row.status, row.version

    # (발주, 허용된 동작) 이외의 동작은 모두 409다.
    allowed = {
        "DRAFT": {"submit"},
        "ORDERED": {"cancel"},
        "PARTIALLY_RECEIVED": {"close"},
        "RECEIVED": set(),
        "CLOSED": set(),
        "CANCELLED": set(),
    }
    rows = {"DRAFT": po_draft, "ORDERED": po_ordered, "PARTIALLY_RECEIVED": po_partial, "RECEIVED": po_received, "CLOSED": po_closed, "CANCELLED": po_cancelled}
    for status, po in rows.items():
        state_before = current(po)
        assert state_before[0] == status
        for action in ("submit", "cancel", "close"):
            if action in allowed[status]:
                continue
            problem = assert_problem(act(client, token, po["id"], action, state_before[1]), 409, "PO_STATE_CONFLICT")
            assert problem["current_status"] == status
            summary[(status, action)] = problem["expected_status"]
        # 초안이 아니면 수정과 삭제도 막힌다.
        if status != "DRAFT":
            assert_problem(patch(client, token, po["id"], {**po_body(Supplier.objects.first(), (TWL, 1, 100)), "version": state_before[1]}), 409, "PO_STATE_CONFLICT")
            assert_problem(delete(client, token, po["id"], state_before[1]), 409, "PO_STATE_CONFLICT")
        assert current(po) == state_before

    assert len(summary) == 6 * 3 - sum(len(actions) for actions in allowed.values())
    # ORDERED에서 잔량 종료는 입고가 없으므로 취소만 된다.
    assert summary[("ORDERED", "close")] == "PARTIALLY_RECEIVED"
    evidence(
        "I6j",
        "전이 표 밖의 동작(상태 6가지 x 확정·취소·종료)은 모두 저장되는 409 PO_STATE_CONFLICT이고 발주는 바뀌지 않는다",
        "허용 3가지 외 15가지 모두 409, 상태와 버전 불변",
        f"허용 3가지 외 {len(summary)}가지 모두 409, 상태와 버전 불변",
    )


def test_cancel_works_only_while_ordered_and_records_the_note(warehouse):
    client, token = warehouse
    created = ordered(client, token)

    response = act(client, token, created["id"], "cancel", 2, note="  공급처 사정  ")

    assert response.status_code == 200
    body = response.json()
    assert (body["status"], body["version"], body["cancel_note"]) == ("CANCELLED", 3, "공급처 사정")
    assert ISO_Z.match(body["cancelled_at"]) and body["cancelled_by"]["display_name"] == "이하준"
    assert body["closed_at"] is None
    assert [event["kind"] for event in body["history"]] == ["CREATED", "ORDERED", "CANCELLED"]
    assert body["history"][-1]["note"] == "공급처 사정"
    # 취소는 입고가 하나라도 있으면 안 된다: 입고가 생긴 발주는 ORDERED가 아니므로 409다.
    partial = ordered(client, token)
    make_partially_received(partial["id"])
    assert_problem(act(client, token, partial["id"], "cancel", 2), 409, "PO_STATE_CONFLICT")


def test_close_ends_the_remainder_of_a_partially_received_po_and_keeps_received_quantities(warehouse, evidence):
    client, token = warehouse
    created = ordered(client, token)
    make_partially_received(created["id"], received=3)

    response = act(client, token, created["id"], "close", 2, note="나머지는 안 받기로 함")

    assert response.status_code == 200
    body = response.json()
    assert (body["status"], body["version"], body["close_note"]) == ("CLOSED", 3, "나머지는 안 받기로 함")
    assert ISO_Z.match(body["closed_at"]) and body["closed_by"]["display_name"] == "이하준"
    assert body["cancelled_at"] is None
    assert [line["received_quantity"] for line in body["lines"]] == [3, 0]
    assert [line["remaining_quantity"] for line in body["lines"]] == [7, 5]
    assert [event["kind"] for event in body["history"]] == ["CREATED", "ORDERED", "CLOSED"]
    evidence(
        "I6k",
        "잔량 종료는 일부 입고된 발주를 CLOSED로 끝내고 입고 누계를 그대로 남긴다",
        "200 CLOSED v3, 입고 누계 3·0, 잔량 7·5",
        f"200 {body['status']} v{body['version']}, 입고 누계 {'·'.join(str(line['received_quantity']) for line in body['lines'])}, 잔량 {'·'.join(str(line['remaining_quantity']) for line in body['lines'])}",
    )


@pytest.mark.parametrize("action", ["cancel", "close"])
def test_cancel_and_close_notes_are_validated(warehouse, action):
    client, token = warehouse
    created = ordered(client, token)
    if action == "close":
        make_partially_received(created["id"])
    for note, field in ((5, "/note"), ("가" * 201, "/note")):
        problem = assert_problem(act(client, token, created["id"], action, 2, note=note), 400, "INVALID_INPUT")
        assert problem["errors"][0]["field"] == field
    assert_problem(send(client, token, "post", url(created["id"], f"{action}/"), {"version": 2, "other": 1}, new_key()), 400, "INVALID_INPUT")
    assert PurchaseOrder.objects.get(id=created["id"]).version == 2


@pytest.mark.parametrize("action", ["submit", "cancel", "close"])
def test_actions_replay_for_the_same_key_and_missing_pos_are_404(warehouse, action):
    client, token = warehouse
    created = ordered(client, token) if action != "submit" else draft(client, token)
    if action == "close":
        make_partially_received(created["id"])
    version = created["version"]
    key = new_key()

    first = act(client, token, created["id"], action, version, key=key)
    replay = act(client, token, created["id"], action, version, key=key)

    assert first.status_code == replay.status_code == 200
    assert replay.json() == first.json()
    assert PurchaseOrder.objects.get(id=created["id"]).version == version + 1
    assert_problem(act(client, token, uuid.uuid4(), action, 1), 404, "NOT_FOUND")
    assert_problem(act(client, token, "not-a-uuid", action, 1), 404, "NOT_FOUND")


def test_a_lost_race_replays_the_stored_409_for_the_same_key(warehouse):
    client, token = warehouse
    created = draft(client, token)
    assert act(client, token, created["id"], "submit", 1).status_code == 200
    key = new_key()

    first = act(client, token, created["id"], "submit", 1, key=key)
    replay = act(client, token, created["id"], "submit", 1, key=key)

    assert_problem(first, 409, "PO_STATE_CONFLICT")
    assert replay.status_code == 409 and replay.json() == first.json()


def test_version_is_validated_before_anything_else(warehouse):
    client, token = warehouse
    created = draft(client, token)
    for version in (None, "1", 0, 1.5, True, 2147483648):
        body = {} if version is None else {"version": version}
        problem = assert_problem(send(client, token, "post", url(created["id"], "submit/"), body, new_key()), 400, "INVALID_INPUT")
        assert problem["errors"][0]["field"] == "/version"
    assert PurchaseOrder.objects.get(id=created["id"]).status == "DRAFT"


@pytest.mark.django_db(transaction=True)
def test_two_submits_at_once_have_exactly_one_winner(browser, seeded, evidence):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    created = draft(browser, token)
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: act(c, token, created["id"], "submit", 1) for c in clients])

    assert sorted(response.status_code for response in responses) == [200, 409]
    assert next(response for response in responses if response.status_code == 409).json()["code"] == "PO_STATE_CONFLICT"
    row = PurchaseOrder.objects.get(id=created["id"])
    assert (row.status, row.version) == ("ORDERED", 2)
    evidence(
        "I6l",
        "같은 발주를 동시에 두 번 확정하면 하나만 200이고 다른 하나는 409 PO_STATE_CONFLICT다",
        "200 · 409, ORDERED v2",
        f"{' · '.join(str(code) for code in sorted(r.status_code for r in responses))}, {row.status} v{row.version}",
    )


@pytest.mark.django_db(transaction=True)
def test_submit_and_delete_at_once_have_exactly_one_winner(browser, seeded):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    created = draft(browser, token)
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads(
        [
            lambda: act(clients[0], token, created["id"], "submit", 1),
            lambda: delete(clients[1], token, created["id"], 1),
        ]
    )

    codes = sorted(response.status_code for response in responses)
    # 삭제가 먼저면 확정은 404, 확정이 먼저면 삭제는 409다. 어느 쪽이든 하나만 성공한다.
    assert codes in ([200, 404], [200, 409])
    assert PurchaseOrder.objects.filter(id=created["id"]).exists() == (
        next(r for r in responses if r.status_code == 200).json().get("status") == "ORDERED"
    )


@pytest.mark.django_db(transaction=True)
def test_concurrent_creates_get_different_numbers(browser, seeded):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    supplier = Supplier.objects.get()
    clients = [thread_client(browser) for _ in range(3)]

    responses = run_in_threads([lambda c=c: create(c, token, po_body(supplier, (TWL, 1, 100))) for c in clients])

    assert [response.status_code for response in responses] == [201, 201, 201]
    numbers = sorted(response.json()["po_no"][-6:] for response in responses)
    assert numbers == ["000001", "000002", "000003"]


# ---------- 읽기 ----------


def test_list_is_latest_change_first_with_status_and_search_filters_and_server_summaries(warehouse):
    client, token = warehouse
    base = Supplier.objects.get(name="청명주방")
    other = make_supplier("다온패브릭")
    first = draft(client, token, base)
    second = ordered(client, token, other, (PLW, 4, 20500))
    third = ordered(client, token, base)
    act(client, token, third["id"], "cancel", 2)

    rows = client.get(BASE_A).json()["results"]

    assert [row["id"] for row in rows] == [third["id"], second["id"], first["id"]]
    assert set(rows[0]) == LIST_KEYS
    by_id = {row["id"]: row for row in rows}
    assert by_id[second["id"]]["total_amount"] == 82000
    assert (by_id[second["id"]]["line_count"], by_id[second["id"]]["received_line_count"]) == (1, 0)
    assert by_id[first["id"]]["supplier"]["name"] == "청명주방"
    assert [row["id"] for row in client.get(BASE_A, {"status": "ORDERED,PARTIALLY_RECEIVED"}).json()["results"]] == [second["id"]]
    assert [row["id"] for row in client.get(BASE_A, {"status": "DRAFT"}).json()["results"]] == [first["id"]]
    assert [row["id"] for row in client.get(BASE_A, {"q": "다온"}).json()["results"]] == [second["id"]]
    assert [row["id"] for row in client.get(BASE_A, {"q": second["po_no"][-6:]}).json()["results"]] == [second["id"]]
    assert client.get(BASE_A, {"q": "없는 공급처"}).json()["results"] == []


def test_list_counts_received_lines_and_paginates_with_a_keyset(warehouse):
    client, token = warehouse
    created = ordered(client, token)
    line = PurchaseOrderLine.objects.filter(purchase_order_id=created["id"]).order_by("position").first()
    PurchaseOrderLine.objects.filter(id=line.id).update(received_quantity=line.quantity)
    PurchaseOrder.objects.filter(id=created["id"]).update(status="PARTIALLY_RECEIVED")
    for _ in range(2):
        draft(client, token)

    page = client.get(BASE_A, {"page_size": 2}).json()
    assert len(page["results"]) == 2 and page["next_cursor"]
    rest = client.get(BASE_A, {"page_size": 2, "cursor": page["next_cursor"]}).json()["results"]
    assert [row["id"] for row in rest] == [created["id"]]
    assert (rest[0]["line_count"], rest[0]["received_line_count"]) == (2, 1)


@pytest.mark.parametrize(
    "params, field",
    [({"status": "ALL"}, "/status"), ({"status": "DRAFT,"}, "/status"), ({"status": "pending_approval"}, "/status"), ({"q": "a" * 201}, "/q")],
)
def test_list_rejects_bad_query_params(warehouse, params, field):
    client, _ = warehouse
    problem = assert_problem(client.get(BASE_A, params), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == field


def test_detail_is_a_fixed_number_of_queries_regardless_of_the_number_of_lines(warehouse):
    client, token = warehouse
    few = draft(client, token, None, (TWL, 1, 100))
    many = draft(client, token, None, (TWL, 1, 100), (MUG, 1, 100), (PLW, 1, 100), (BSK, 1, 100))
    with CaptureQueriesContext(connection) as small:
        client.get(url(few["id"]))
    with CaptureQueriesContext(connection) as large:
        client.get(url(many["id"]))
    assert len(small) == len(large)


# ---------- 권한과 조직 격리 ----------


def test_admin_may_write_and_sales_may_read_but_not_write(browser, seeded, evidence):
    make_supplier()
    admin_token = sign_in(browser, "admin-a")
    created = draft(browser, admin_token)
    assert act(browser, admin_token, created["id"], "submit", 1).status_code == 200

    sales_token = sign_in(browser, "sales-a")
    target = PurchaseOrder.objects.get(id=created["id"])
    before = counts(), list(PurchaseOrder.objects.order_by("id").values("status", "version"))

    assert browser.get(BASE_A).status_code == 200
    assert browser.get(url(target.id)).status_code == 200
    attempts = [
        create(browser, sales_token, po_body(Supplier.objects.get(), (TWL, 1, 100))),
        patch(browser, sales_token, target.id, {**po_body(Supplier.objects.get(), (TWL, 1, 100)), "version": 1}),
        delete(browser, sales_token, target.id, 1),
        act(browser, sales_token, target.id, "submit", 1),
        act(browser, sales_token, target.id, "cancel", 2),
        act(browser, sales_token, target.id, "close", 2),
    ]
    for response in attempts:
        assert_problem(response, 403, "ROLE_REQUIRED")
    assert (counts(), list(PurchaseOrder.objects.order_by("id").values("status", "version"))) == before
    evidence(
        "I6m",
        "영업 담당(SALES)은 발주를 읽을 수만 있고 작성·수정·삭제·확정·취소·종료는 모두 403 ROLE_REQUIRED이며 아무것도 바뀌지 않는다",
        "읽기 200 · 200, 쓰기 6가지 모두 403",
        f"읽기 200 · 200, 쓰기 {len(attempts)}가지 모두 {'403' if all(r.status_code == 403 for r in attempts) else '다름'}",
    )


def test_signed_out_requests_get_403_auth_required(browser, seeded):
    assert_problem(browser.get(BASE_A), 403, "AUTH_REQUIRED")
    assert_problem(browser.post(BASE_A, {}, content_type="application/json"), 403, "AUTH_REQUIRED")


def test_other_organizations_members_get_information_free_404_and_see_only_their_own_pos(browser, seeded, evidence):
    make_supplier()
    make_supplier("B 공급처", org_id=ORG_B_ID)
    admin_token = sign_in(browser, "admin-a")
    mine = draft(browser, admin_token)
    token_b = sign_in(browser, "admin-b")
    theirs = create(
        browser, token_b, {"supplier_id": str(Supplier.objects.get(org_id=ORG_B_ID).id), "lines": lines_of((TWL, 1, 100), org_id=ORG_B_ID)}, org_id=ORG_B_ID
    ).json()

    own_list = browser.get(BASE_B).json()["results"]
    attempts = [
        browser.get(BASE_A),
        browser.get(url(mine["id"])),
        browser.get(url(mine["id"], org_id=ORG_B_ID)),
        create(browser, token_b, po_body(Supplier.objects.get(org_id=ORG_A_ID), (TWL, 1, 100)), org_id=ORG_A_ID),
        act(browser, token_b, mine["id"], "submit", 1),
        act(browser, token_b, mine["id"], "submit", 1, org_id=ORG_B_ID),
        patch(browser, token_b, mine["id"], {**po_body(Supplier.objects.get(org_id=ORG_A_ID), (TWL, 1, 100)), "version": 1}, org_id=ORG_B_ID),
        delete(browser, token_b, mine["id"], 1, org_id=ORG_B_ID),
    ]

    assert [row["id"] for row in own_list] == [theirs["id"]]
    for response in attempts:
        assert_problem(response, 404, "NOT_FOUND")
    row = PurchaseOrder.objects.get(id=mine["id"])
    assert (row.status, row.version) == ("DRAFT", 1)
    evidence(
        "I6n",
        "다른 조직의 발주는 목록, 상세, 모든 쓰기에서 정보를 주지 않는 404이고 자기 조직 경로로도 남의 발주를 바꿀 수 없다",
        "목록 자기 것만, 시도 8가지 모두 404, 발주 불변",
        f"목록 자기 것만, 시도 {len(attempts)}가지 모두 {'404' if all(r.status_code == 404 for r in attempts) else '다름'}, 발주 {'불변' if (row.status, row.version) == ('DRAFT', 1) else '바뀜'}",
    )


def test_services_never_touch_stock_and_only_the_service_layer_changes_state(seeded):
    """서비스 함수를 직접 불러도 재고 테이블은 건드리지 않는다(발주는 재고를 예약하지 않는다)."""
    make_supplier()
    membership = Membership.objects.get(org_id=ORG_A_ID, user__username="warehouse-a")
    po = services.create_purchase_order(
        ORG_A_ID, membership, Supplier.objects.get().id, [(Product.objects.get(org_id=ORG_A_ID, sku=TWL).id, 3, 100)]
    )
    services.submit_purchase_order(ORG_A_ID, membership, po.id, 1)
    assert StockMovement.objects.count() == 0
    assert po.po_no.startswith("PO-")
    assert PurchaseOrderStatus(PurchaseOrder.objects.get(id=po.id).status) == PurchaseOrderStatus.ORDERED


def test_malformed_json_is_400(warehouse):
    client, token = warehouse
    assert_problem(send(client, token, "post", BASE_A, Raw("{"), new_key()), 400, "INVALID_INPUT")
