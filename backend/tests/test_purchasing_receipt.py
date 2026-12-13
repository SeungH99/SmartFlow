"""2.0 I-7 발주 연결 입고와 매입 대사 검증: POST receipts/의 선택 purchase_order_line_id, 발주 상태 전이, 대사(입고 누계, 잔량, 연결된 입고, 이력).

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 연결하지 않은 입고(1.0)의 회귀는 기존 test_receipts.py가 변경 없이 맡는다.
동시성 테스트는 transaction=True와 별도 DB 연결(스레드)을 쓴다.
"""

import pytest
from django.db import IntegrityError, connection, transaction
from django.db.models import ProtectedError, Sum

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from idempotency.service import canonical_request_hash
from inventory.models import MovementType, Receipt, StockBalance, StockMovement
from order_helpers import assert_books_balance
from purchasing.models import PurchaseOrder, PurchaseOrderLine

from test_auth import ORG_A_ID, ORG_B_ID, assert_problem, browser, csrf, fast_password_hashing, seeded  # noqa: F401
from test_purchasing_orders import MUG, TWL, act, create, make_supplier, ordered, pid, po_body, url
from test_receipts import URL_A, URL_B, new_key, post_raw, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

PO_COST = {TWL: 5600, MUG: 4700}


@pytest.fixture
def warehouse(browser, seeded):
    make_supplier()
    return browser, sign_in(browser, "warehouse-a")


def line_of(po, sku):
    return PurchaseOrderLine.objects.get(purchase_order_id=po["id"], product__sku=sku)


def body_for(po, sku, quantity, **extra):
    return {"product_id": pid(sku), "quantity": quantity, "purchase_order_line_id": str(line_of(po, sku).id), **extra}


def receive_for(client, token, po, sku, quantity, key=None, **extra):
    return post_raw(client, token, URL_A, body_for(po, sku, quantity, **extra), key or new_key())


def state(po):
    row = PurchaseOrder.objects.get(id=po["id"])
    return row.status, row.version


def received(po, sku):
    return line_of(po, sku).received_quantity


def stock_of(sku):
    balance = StockBalance.objects.get(org_id=ORG_A_ID, product__sku=sku)
    return balance.on_hand, balance.reserved


def detail(client, po):
    response = client.get(url(po["id"]))
    assert response.status_code == 200
    return response.json()


# ---------- 성공 ----------


def test_a_linked_receipt_within_the_remainder_makes_the_po_partially_received_and_defaults_the_cost_to_the_po_line(warehouse, evidence):
    client, token = warehouse
    po = ordered(client, token)
    before = stock_of(TWL)

    response = receive_for(client, token, po, TWL, 4)

    assert response.status_code == 201, response.content
    body = response.json()
    assert body["unit_cost"] == PO_COST[TWL] and body["amount"] == 4 * PO_COST[TWL]
    assert body["purchase_order"] == {
        "id": po["id"],
        "po_no": po["po_no"],
        "status": "PARTIALLY_RECEIVED",
        "version": 3,
        "line": {"id": str(line_of(po, TWL).id), "quantity": 10, "received_quantity": 4, "remaining_quantity": 6},
    }
    receipt = Receipt.objects.get()
    assert str(receipt.purchase_order_line_id) == body["purchase_order"]["line"]["id"]
    assert stock_of(TWL) == (before[0] + 4, before[1])
    assert received(po, TWL) == 4 and received(po, MUG) == 0
    assert state(po) == ("PARTIALLY_RECEIVED", 3)

    shown = detail(client, po)
    assert shown["status"] == "PARTIALLY_RECEIVED"
    assert [(line["product"]["sku"], line["received_quantity"], line["remaining_quantity"]) for line in shown["lines"]] == [
        (TWL, 4, 6),
        (MUG, 0, 5),
    ]
    (linked,) = shown["receipts"]
    assert linked["receipt_no"] == receipt.receipt_no and linked["quantity"] == 4
    assert (linked["unit_cost"], linked["unit_cost_difference"]) == (PO_COST[TWL], 0)
    assert linked["product"]["sku"] == TWL and linked["received_by"]["display_name"]
    assert [event["kind"] for event in shown["history"]] == ["CREATED", "ORDERED", "RECEIVED"]
    assert shown["history"][-1]["receipt"] == {"id": linked["id"], "receipt_no": receipt.receipt_no, "sku": TWL, "quantity": 4}
    assert_books_balance()
    evidence(
        "I7",
        "발주 품목에 연결해 잔량 이하로 입고하면 201이고 발주는 일부 입고가 되며 입고 누계와 잔량, 재고, 원장이 같이 바뀐다",
        "201 PARTIALLY_RECEIVED v3, 입고 누계 4 잔량 6, 재고 +4, 원장 1행",
        f"{response.status_code} {shown['status']} v{shown['version']}, 입고 누계 {shown['lines'][0]['received_quantity']} 잔량 {shown['lines'][0]['remaining_quantity']}, "
        f"재고 +{stock_of(TWL)[0] - before[0]}, 원장 {StockMovement.objects.filter(type=MovementType.RECEIPT).count()}행",
    )


