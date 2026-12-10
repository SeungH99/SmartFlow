"""1.0 기능 3 재고 조정 API 검증: POST stock-balances/{product_id}/adjust/ (실사 수량으로 실재고를 맞춘다, ADJUST 원장).

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 각 테스트는 끝에 "상품별 원장 변화량 합계 == 잔고"를 확인한다.
동시성과 잠금 시간 초과 테스트는 transaction=True와 별도 DB 연결(스레드, psycopg)을 쓴다.
"""

import pytest
from django.db.models import Sum

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from inventory.models import STOCK_LIMIT, MovementType, StockBalance, StockMovement
from order_helpers import make_order
from organizations.models import Membership, Role

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_confirm import receive_direct, stock_of
from test_order_ship import ship, signed_in
from test_order_write import MUG, PROBLEM_KEYS, TWL, Raw, pid, send
from test_receipts import ISO_Z, new_key, other_connection, run_in_threads, sign_in

pytestmark = pytest.mark.django_db

BODY_KEYS = {"product", "reason", "note", "delta", "balance", "movement_id", "created_at"}
STOCK_CHANGED_KEYS = PROBLEM_KEYS | {"expected_on_hand", "current_on_hand", "current_reserved", "as_of"}
OVER_RESERVED = "확정 주문이 예약한 {n}개보다 적게 맞출 수 없습니다. 먼저 확정을 취소하거나 수량을 줄이세요."


# ---------- 보조 함수 ----------