def test_a_cost_given_in_the_body_wins_and_the_difference_to_the_po_cost_is_reported(warehouse):
    client, token = warehouse
    po = ordered(client, token)
    response = receive_for(client, token, po, TWL, 2, unit_cost=5700)
    assert response.status_code == 201 and response.json()["unit_cost"] == 5700
    assert detail(client, po)["receipts"][0]["unit_cost_difference"] == 100


def test_receiving_every_remainder_makes_the_po_received_and_it_takes_no_more(warehouse, evidence):
    client, token = warehouse
    po = ordered(client, token)
    assert receive_for(client, token, po, TWL, 10).status_code == 201
    assert state(po) == ("PARTIALLY_RECEIVED", 3)
    last = receive_for(client, token, po, MUG, 5)
    assert last.status_code == 201
    assert last.json()["purchase_order"]["status"] == "RECEIVED"
    assert state(po) == ("RECEIVED", 4)

    shown = detail(client, po)
    assert [line["remaining_quantity"] for line in shown["lines"]] == [0, 0]
    assert [receipt["product"]["sku"] for receipt in shown["receipts"]] == [MUG, TWL]  # 최근 순
    assert [event["kind"] for event in shown["history"]] == ["CREATED", "ORDERED", "RECEIVED", "RECEIVED"]

    after = receive_for(client, token, po, MUG, 1)
    assert_problem(after, 409, "PO_STATE_CONFLICT")
    assert after.json()["current_status"] == "RECEIVED"
    assert state(po) == ("RECEIVED", 4) and Receipt.objects.count() == 2
    assert_books_balance()
    evidence(
        "I7b",
        "모든 품목을 다 입고하면 발주는 입고 완료가 되고 그 뒤 입고는 저장되는 409 PO_STATE_CONFLICT다",
        "201 · 201 RECEIVED v4, 이어서 409 PO_STATE_CONFLICT, 입고 2건",
        f"{201} · {last.status_code} {state(po)[0]} v{state(po)[1]}, 이어서 {after.status_code} {after.json()['code']}, 입고 {Receipt.objects.count()}건",
    )


def test_a_close_after_a_partial_receipt_keeps_the_receipts_and_then_no_more_can_be_received(warehouse):
    client, token = warehouse
    po = ordered(client, token)
    assert receive_for(client, token, po, TWL, 3).status_code == 201
    closed = act(client, token, po["id"], "close", 3)
    assert closed.status_code == 200 and closed.json()["status"] == "CLOSED"
    assert len(closed.json()["receipts"]) == 1
    assert_problem(receive_for(client, token, po, TWL, 1), 409, "PO_STATE_CONFLICT")
    assert received(po, TWL) == 3
    assert_books_balance()


# ---------- 거절 ----------


def test_more_than_the_remainder_is_a_stored_409_with_the_remaining_quantity_and_changes_nothing(warehouse, evidence):
    client, token = warehouse
    po = ordered(client, token)
    assert receive_for(client, token, po, TWL, 4).status_code == 201
    stock = stock_of(TWL)
    receipts, records = Receipt.objects.count(), IdempotencyRecord.objects.count()

    key = new_key()
    over = receive_for(client, token, po, TWL, 7, key=key)
    assert_problem(over, 409, "PO_RECEIPT_EXCEEDS_REMAINING")
    assert over.json()["remaining"] == 6
    assert (Receipt.objects.count(), StockMovement.objects.filter(type=MovementType.RECEIPT).count()) == (receipts, receipts)
    assert stock_of(TWL) == stock and state(po) == ("PARTIALLY_RECEIVED", 3) and received(po, TWL) == 4
    assert IdempotencyRecord.objects.count() == records + 1

    replay = receive_for(client, token, po, TWL, 7, key=key)
    assert (replay.status_code, replay.json()) == (409, over.json())
    evidence(
        "I7c",
        "발주 잔량보다 많이 입고하면 저장되는 409 PO_RECEIPT_EXCEEDS_REMAINING이고 잔량을 알려 주며 재고와 발주는 바뀌지 않는다",
        "409 remaining 6, 같은 키 재생 같은 응답, 입고 1건, 재고 불변, 발주 입고 누계 4",
        f"{over.status_code} remaining {over.json()['remaining']}, 같은 키 재생 {'같은 응답' if replay.json() == over.json() else '다름'}, "
        f"입고 {Receipt.objects.count()}건, 재고 {'불변' if stock_of(TWL) == stock else '바뀜'}, 발주 입고 누계 {received(po, TWL)}",
    )
    # 정확히 잔량만큼은 받는다(경계).
    assert receive_for(client, token, po, TWL, 6).status_code == 201
    assert received(po, TWL) == 10
    assert_books_balance()


@pytest.mark.parametrize("status", ["DRAFT", "CANCELLED"])
def test_a_po_that_cannot_receive_is_a_stored_po_state_conflict(warehouse, status):
    client, token = warehouse
    if status == "DRAFT":
        created = create(client, token, po_body(make_supplier("다른 공급처"), (TWL, 10, 5600)))
        assert created.status_code == 201
        po = created.json()
    else:
        po = ordered(client, token)
        assert act(client, token, po["id"], "cancel", 2).status_code == 200
    response = receive_for(client, token, po, TWL, 1)
    assert_problem(response, 409, "PO_STATE_CONFLICT")
    body = response.json()
    assert body["current_status"] == status and body["expected_statuses"] == ["ORDERED", "PARTIALLY_RECEIVED"]
    assert Receipt.objects.count() == 0 and received(po, TWL) == 0


def test_unknown_foreign_or_mismatched_po_lines_never_store_anything(browser, seeded, evidence):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    po = ordered(browser, token)
    records = IdempotencyRecord.objects.count()

    unknown = post_raw(browser, token, URL_A, {**body_for(po, TWL, 1), "purchase_order_line_id": new_key()}, new_key())
    mismatched = post_raw(browser, token, URL_A, {**body_for(po, TWL, 1), "product_id": pid(MUG)}, new_key())
    malformed = post_raw(browser, token, URL_A, {**body_for(po, TWL, 1), "purchase_order_line_id": "x"}, new_key())
    not_text = post_raw(browser, token, URL_A, {**body_for(po, TWL, 1), "purchase_order_line_id": 5}, new_key())

    other = sign_in(browser, "admin-b")
    foreign = post_raw(browser, other, URL_B, {"product_id": pid(TWL, ORG_B_ID), "quantity": 1, "purchase_order_line_id": str(line_of(po, TWL).id)}, new_key())

    assert_problem(unknown, 404, "NOT_FOUND")
    assert_problem(mismatched, 400, "INVALID_INPUT")
    assert mismatched.json()["errors"][0]["field"] == "/product_id"
    assert_problem(malformed, 400, "INVALID_INPUT")
    assert malformed.json()["errors"][0]["field"] == "/purchase_order_line_id"
    assert_problem(not_text, 400, "INVALID_INPUT")
    assert_problem(foreign, 404, "NOT_FOUND")
    assert Receipt.objects.count() == 0 and IdempotencyRecord.objects.count() == records
    assert state(po) == ("ORDERED", 2)
    evidence(
        "I7d",
        "없는 발주 품목, 다른 조직의 발주 품목, 다른 상품의 품목, 형식이 틀린 ID는 저장 없이 404 또는 400이다",
        "404 · 404 · 400 · 400 · 400, 입고 0건 키 불변, 발주 ORDERED v2",
        f"{unknown.status_code} · {foreign.status_code} · {mismatched.status_code} · {malformed.status_code} · {not_text.status_code}, "
        f"입고 {Receipt.objects.count()}건 키 {'불변' if IdempotencyRecord.objects.count() == records else '바뀜'}, 발주 {state(po)[0]} v{state(po)[1]}",
    )