def adjust_url(product_id, org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/stock-balances/{product_id}/adjust/"


def adjust_body(counted, expected, reason="COUNT_DIFF", note=None):
    body = {"counted_quantity": counted, "expected_on_hand": expected, "reason": reason}
    if note is not None:
        body["note"] = note
    return body


def adjust(client, token, sku, counted, expected, reason="COUNT_DIFF", note=None, key=None, org_id=ORG_A_ID):
    return send(
        client, token, "post", adjust_url(pid(sku, org_id), org_id), adjust_body(counted, expected, reason, note),
        key or new_key(),
    )  # fmt: skip


def adjusts():
    return StockMovement.objects.filter(type=MovementType.ADJUST)


def rows_written():
    """(원장 행, 멱등 키 행, 잔고 행 전체). 아무것도 안 바뀐 것을 통째로 견준다."""
    return (
        list(StockMovement.objects.order_by("id").values()),
        IdempotencyRecord.objects.count(),
        list(StockBalance.objects.order_by("org_id", "product_id").values()),
    )


def assert_books_balance():
    for balance in StockBalance.objects.all():
        total = StockMovement.objects.filter(org_id=balance.org_id, product_id=balance.product_id).aggregate(
            on_hand=Sum("on_hand_delta"), reserved=Sum("reserved_delta")
        )
        assert (balance.on_hand, balance.reserved) == (total["on_hand"] or 0, total["reserved"] or 0)


@pytest.fixture
def warehouse(browser, seeded):
    return browser, sign_in(browser, "warehouse-a")


def with_stock(sku, quantity, reserved=0):
    """입고(원장 포함)로 실재고를 만들고, reserved가 있으면 확정 주문으로 그만큼 예약한다."""
    receive_direct(sku, quantity)
    if reserved:
        make_order(ORG_A_ID, [(sku, reserved)], status="CONFIRMED", version=2)
    assert stock_of(sku) == (quantity, reserved)


# ---------- 정상 조정 ----------


def test_adjust_down_writes_one_adjust_movement_and_sets_on_hand(warehouse, evidence):
    browser, token = warehouse
    with_stock(TWL, 130, reserved=20)

    response = adjust(browser, token, TWL, 124, 130, "COUNT_DIFF", note="  3층 선반 재고 조사  ")

    assert response.status_code == 200
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == BODY_KEYS
    assert body["product"]["sku"] == TWL
    assert (body["reason"], body["note"], body["delta"]) == ("COUNT_DIFF", "3층 선반 재고 조사", -6)
    assert body["balance"] == {"on_hand": 124, "reserved": 20, "available": 104}
    assert ISO_Z.match(body["created_at"])
    movement = adjusts().get()
    assert str(movement.id) == body["movement_id"]
    assert (movement.on_hand_delta, movement.reserved_delta) == (-6, 0)
    assert (movement.receipt_id, movement.order_line_id) == (None, None)
    assert (movement.adjust_reason, movement.adjust_note) == ("COUNT_DIFF", "3층 선반 재고 조사")
    assert movement.actor_user.username == "warehouse-a"
    assert stock_of(TWL) == (124, 20)
    assert IdempotencyRecord.objects.count() == 1
    assert_books_balance()
    evidence(
        "A1",
        "재고 조정은 실사 수량으로 실재고를 맞추고 ADJUST 원장 1행(실재고 -6, 예약 0, 사유와 메모)을 남긴다",
        "200, 실재고 124, 예약 20, ADJUST 1행 -6/0",
        f"{response.status_code}, 실재고 {stock_of(TWL)[0]}, 예약 {stock_of(TWL)[1]}, "
        f"ADJUST {adjusts().count()}행 {movement.on_hand_delta}/{movement.reserved_delta}",
    )


def test_adjust_up_from_zero_for_opening_stock(warehouse):
    browser, token = warehouse
    assert stock_of(TWL) == (0, 0)

    response = adjust(browser, token, TWL, 50, 0, "OPENING_STOCK")

    assert response.status_code == 200
    body = response.json()
    assert (body["reason"], body["note"], body["delta"]) == ("OPENING_STOCK", None, 50)
    assert body["balance"] == {"on_hand": 50, "reserved": 0, "available": 50}
    movement = adjusts().get()
    assert (movement.on_hand_delta, movement.reserved_delta, movement.adjust_note) == (50, 0, None)
    assert_books_balance()


def test_blank_note_is_stored_as_none_and_other_with_a_note_is_accepted(warehouse):
    browser, token = warehouse
    with_stock(TWL, 10)

    assert adjust(browser, token, TWL, 9, 10, "DAMAGE_LOSS", note="   ").json()["note"] is None
    other = adjust(browser, token, TWL, 8, 9, "OTHER", note="샘플로 반출")

    assert other.status_code == 200 and other.json()["note"] == "샘플로 반출"
    assert [(m.adjust_reason, m.adjust_note) for m in adjusts().order_by("occurred_at")] == [
        ("DAMAGE_LOSS", None),
        ("OTHER", "샘플로 반출"),
    ]
    assert_books_balance()


def test_counting_down_to_exactly_the_reserved_quantity_is_allowed(warehouse):
    browser, token = warehouse
    with_stock(TWL, 30, reserved=12)

    response = adjust(browser, token, TWL, 12, 30)

    assert response.status_code == 200
    assert response.json()["balance"] == {"on_hand": 12, "reserved": 12, "available": 0}
    assert stock_of(TWL) == (12, 12)


def test_admin_may_adjust_and_an_inactive_product_may_be_adjusted(browser, seeded):
    token = sign_in(browser, "admin-a")
    with_stock(MUG, 5)
    Product.objects.filter(org_id=ORG_A_ID, sku=MUG).update(is_active=False)

    response = adjust(browser, token, MUG, 7, 5, "COUNT_DIFF")

    assert response.status_code == 200
    assert stock_of(MUG) == (7, 0)
    assert adjusts().get().actor_user.username == "admin-a"


def test_the_adjust_row_is_listed_in_the_movement_history_with_its_reason_and_note(warehouse):
    browser, token = warehouse
    with_stock(TWL, 130)
    adjust(browser, token, TWL, 124, 130, "COUNT_DIFF", note="3층")

    listed = browser.get(f"/api/v1/organizations/{ORG_A_ID}/stock-movements/?product_id={pid(TWL)}")

    assert listed.status_code == 200
    first = listed.json()["results"][0]
    assert (first["type"], first["on_hand_delta"], first["reserved_delta"]) == ("ADJUST", -6, 0)
    assert first["source"] == {"type": "ADJUST", "reason": "COUNT_DIFF", "note": "3층"}
    assert first["actor"]["display_name"]


def test_an_adjusted_product_has_history_so_its_sku_is_locked(warehouse):
    browser, token = warehouse
    product = Product.objects.get(org_id=ORG_A_ID, sku=TWL)
    from catalog.services import has_history

    assert not has_history(product)
    adjust(browser, token, TWL, 3, 0, "OPENING_STOCK")
    assert has_history(product)


# ---------- 입력 검증 ----------

INVALID_BODIES = {
    "not an object": ([], [""]),
    "empty": ({}, ["/counted_quantity", "/expected_on_hand", "/reason"]),
    "unknown key": ({**adjust_body(1, 0, "OPENING_STOCK"), "extra": 1}, ["/extra"]),
    "counted as string": ({**adjust_body(1, 0, "OPENING_STOCK"), "counted_quantity": "1"}, ["/counted_quantity"]),
    "counted as float": ({**adjust_body(1, 0, "OPENING_STOCK"), "counted_quantity": 1.0}, ["/counted_quantity"]),
    "counted as bool": ({**adjust_body(1, 0, "OPENING_STOCK"), "counted_quantity": True}, ["/counted_quantity"]),
    "counted negative": ({**adjust_body(1, 0, "OPENING_STOCK"), "counted_quantity": -1}, ["/counted_quantity"]),
    "counted above limit": (
        {**adjust_body(1, 0, "OPENING_STOCK"), "counted_quantity": STOCK_LIMIT + 1},
        ["/counted_quantity"],
    ),
    "expected null": ({**adjust_body(1, 0, "OPENING_STOCK"), "expected_on_hand": None}, ["/expected_on_hand"]),
    "expected negative": ({**adjust_body(1, 0, "OPENING_STOCK"), "expected_on_hand": -1}, ["/expected_on_hand"]),
    "expected float": ({**adjust_body(1, 0, "OPENING_STOCK"), "expected_on_hand": 0.5}, ["/expected_on_hand"]),
    "reason missing": ({"counted_quantity": 1, "expected_on_hand": 0}, ["/reason"]),
    "reason unknown": (adjust_body(1, 0, "SOMETHING"), ["/reason"]),
    "reason lower case": (adjust_body(1, 0, "count_diff"), ["/reason"]),
    "reason number": ({**adjust_body(1, 0), "reason": 1}, ["/reason"]),
    "other without note": (adjust_body(1, 0, "OTHER"), ["/note"]),
    "other with blank note": (adjust_body(1, 0, "OTHER", note="   "), ["/note"]),
    "note number": ({**adjust_body(1, 0), "note": 5}, ["/note"]),
    "note too long": (adjust_body(1, 0, note="가" * 201), ["/note"]),
    "note with NUL": (adjust_body(1, 0, note="a\x00b"), ["/note"]),
    "two errors": ({**adjust_body(1, 0, "OTHER"), "counted_quantity": -3}, ["/counted_quantity", "/note"]),
}


@pytest.mark.parametrize("case", list(INVALID_BODIES), ids=list(INVALID_BODIES))
def test_invalid_bodies_are_400_with_field_errors_and_write_nothing(warehouse, case):
    browser, token = warehouse
    body, fields = INVALID_BODIES[case]
    before = rows_written()

    response = send(browser, token, "post", adjust_url(pid(TWL)), body, new_key())

    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert all(error["message"] for error in problem["errors"])
    assert rows_written() == before


def test_a_body_that_is_not_json_is_400_and_a_missing_key_is_400(warehouse):
    browser, token = warehouse
    assert_problem(send(browser, token, "post", adjust_url(pid(TWL)), Raw("{nope"), new_key()), 400, "INVALID_INPUT")
    missing = send(browser, token, "post", adjust_url(pid(TWL)), adjust_body(1, 0, "OPENING_STOCK"), None)
    problem = assert_problem(missing, 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "Idempotency-Key"
    assert adjusts().count() == 0


def test_note_at_the_limit_is_accepted(warehouse):
    browser, token = warehouse
    response = adjust(browser, token, TWL, 1, 0, "OTHER", note="가" * 200)
    assert response.status_code == 200 and len(response.json()["note"]) == 200


# ---------- 의미 검사: 차이 0, 예약 아래, 상한 ----------


def test_other_400s_carry_no_structured_code_or_reserved_quantity(warehouse):
    browser, token = warehouse
    with_stock(TWL, 130)
    same = assert_problem(adjust(browser, token, TWL, 130, 130), 400, "INVALID_INPUT")
    assert "reserved_quantity" not in same and all("code" not in error for error in same["errors"])
    shape = assert_problem(send(browser, token, "post", adjust_url(pid(TWL)), {}, new_key()), 400, "INVALID_INPUT")
    assert "reserved_quantity" not in shape and all("code" not in error for error in shape["errors"])


def test_required_messages_use_the_right_korean_particles(warehouse):
    browser, token = warehouse
    problem = assert_problem(send(browser, token, "post", adjust_url(pid(TWL)), {}, new_key()), 400, "INVALID_INPUT")
    messages = {error["field"]: error["message"] for error in problem["errors"]}
    assert messages["/counted_quantity"] == "실사 수량을 입력하세요."
    assert messages["/expected_on_hand"] == "화면이 본 실재고를 입력하세요."
    typed = {"counted_quantity": "1", "expected_on_hand": "2", "reason": "COUNT_DIFF"}
    problem = assert_problem(send(browser, token, "post", adjust_url(pid(TWL)), typed, new_key()), 400, "INVALID_INPUT")
    messages = {error["field"]: error["message"] for error in problem["errors"]}
    assert messages["/counted_quantity"] == "실사 수량은 정수로 입력하세요."
    assert messages["/expected_on_hand"] == "화면이 본 실재고는 정수로 입력하세요."
    big = {**typed, "counted_quantity": -1, "expected_on_hand": STOCK_LIMIT + 1}
    problem = assert_problem(send(browser, token, "post", adjust_url(pid(TWL)), big, new_key()), 400, "INVALID_INPUT")
    messages = {error["field"]: error["message"] for error in problem["errors"]}
    assert messages["/counted_quantity"].startswith("실사 수량은 0 이상")
    assert messages["/expected_on_hand"].startswith("화면이 본 실재고는 0 이상")


def test_same_quantity_is_400_on_counted_quantity_and_writes_nothing(warehouse):
    browser, token = warehouse
    with_stock(TWL, 130)
    before = rows_written()

    problem = assert_problem(adjust(browser, token, TWL, 130, 130), 400, "INVALID_INPUT")

    assert [error["field"] for error in problem["errors"]] == ["/counted_quantity"]
    assert "같" in problem["errors"][0]["message"]
    assert rows_written() == before


def test_below_the_reserved_quantity_is_400_with_the_reserved_count_and_writes_nothing(warehouse, evidence):
    browser, token = warehouse
    with_stock(TWL, 1600, reserved=360)
    before = rows_written()

    response = adjust(browser, token, TWL, 300, 1600)

    problem = assert_problem(response, 400, "INVALID_INPUT")
    # 화면은 문구가 아니라 코드와 예약 수량으로 알아본다(확정 주문 링크).
    assert problem["errors"] == [
        {"field": "/counted_quantity", "message": OVER_RESERVED.format(n=360), "code": "BELOW_RESERVED"}
    ]
    assert problem["reserved_quantity"] == 360
    assert rows_written() == before
    assert_books_balance()
    evidence(
        "A1",
        "실사 수량이 확정 주문의 예약보다 적으면 400(/counted_quantity)이고 예약 수량을 문구에 담으며 아무것도 바뀌지 않는다",
        "400 INVALID_INPUT, 예약 360 문구, 원장 변화 0",
        f"{response.status_code} {problem['code']}, 예약 {'360' if '360개' in problem['errors'][0]['message'] else '?'} 문구, "
        f"원장 변화 {0 if rows_written() == before else 1}",
    )


def test_counting_up_to_exactly_the_storage_limit_is_accepted(warehouse):
    browser, token = warehouse
    with_stock(TWL, 5)
    response = adjust(browser, token, TWL, STOCK_LIMIT, 5)
    # 상한 그대로는 저장된다(실재고 컬럼 CHECK의 상한과 같다).
    assert response.status_code == 200
    assert stock_of(TWL)[0] == STOCK_LIMIT
    assert_books_balance()


# ---------- 409 STOCK_CHANGED ----------


def test_a_changed_on_hand_is_409_stock_changed_with_the_new_current_values(warehouse, evidence):
    browser, token = warehouse
    with_stock(TWL, 1640, reserved=360)
    before = rows_written()

    response = adjust(browser, token, TWL, 1594, 1600, "COUNT_DIFF", note="x")

    problem = assert_problem(response, 409, "STOCK_CHANGED")
    assert set(problem) == STOCK_CHANGED_KEYS
    assert (problem["expected_on_hand"], problem["current_on_hand"], problem["current_reserved"]) == (1600, 1640, 360)
    assert ISO_Z.match(problem["as_of"])
    # 원인을 입고나 출고로 단정하지 않는다(조정끼리도 겹친다).
    assert "입고" not in problem["detail"] and "출고" not in problem["detail"]
    assert rows_written()[0] == before[0]  # 원장 변화 없음(키 행만 409 응답을 저장해 늘었다)
    assert IdempotencyRecord.objects.count() == 1
    assert stock_of(TWL) == (1640, 360)
    evidence(
        "A1",
        "화면이 본 실재고(expected_on_hand)가 현재와 다르면 409 STOCK_CHANGED와 현재 실재고, 예약, 기준 시각을 주고 아무것도 조정하지 않는다",
        "409 STOCK_CHANGED, 기대 1600, 현재 1640, 예약 360, ADJUST 0행",
        f"{response.status_code} {problem['code']}, 기대 {problem['expected_on_hand']}, 현재 {problem['current_on_hand']}, "
        f"예약 {problem['current_reserved']}, ADJUST {adjusts().count()}행",
    )


def test_stock_changed_is_decided_before_the_other_checks(warehouse):
    browser, token = warehouse
    with_stock(TWL, 100, reserved=40)
    # 같은 수량이면 400, 예약 아래이면 400이지만 화면이 본 값이 낡았으면 먼저 409로 새 값을 알려 준다.
    assert_problem(adjust(browser, token, TWL, 100, 90), 409, "STOCK_CHANGED")
    assert_problem(adjust(browser, token, TWL, 10, 90), 409, "STOCK_CHANGED")
    assert adjusts().count() == 0


def test_the_stored_409_replays_for_the_same_key_and_a_new_key_with_the_new_value_succeeds(warehouse):
    browser, token = warehouse
    with_stock(TWL, 1640)
    key = new_key()
    first = adjust(browser, token, TWL, 1594, 1600, key=key)
    assert_problem(first, 409, "STOCK_CHANGED")

    replay = adjust(browser, token, TWL, 1594, 1600, key=key)
    assert replay.status_code == 409 and replay.json() == first.json()
    assert IdempotencyRecord.objects.count() == 1

    retried = adjust(browser, token, TWL, 1594, 1640)
    assert retried.status_code == 200 and retried.json()["delta"] == -46
    assert stock_of(TWL) == (1594, 0)
    assert_books_balance()


# ---------- 멱등 ----------


def test_the_same_key_and_body_replays_the_same_200_without_a_second_adjustment(warehouse, evidence):
    browser, token = warehouse
    with_stock(TWL, 130)
    key = new_key()

    first = adjust(browser, token, TWL, 124, 130, "DAMAGE_LOSS", note="깨짐", key=key)
    replay = adjust(browser, token, TWL, 124, 130, "DAMAGE_LOSS", note="깨짐", key=key)

    assert first.status_code == replay.status_code == 200
    assert first.json() == replay.json()
    assert adjusts().count() == 1 and IdempotencyRecord.objects.count() == 1
    assert stock_of(TWL) == (124, 0)
    assert_books_balance()
    evidence(
        "A4",
        "같은 키로 재고 조정을 다시 보내면 같은 200 본문이고 ADJUST 원장은 늘지 않는다",
        "200 200, 같은 본문, ADJUST 1행, 키 행 1",
        f"{first.status_code} {replay.status_code}, {'같은' if first.json() == replay.json() else '다른'} 본문, "
        f"ADJUST {adjusts().count()}행, 키 행 {IdempotencyRecord.objects.count()}",
    )


@pytest.mark.parametrize(
    "other",
    [
        {"counted_quantity": 123},
        {"expected_on_hand": 131},
        {"reason": "OPENING_STOCK"},
        {"note": "다른 메모"},
    ],
    ids=["counted", "expected", "reason", "note"],
)
def test_the_same_key_with_another_body_is_409_key_conflict_and_changes_nothing(warehouse, other):
    browser, token = warehouse
    with_stock(TWL, 130)
    key = new_key()
    body = adjust_body(124, 130, "COUNT_DIFF", note="메모")
    assert send(browser, token, "post", adjust_url(pid(TWL)), body, key).status_code == 200

    response = send(browser, token, "post", adjust_url(pid(TWL)), {**body, **other}, key)

    assert_problem(response, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert adjusts().count() == 1 and stock_of(TWL) == (124, 0)


def test_the_same_key_on_another_product_is_not_a_replay(warehouse):
    browser, token = warehouse
    key = new_key()
    assert adjust(browser, token, TWL, 5, 0, "OPENING_STOCK", key=key).status_code == 200
    second = adjust(browser, token, MUG, 5, 0, "OPENING_STOCK", key=key)
    assert second.status_code == 200 and second.json()["product"]["sku"] == MUG
    assert adjusts().count() == 2 and IdempotencyRecord.objects.count() == 2


# ---------- 권한과 조직 범위 ----------


def test_sales_role_is_forbidden_and_nothing_is_written(browser, seeded):
    token = sign_in(browser, "sales-a")
    before = rows_written()
    assert_problem(adjust(browser, token, TWL, 5, 0, "OPENING_STOCK"), 403, "ROLE_REQUIRED")
    assert rows_written() == before


def test_anonymous_is_auth_required(browser, seeded):
    token = csrf(browser)
    assert_problem(adjust(browser, token, TWL, 5, 0, "OPENING_STOCK"), 403, "AUTH_REQUIRED")
    assert adjusts().count() == 0


def test_missing_csrf_is_rejected_before_anything_else(warehouse):
    browser, _ = warehouse
    response = browser.post(
        adjust_url(pid(TWL)),
        adjust_body(5, 0, "OPENING_STOCK"),
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")
    assert adjusts().count() == 0


def test_other_organizations_product_is_not_found_without_details_and_nothing_changes(warehouse, evidence):
    browser, token = warehouse
    foreign = pid("CUP-200-WH", ORG_B_ID)
    before = rows_written()

    response = send(browser, token, "post", adjust_url(foreign), adjust_body(5, 0, "OPENING_STOCK"), new_key())

    problem = assert_problem(response, 404, "NOT_FOUND")
    assert set(problem) == PROBLEM_KEYS
    text = response.content.decode()
    assert foreign not in text and "CUP-200-WH" not in text
    assert rows_written() == before
    assert StockBalance.objects.get(org_id=ORG_B_ID, product__sku="CUP-200-WH").on_hand == 0
    evidence(
        "A5",
        "다른 조직 상품의 재고 조정은 정보 없는 404이고 두 조직의 원장과 잔고는 바뀌지 않는다",
        "404 NOT_FOUND, 변화 0",
        f"{response.status_code} {problem['code']}, 변화 {0 if rows_written() == before else 1}",
    )


def test_non_member_of_the_organization_and_unknown_or_malformed_product_ids_are_not_found(warehouse):
    browser, token = warehouse
    body = adjust_body(5, 0, "OPENING_STOCK")
    other_org = send(browser, token, "post", adjust_url(pid("CUP-200-WH", ORG_B_ID), ORG_B_ID), body, new_key())
    assert_problem(other_org, 404, "NOT_FOUND")
    unknown = send(browser, token, "post", adjust_url("c0000000-0000-4000-8000-000000000009"), body, new_key())
    assert_problem(unknown, 404, "NOT_FOUND")
    malformed = send(browser, token, "post", adjust_url("not-a-uuid"), body, new_key())
    assert_problem(malformed, 404, "NOT_FOUND")
    assert adjusts().count() == 0


def test_adjust_accepts_only_post(warehouse):
    browser, _ = warehouse
    assert_problem(browser.get(adjust_url(pid(TWL))), 405, "METHOD_NOT_ALLOWED")


def test_replay_after_role_change_to_sales_is_forbidden(warehouse):
    browser, token = warehouse
    key = new_key()
    assert adjust(browser, token, TWL, 5, 0, "OPENING_STOCK", key=key).status_code == 200
    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(role=Role.SALES)
    assert_problem(adjust(browser, token, TWL, 5, 0, "OPENING_STOCK", key=key), 403, "ROLE_REQUIRED")
    assert adjusts().count() == 1


# ---------- 저장 계약 ----------


def test_missing_balance_row_is_500_integrity_error_and_nothing_is_stored(warehouse):
    browser, token = warehouse
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=TWL).delete()
    response = adjust(browser, token, TWL, 5, 0, "OPENING_STOCK")
    assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert adjusts().count() == 0 and IdempotencyRecord.objects.count() == 0


@pytest.mark.django_db(transaction=True)
def test_lock_timeout_returns_503_rolls_everything_back_and_the_key_is_reusable(warehouse, settings):
    browser, token = warehouse
    settings.WRITE_LOCK_TIMEOUT = "300ms"
    key = new_key()
    product_id = pid(TWL)

    holder = other_connection()
    holder.execute(
        "SELECT 1 FROM inventory_stockbalance WHERE org_id = %s AND product_id = %s FOR UPDATE",
        [ORG_A_ID, product_id],
    )
    try:
        response = adjust(browser, token, TWL, 8, 0, "OPENING_STOCK", key=key)
    finally:
        holder.rollback()
        holder.close()

    assert_problem(response, 503, "STORAGE_BUSY")
    assert adjusts().count() == 0 and IdempotencyRecord.objects.count() == 0

    retry = adjust(browser, token, TWL, 8, 0, "OPENING_STOCK", key=key)
    assert retry.status_code == 200 and stock_of(TWL) == (8, 0)


# ---------- 동시성 ----------


@pytest.mark.django_db(transaction=True)
def test_two_adjusts_from_the_same_view_at_once_have_exactly_one_winner(browser, seeded, evidence):
    receive_direct(TWL, 100)
    first, first_token = signed_in("warehouse-a")
    second, second_token = signed_in("admin-a")

    results = run_in_threads(
        [
            lambda: adjust(first, first_token, TWL, 90, 100, "COUNT_DIFF"),
            lambda: adjust(second, second_token, TWL, 95, 100, "COUNT_DIFF"),
        ]
    )

    codes = sorted(response.status_code for response in results)
    assert codes == [200, 409]
    winner = next(r for r in results if r.status_code == 200)
    loser = next(r for r in results if r.status_code == 409)
    problem = assert_problem(loser, 409, "STOCK_CHANGED")
    assert problem["expected_on_hand"] == 100 and problem["current_on_hand"] == winner.json()["balance"]["on_hand"]
    assert stock_of(TWL)[0] == winner.json()["balance"]["on_hand"]
    assert adjusts().count() == 1
    assert_books_balance()
    evidence(
        "A2b",
        "같은 실재고를 본 재고 조정 둘이 동시에 오면 정확히 하나만 200이고 다른 하나는 409 STOCK_CHANGED다",
        "200 409, ADJUST 1행",
        f"{codes[0]} {codes[1]}, ADJUST {adjusts().count()}행",
    )


@pytest.mark.django_db(transaction=True)
def test_adjust_and_receipt_at_once_keep_the_books_balanced(browser, seeded):
    receive_direct(TWL, 100)
    warehouse, warehouse_token = signed_in("warehouse-a")
    other, other_token = signed_in("admin-a")
    receipts = f"/api/v1/organizations/{ORG_A_ID}/receipts/"
    receive_body = {"product_id": pid(TWL), "quantity": 40, "unit_cost": 1500}

    results = run_in_threads(
        [
            lambda: adjust(warehouse, warehouse_token, TWL, 90, 100, "COUNT_DIFF"),
            lambda: send(other, other_token, "post", receipts, receive_body, new_key()),
        ]
    )

    adjust_response, receipt_response = results
    assert receipt_response.status_code == 201
    if adjust_response.status_code == 200:
        # 조정이 먼저 잠금을 얻었다: 90으로 맞춘 뒤 입고가 더해진다.
        assert stock_of(TWL)[0] == 130
        assert adjusts().count() == 1
    else:
        # 입고가 먼저 끝나 화면이 본 100이 낡았다: 조정은 아무것도 하지 않는다.
        problem = assert_problem(adjust_response, 409, "STOCK_CHANGED")
        assert problem["current_on_hand"] == 140
        assert stock_of(TWL)[0] == 140
        assert adjusts().count() == 0
    assert_books_balance()


@pytest.mark.django_db(transaction=True)
def test_adjust_and_ship_of_the_same_product_at_once_never_break_the_reserved_floor(browser, seeded):
    receive_direct(TWL, 20)
    order = make_order(ORG_A_ID, [(TWL, 5)], status="CONFIRMED", version=2)
    keeper, keeper_token = signed_in("warehouse-a")
    shipper, shipper_token = signed_in("admin-a")
    assert stock_of(TWL) == (20, 5)

    results = run_in_threads(
        [
            lambda: adjust(keeper, keeper_token, TWL, 5, 20, "COUNT_DIFF"),
            lambda: ship(shipper, shipper_token, order.id, 2),
        ]
    )

    adjust_response, ship_response = results
    assert ship_response.status_code == 200
    on_hand, reserved = stock_of(TWL)
    assert on_hand >= reserved >= 0
    if adjust_response.status_code == 200:
        # 조정이 먼저: 20 -> 5(예약 5와 같다), 그다음 출고가 5를 뺀다.
        assert (on_hand, reserved) == (0, 0)
    else:
        problem = assert_problem(adjust_response, 409, "STOCK_CHANGED")
        assert (problem["current_on_hand"], problem["current_reserved"]) == (15, 0)
        assert (on_hand, reserved) == (15, 0)
    assert_books_balance()


@pytest.mark.django_db(transaction=True)
def test_adjust_and_confirm_at_once_never_leave_reserved_above_on_hand(browser, seeded):
    from test_order_confirm import confirm, draft

    receive_direct(TWL, 10)
    order = draft((TWL, 8))
    keeper, keeper_token = signed_in("warehouse-a")
    seller, seller_token = signed_in("admin-a")

    results = run_in_threads(
        [
            lambda: adjust(keeper, keeper_token, TWL, 4, 10, "COUNT_DIFF"),
            lambda: confirm(seller, seller_token, order.id, 1),
        ]
    )

    adjust_response, confirm_response = results
    on_hand, reserved = stock_of(TWL)
    assert on_hand >= reserved >= 0
    if adjust_response.status_code == 200:
        # 조정이 먼저: 실재고가 4가 되어 8개 확정은 재고 부족이다.
        assert_problem(confirm_response, 409, "INSUFFICIENT_STOCK")
        assert (on_hand, reserved) == (4, 0)
    else:
        # 확정이 먼저: 예약 8이 생겨 화면이 본 10은 같지만 4는 예약 아래다. 같은 값이라 409가 아니라 400이다.
        assert confirm_response.status_code == 200
        assert_problem(adjust_response, 400, "INVALID_INPUT")
        assert (on_hand, reserved) == (10, 8)
    assert_books_balance()