def test_the_database_itself_refuses_a_receipt_linked_to_a_line_of_another_product_or_organization(warehouse):
    client, token = warehouse
    po = ordered(client, token)
    twl_line = line_of(po, TWL)
    membership_user = Receipt._meta.get_field("received_by_user").related_model.objects.get(username="warehouse-a")

    def link(org_id, sku, line_id):
        with transaction.atomic():
            Receipt.objects.create(
                org_id=org_id,
                receipt_no=f"RC-X-{sku}-{org_id}"[:32],
                product=Product.objects.get(org_id=org_id, sku=sku),
                quantity=1,
                unit_cost=1,
                received_by_user=membership_user,
                purchase_order_line_id=line_id,
            )

    with pytest.raises(IntegrityError):
        link(ORG_A_ID, MUG, twl_line.id)  # 다른 상품
    with pytest.raises(IntegrityError):
        link(ORG_B_ID, TWL, twl_line.id)  # 다른 조직
    assert Receipt.objects.count() == 0
    link(ORG_A_ID, TWL, twl_line.id)  # 같은 조직, 같은 상품은 통과
    assert Receipt.objects.count() == 1


# ---------- 멱등 ----------


def test_the_same_key_replays_the_stored_201_and_receives_once(warehouse, evidence):
    client, token = warehouse
    po = ordered(client, token)
    key = new_key()
    first = receive_for(client, token, po, TWL, 4, key=key)
    again = receive_for(client, token, po, TWL, 4, key=key)
    assert first.status_code == again.status_code == 201
    assert again.json() == first.json()
    assert Receipt.objects.count() == 1 and received(po, TWL) == 4 and state(po) == ("PARTIALLY_RECEIVED", 3)
    # 같은 키에 다른 발주 품목을 보내면 키 충돌이다.
    other_line = receive_for(client, token, po, MUG, 4, key=key)
    assert_problem(other_line, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert_books_balance()
    evidence(
        "I7e",
        "같은 키로 연결 입고를 다시 보내면 저장된 201을 재생하고 한 번만 입고되며, 다른 발주 품목이면 IDEMPOTENCY_KEY_CONFLICT다",
        "201 재생 같은 응답, 입고 1건 누계 4, 409 IDEMPOTENCY_KEY_CONFLICT",
        f"{again.status_code} 재생 {'같은 응답' if again.json() == first.json() else '다름'}, 입고 {Receipt.objects.count()}건 누계 {received(po, TWL)}, "
        f"{other_line.status_code} {other_line.json()['code']}",
    )


def test_a_key_stored_before_po_links_existed_still_replays_and_a_linked_body_under_it_conflicts(warehouse, evidence):
    client, token = warehouse
    po = ordered(client, token)
    key = new_key()
    old_body = {"product_id": pid(TWL), "quantity": 2, "unit_cost": 1500}
    first = post_raw(client, token, URL_A, old_body, key)
    assert first.status_code == 201
    # 2.0 전에 저장된 기록과 같은 해시다: 발주 품목 칸이 없으면 정규 본문에 들어가지 않는다.
    stored = IdempotencyRecord.objects.get(key=key)
    legacy_hash = canonical_request_hash(
        "POST", "receipts.create", "collection", {"product_id": pid(TWL), "quantity": 2, "unit_cost": 1500}
    )
    assert stored.request_hash == legacy_hash
    assert "purchase_order" not in first.json()

    replay = post_raw(client, token, URL_A, old_body, key)
    assert (replay.status_code, replay.json()) == (201, first.json())
    linked = post_raw(client, token, URL_A, {**old_body, "purchase_order_line_id": str(line_of(po, TWL).id)}, key)
    assert_problem(linked, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert Receipt.objects.count() == 1 and received(po, TWL) == 0
    evidence(
        "I7f",
        "발주 연결 전에 저장된 키의 본문(발주 품목 칸 없음)은 같은 해시로 계속 재생되고, 같은 키에 연결 본문을 보내면 키 충돌이다",
        "해시 같음, 201 재생 같은 응답, 연결 본문은 409 IDEMPOTENCY_KEY_CONFLICT",
        f"해시 {'같음' if stored.request_hash == legacy_hash else '다름'}, {replay.status_code} 재생 {'같은 응답' if replay.json() == first.json() else '다름'}, "
        f"연결 본문은 {linked.status_code} {linked.json()['code']}",
    )


# ---------- 동시성 ----------


@pytest.mark.django_db(transaction=True)
def test_two_receipts_at_once_that_do_not_both_fit_have_exactly_one_winner(browser, seeded, evidence):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    po = ordered(browser, token)
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads([lambda c=c: receive_for(c, token, po, TWL, 6) for c in clients])

    assert sorted(response.status_code for response in responses) == [201, 409]
    loser = next(response for response in responses if response.status_code == 409)
    assert loser.json()["code"] == "PO_RECEIPT_EXCEEDS_REMAINING" and loser.json()["remaining"] == 4
    assert received(po, TWL) == 6 and Receipt.objects.count() == 1
    assert state(po) == ("PARTIALLY_RECEIVED", 3)
    assert_books_balance()
    evidence(
        "I7g",
        "같은 발주 품목에 두 입고가 동시에 와 잔량에 둘 다 들어가지 않으면 하나만 201이고 다른 하나는 갱신된 잔량으로 409다",
        "201 · 409 remaining 4, 입고 누계 6, 입고 1건",
        f"{' · '.join(str(r.status_code) for r in sorted(responses, key=lambda r: r.status_code))} remaining {loser.json()['remaining']}, 입고 누계 {received(po, TWL)}, 입고 {Receipt.objects.count()}건",
    )


@pytest.mark.django_db(transaction=True)
def test_two_receipts_at_once_that_both_fit_are_both_applied_and_the_totals_add_up(browser, seeded):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    po = ordered(browser, token)
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads(
        [lambda: receive_for(clients[0], token, po, TWL, 4), lambda: receive_for(clients[1], token, po, MUG, 5)]
    )

    assert [response.status_code for response in responses] == [201, 201]
    assert (received(po, TWL), received(po, MUG)) == (4, 5)
    assert state(po) == ("PARTIALLY_RECEIVED", 4)
    assert_books_balance()


@pytest.mark.django_db(transaction=True)
def test_a_cancel_and_a_receipt_at_once_never_both_win(browser, seeded, evidence):
    make_supplier()
    token = sign_in(browser, "warehouse-a")
    outcomes = []
    for _ in range(4):
        po = ordered(browser, token)
        clients = [thread_client(browser) for _ in range(2)]
        responses = run_in_threads(
            [
                lambda: act(clients[0], token, po["id"], "cancel", 2),
                lambda: receive_for(clients[1], token, po, TWL, 3),
            ]
        )
        cancel, receipt = responses
        row = PurchaseOrder.objects.get(id=po["id"])
        if cancel.status_code == 200:
            # 취소가 먼저: 입고는 PO_STATE_CONFLICT이고 입고 0건이다.
            assert_problem(receipt, 409, "PO_STATE_CONFLICT")
            assert row.status == "CANCELLED" and received(po, TWL) == 0
            outcomes.append("취소 먼저")
        else:
            # 입고가 먼저: 취소는 PO_STATE_CONFLICT(일부 입고 발주는 취소할 수 없다)이고 입고가 남는다.
            assert receipt.status_code == 201
            assert_problem(cancel, 409, "PO_STATE_CONFLICT")
            assert row.status == "PARTIALLY_RECEIVED" and received(po, TWL) == 3
            outcomes.append("입고 먼저")
    assert_books_balance()
    evidence(
        "I7h",
        "발주 취소와 입고가 동시에 오면 발주 행 잠금이 직렬화해 하나만 성공하고 취소된 발주에는 입고가 남지 않는다",
        "4라운드 모두 하나만 성공, 취소된 발주의 입고 0건",
        f"{len(outcomes)}라운드 모두 하나만 성공, 취소된 발주의 입고 0건",
    )


# ---------- 불변식 ----------


def test_received_quantities_equal_the_linked_receipts_and_the_ledger_and_the_status_matches(warehouse, evidence):
    client, token = warehouse
    po = ordered(client, token)
    other = ordered(client, token, None, (TWL, 3, 5000))
    for sku, quantity in ((TWL, 4), (TWL, 2), (MUG, 5)):
        assert receive_for(client, token, po, sku, quantity).status_code == 201
    assert receive_for(client, token, other, TWL, 3).status_code == 201
    # 연결하지 않은 입고와 재고 조정은 대사에 반영되지 않는다.
    assert post_raw(client, token, URL_A, {"product_id": pid(TWL), "quantity": 7, "unit_cost": 100}, new_key()).status_code == 201

    for line in PurchaseOrderLine.objects.all():
        linked = Receipt.objects.filter(purchase_order_line=line).aggregate(total=Sum("quantity"))["total"] or 0
        ledger = (
            StockMovement.objects.filter(type=MovementType.RECEIPT, receipt__purchase_order_line=line).aggregate(
                total=Sum("on_hand_delta")
            )["total"]
            or 0
        )
        assert line.received_quantity == linked == ledger
    assert {(row.po_no == po["po_no"]): row.status for row in PurchaseOrder.objects.all()} == {
        True: "PARTIALLY_RECEIVED",
        False: "RECEIVED",
    }
    assert_books_balance()
    evidence(
        "I7i",
        "발주 품목의 입고 누계는 연결된 입고 수량의 합이자 원장 입고 합과 같고, 연결하지 않은 입고는 대사에 들어가지 않는다",
        "품목 3개 모두 누계 = 입고 합 = 원장 합, 발주 상태가 합과 맞음",
        f"품목 {PurchaseOrderLine.objects.count()}개 모두 누계 = 입고 합 = 원장 합, 발주 상태가 합과 맞음",
    )


def test_a_po_line_with_a_linked_receipt_cannot_be_deleted(warehouse):
    client, token = warehouse
    po = ordered(client, token)
    assert receive_for(client, token, po, TWL, 1).status_code == 201

    with pytest.raises(ProtectedError):
        line_of(po, TWL).delete()
    assert PurchaseOrderLine.objects.filter(purchase_order_id=po["id"]).count() == 2


# ---------- 마이그레이션 호환 ----------


def test_an_insert_that_does_not_name_the_new_column_still_works_like_the_previous_main_code(warehouse):
    """배포 창에 이전 main 코드(purchasing을 모른다)가 purchase_order_line_id를 이름 짓지 않고 입고를 INSERT해도 통과한다."""
    user = Receipt._meta.get_field("received_by_user").related_model.objects.get(username="warehouse-a")
    product = Product.objects.get(org_id=ORG_A_ID, sku=TWL)
    with connection.cursor() as cursor:
        cursor.execute(
            "INSERT INTO inventory_receipt (id, org_id, receipt_no, product_id, quantity, received_by_user_id, unit_cost) "
            "VALUES (gen_random_uuid(), %s, 'RC-OLD-000001', %s, 1, %s, 100)",
            [ORG_A_ID, product.id, user.id],
        )
    assert Receipt.objects.get().purchase_order_line_id is None
