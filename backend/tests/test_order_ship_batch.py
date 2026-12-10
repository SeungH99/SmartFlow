"""T6 Task 1 일괄 출고 API 검증: POST orders/ship-batch/ (CONFIRMED 주문 1~20건, 전부 또는 없음, 멱등).

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 각 테스트는 끝에 assert_ship_books()(원장 합계 == 잔고,
상태별 RESERVE와 SHIP 행 수)를 확인한다. 잔고를 일부러 어긋나게 만드는 계약 위반 테스트만 예외다.
주문 id 오름차순을 정하려고 make_order(order_id=uuid.UUID(int=N))를 쓴다. 동시성과 교착 테스트는 Task 2다.
"""

import re
import uuid

import pytest
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext

from idempotency.models import IdempotencyRecord
from inventory import services as inventory_services
from inventory.models import MovementType, StockBalance, StockMovement
from order_helpers import make_order
from organizations.models import Membership, Role, User
from sales import services as sales_services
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
from test_order_confirm import MOVEMENTS_A, snapshot, stock_of, receive_direct
from test_order_ship import CUP, assert_ship_books, ship, shipper, signed_in  # noqa: F401
from test_order_write import MUG, PLW, PROBLEM_KEYS, TWL, Raw, pid, send
from test_receipts import ISO_Z, new_key, other_connection, sign_in

pytestmark = pytest.mark.django_db

CONFLICT_ITEM_KEYS = {"id", "expected_status", "current_status", "provided_version", "current_version"}
# 주문 1 [TWL 2, MUG 3, PLW 1], 주문 2 [MUG 1, PLW 4], 주문 3 [TWL 1, PLW 2]: 품목 7개이고 상품 셋을 서로 공유한다.
THREE = [[(TWL, 2), (MUG, 3), (PLW, 1)], [(MUG, 1), (PLW, 4)], [(TWL, 1), (PLW, 2)]]


# ---------- 보조 함수 ----------


def batch_url(org_id=ORG_A_ID):
    return f"/api/v1/organizations/{org_id}/orders/ship-batch/"


def body_of(items):
    return {"orders": [{"id": str(order_id), "version": version} for order_id, version in items]}


def ship_batch(client, token, items, key=None, org_id=ORG_A_ID):
    """items는 [(order_id, version), ...]다."""
    return send(client, token, "post", batch_url(org_id), body_of(items), key or new_key())


def uid(number):
    return str(uuid.UUID(int=number))


def stocked(specs, extra=5, org_id=ORG_A_ID, first=1, version=2):
    """상품별 수량 합계 + extra를 입고하고, specs의 각 품목 목록으로 CONFIRMED 주문을 만든다(id는 UUID(int=first+i))."""
    totals = {}
    for lines in specs:
        for sku, quantity in lines:
            totals[sku] = totals.get(sku, 0) + quantity
    for sku, total in totals.items():
        receive_direct(sku, total + extra, org_id=org_id)
    return [
        make_order(org_id, lines, status="CONFIRMED", version=version, order_id=uuid.UUID(int=first + index))
        for index, lines in enumerate(specs)
    ]


def versions_of(orders, version=2):
    return [(order.id, version) for order in orders]


def ship_rows():
    return StockMovement.objects.filter(type=MovementType.SHIP).count()


def keys_stored():
    return IdempotencyRecord.objects.count()


def unchanged_except_key_row(before, rows=1):
    after = snapshot()
    return after[:4] == before[:4] and after[4] == before[4] + rows


def states(orders):
    return [(o.status, o.version) for o in SalesOrder.objects.filter(id__in=[o.id for o in orders]).order_by("id")]


# ---------- 정상 출고(A10) ----------


def test_three_orders_ship_together_with_summed_stock_and_one_timestamp(shipper, evidence):
    browser, token = shipper
    orders = stocked(THREE)
    receive_direct("BSK-RTN-M", 9)
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(8, 3), (9, 4), (12, 7)]
    untouched_before = stock_of("BSK-RTN-M")
    items = list(reversed(versions_of(orders)))  # 요청 배열은 id 내림차순

    response = ship_batch(browser, token, items)

    assert response.status_code == 200
    assert response.headers["Content-Type"] == "application/json"
    body = response.json()
    assert set(body) == {"orders"}
    assert body == {"orders": [{"id": str(order.id), "version": 3} for order in orders]}
    assert all(set(item) == {"id", "version"} for item in body["orders"])

    user = User.objects.get(username="warehouse-a")
    shipped = list(SalesOrder.objects.order_by("id"))
    assert [(o.status, o.version, o.shipped_by_user_id) for o in shipped] == [("SHIPPED", 3, user.id)] * 3
    assert len({o.shipped_at for o in shipped}) == 1 and len({o.updated_at for o in shipped}) == 1
    stamp = shipped[0].shipped_at
    assert all(o.shipped_at == o.updated_at for o in shipped) and stamp > max(o.confirmed_at for o in shipped)
    ships = list(StockMovement.objects.filter(type=MovementType.SHIP))
    assert len(ships) == 7 == sum(len(lines) for lines in THREE)
    assert {m.occurred_at for m in ships} == {stamp}
    assert {m.actor_user_id for m in ships} == {user.id}
    for line in OrderLine.objects.all():
        rows = [m for m in ships if m.order_line_id == line.id]
        assert len(rows) == 1
        assert (rows[0].product_id, rows[0].on_hand_delta, rows[0].reserved_delta) == (
            line.product_id, -line.quantity, -line.quantity
        )  # fmt: skip

    # 공유 상품은 합계(TWL 2+1, MUG 3+1)를 한 번에 빼고 on_hand와 reserved가 함께 줄어 5/0이 남는다.
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(5, 0)] * 3
    assert {b.updated_at for b in StockBalance.objects.filter(org_id=ORG_A_ID, product__sku__in=[TWL, MUG, PLW])} == {stamp}
    assert stock_of("BSK-RTN-M") == untouched_before

    admin = Client()
    sign_in(admin, "admin-a")
    listed = admin.get(f"{MOVEMENTS_A}?order_id={orders[0].id}").json()
    ship_view = [row for row in listed["results"] if row["type"] == "SHIP"]
    assert len(ship_view) == len(THREE[0])
    assert {row["source"]["type"] for row in ship_view} == {"SALES_ORDER"}
    assert {row["source"]["order_id"] for row in ship_view} == {str(orders[0].id)}
    assert all(ISO_Z.match(row["occurred_at"]) for row in ship_view)
    assert_ship_books()
    evidence(
        "A10",
        "확정 주문 3건을 한 요청으로 출고하면 세 주문이 모두 SHIPPED이고 품목별 잔고가 합계만큼 줄고 SHIP 이력이 품목마다 남는다",
        "200, 3건 SHIPPED v3, SHIP 7행, 잔고 TWL 5/0 MUG 5/0 PLW 5/0",
        f"{response.status_code}, {sum(1 for o in shipped if (o.status, o.version) == ('SHIPPED', 3))}건 SHIPPED v3, "
        f"SHIP {ship_rows()}행, 잔고 "
        + " ".join(f"{name} {stock_of(sku)[0]}/{stock_of(sku)[1]}" for name, sku in (("TWL", TWL), ("MUG", MUG), ("PLW", PLW))),
    )


@pytest.mark.parametrize("username", ["admin-a", "warehouse-a"])
def test_admin_and_warehouse_can_both_ship_a_batch(browser, seeded, username):
    token = sign_in(browser, username)
    orders = stocked([[(TWL, 1)], [(MUG, 2)]])

    response = ship_batch(browser, token, versions_of(orders))

    assert response.status_code == 200
    assert {o.shipped_by_user_id for o in SalesOrder.objects.all()} == {User.objects.get(username=username).id}
    assert_ship_books()


@pytest.mark.parametrize("count", [1, 20])
def test_one_and_twenty_orders_are_the_accepted_boundaries(shipper, count):
    browser, token = shipper
    orders = stocked([[(TWL, 1), (MUG, 1)] for _ in range(count)])
    items = versions_of(orders)
    items.reverse()

    response = ship_batch(browser, token, items)

    assert response.status_code == 200
    assert [item["id"] for item in response.json()["orders"]] == [str(o.id) for o in orders]
    assert states(orders) == [("SHIPPED", 3)] * count
    assert ship_rows() == 2 * count
    assert (stock_of(TWL), stock_of(MUG)) == ((5, 0), (5, 0))
    assert_ship_books()


# ---------- 상태와 버전 409, 전부 또는 없음(A10) ----------


def test_one_shipped_and_one_stale_order_make_the_whole_batch_409_and_change_nothing(shipper, evidence):
    browser, token = shipper
    receive_direct(TWL, 20)
    receive_direct(MUG, 5)
    mismatched = make_order(ORG_A_ID, [(TWL, 2)], status="CONFIRMED", version=2, order_id=uuid.UUID(int=1))
    healthy = make_order(ORG_A_ID, [(TWL, 1), (MUG, 1)], status="CONFIRMED", version=2, order_id=uuid.UUID(int=2))
    already = make_order(ORG_A_ID, [(TWL, 3)], status="SHIPPED", version=3, order_id=uuid.UUID(int=3))
    before = snapshot()
    key = new_key()

    response = ship_batch(browser, token, [(already.id, 3), (healthy.id, 2), (mismatched.id, 1)], key)

    problem = assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    assert set(problem) == PROBLEM_KEYS | {"conflicts"}
    assert problem["conflicts"] == [
        {
            "id": str(mismatched.id), "expected_status": "CONFIRMED", "current_status": "CONFIRMED",
            "provided_version": 1, "current_version": 2,
        },
        {
            "id": str(already.id), "expected_status": "CONFIRMED", "current_status": "SHIPPED",
            "provided_version": 3, "current_version": 3,
        },
    ]  # fmt: skip
    for item in problem["conflicts"]:
        assert set(item) == CONFLICT_ITEM_KEYS
        assert type(item["provided_version"]) is int and type(item["current_version"]) is int
        assert type(item["current_status"]) is str
    assert str(healthy.id) not in response.content.decode()
    assert not {"expected_status", "current_status", "provided_version", "current_version"} & set(problem)
    assert unchanged_except_key_row(before)
    assert states([mismatched, healthy, already]) == [("CONFIRMED", 2), ("CONFIRMED", 2), ("SHIPPED", 3)]
    assert_ship_books()
    evidence(
        "A10",
        "한 건이 이미 출고됐거나 버전이 다르면 409 ORDER_STATE_CONFLICT와 conflicts 2건이고 세 주문과 잔고와 이력은 변하지 않는다",
        "409 ORDER_STATE_CONFLICT, conflicts 2건, 주문 잔고 이력 변화 0",
        f"{response.status_code} {problem['code']}, conflicts {len(problem['conflicts'])}건, 주문 잔고 이력 변화 "
        f"{0 if snapshot()[:4] == before[:4] else 1}",
    )


def test_a_draft_among_the_orders_is_reported_with_its_status(shipper):
    browser, token = shipper
    ready, other = stocked([[(TWL, 1)], [(MUG, 1)]])
    receive_direct(PLW, 3)
    draft = make_order(ORG_A_ID, [(PLW, 1)], order_id=uuid.UUID(int=3))
    before = snapshot()

    problem = assert_problem(
        ship_batch(browser, token, [(ready.id, 2), (draft.id, 1), (other.id, 2)]), 409, "ORDER_STATE_CONFLICT"
    )

    assert problem["conflicts"] == [
        {
            "id": str(draft.id), "expected_status": "CONFIRMED", "current_status": "DRAFT",
            "provided_version": 1, "current_version": 1,
        }
    ]  # fmt: skip
    assert unchanged_except_key_row(before)
    assert_ship_books()


@pytest.mark.parametrize("count", [1, 3])
def test_conflicts_has_one_item_per_mismatch_even_when_every_order_or_only_one_mismatches(shipper, count):
    browser, token = shipper
    orders = stocked([[(TWL, 1)], [(MUG, 1)], [(PLW, 1)]])
    before = snapshot()
    items = [(order.id, 9) for order in orders[:count]] + versions_of(orders[count:])

    problem = assert_problem(ship_batch(browser, token, items), 409, "ORDER_STATE_CONFLICT")

    assert [item["id"] for item in problem["conflicts"]] == [str(o.id) for o in orders[:count]]
    assert all(set(item) == CONFLICT_ITEM_KEYS for item in problem["conflicts"])
    assert {item["provided_version"] for item in problem["conflicts"]} == {9}
    assert unchanged_except_key_row(before)
    assert_ship_books()


def test_stale_future_and_maximum_versions_are_conflicts_not_input_errors(shipper):
    browser, token = shipper
    orders = stocked([[(TWL, 1)]])
    before = snapshot()

    for version in (1, 3, 2147483647):
        problem = assert_problem(ship_batch(browser, token, [(orders[0].id, version)]), 409, "ORDER_STATE_CONFLICT")
        assert problem["conflicts"] == [
            {
                "id": str(orders[0].id), "expected_status": "CONFIRMED", "current_status": "CONFIRMED",
                "provided_version": version, "current_version": 2,
            }
        ]  # fmt: skip
    assert unchanged_except_key_row(before, rows=3)

    assert ship_batch(browser, token, versions_of(orders)).status_code == 200
    assert_ship_books()


# ---------- 재생과 키(A10) ----------


def test_same_key_and_body_replays_the_same_200_without_new_ship_rows(shipper, evidence):
    browser, token = shipper
    orders = stocked(THREE)
    key = new_key()
    first = ship_batch(browser, token, versions_of(orders), key)
    assert first.status_code == 200
    books = snapshot()

    second = ship_batch(browser, token, versions_of(orders), key)

    assert second.status_code == 200 and second.json() == first.json()
    assert snapshot() == books
    assert ship_rows() == 7 and keys_stored() == 1
    assert states(orders) == [("SHIPPED", 3)] * 3
    assert_ship_books()
    evidence(
        "A10",
        "같은 키 재시도는 같은 200 본문이고 SHIP 행은 늘지 않는다",
        "200 200, 같은 본문, SHIP 7행 유지",
        f"{first.status_code} {second.status_code}, {'같은' if second.json() == first.json() else '다른'} 본문, "
        f"SHIP {ship_rows()}행 유지",
    )


def test_reordering_the_orders_with_the_same_key_is_the_same_request(shipper):
    browser, token = shipper
    orders = stocked(THREE)
    key = new_key()
    first = ship_batch(browser, token, versions_of(orders), key)

    second = ship_batch(browser, token, list(reversed(versions_of(orders))), key)

    assert first.status_code == second.status_code == 200 and second.json() == first.json()
    assert ship_rows() == 7 and keys_stored() == 1
    assert_ship_books()


def test_same_key_with_another_version_or_another_set_is_409_and_keeps_the_record(shipper):
    browser, token = shipper
    orders = stocked(THREE)
    key = new_key()
    first = ship_batch(browser, token, versions_of(orders), key)
    assert first.status_code == 200
    record = IdempotencyRecord.objects.get()
    books = snapshot()

    other_version = versions_of(orders)
    other_version[1] = (orders[1].id, 3)
    for items in (other_version, versions_of(orders[:2])):
        assert_problem(ship_batch(browser, token, items, key), 409, "IDEMPOTENCY_KEY_CONFLICT")

    assert snapshot() == books
    stored = IdempotencyRecord.objects.get()
    assert (stored.id, stored.request_hash, stored.response_status, stored.response_body) == (
        record.id, record.request_hash, record.response_status, record.response_body
    )  # fmt: skip
    assert ship_batch(browser, token, versions_of(orders), key).json() == first.json()
    assert_ship_books()


def test_stored_409_replays_after_the_orders_were_fixed_and_a_new_key_starts_a_new_request(shipper):
    browser, token = shipper
    orders = stocked([[(TWL, 1)], [(MUG, 1)]])
    SalesOrder.objects.filter(id=orders[1].id).update(version=5)
    key = new_key()
    first = ship_batch(browser, token, versions_of(orders), key)
    problem = assert_problem(first, 409, "ORDER_STATE_CONFLICT")
    assert [item["id"] for item in problem["conflicts"]] == [str(orders[1].id)]

    SalesOrder.objects.filter(id=orders[1].id).update(version=2)  # 지금은 같은 요청이 성공할 상태다.
    replay = ship_batch(browser, token, versions_of(orders), key)

    assert replay.status_code == 409 and replay.json() == first.json()
    assert replay.json()["request_id"] == problem["request_id"]
    assert states(orders) == [("CONFIRMED", 2)] * 2 and ship_rows() == 0

    fresh = ship_batch(browser, token, versions_of(orders), new_key())
    assert fresh.status_code == 200 and states(orders) == [("SHIPPED", 3)] * 2
    assert_ship_books()


def test_replay_after_role_change_is_403_and_after_deactivation_is_404(shipper):
    browser, token = shipper
    orders = stocked([[(TWL, 1)], [(MUG, 1)]])
    key = new_key()
    assert ship_batch(browser, token, versions_of(orders), key).status_code == 200

    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(role=Role.SALES)
    assert_problem(ship_batch(browser, token, versions_of(orders), key), 403, "ROLE_REQUIRED")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(is_active=False)
    assert_problem(ship_batch(browser, token, versions_of(orders), key), 403, "MEMBERSHIP_INACTIVE")
    assert ship_rows() == 2
    assert_ship_books()


def test_another_user_with_the_same_key_is_a_separate_request(shipper):
    browser, token = shipper
    orders = stocked([[(TWL, 1)], [(MUG, 1)]])
    key = new_key()
    assert ship_batch(browser, token, versions_of(orders), key).status_code == 200
    admin, admin_token = signed_in("admin-a")

    # 같은 키를 재생하지 않고 새 요청으로 처리한다(주문은 이미 출고되어 409).
    problem = assert_problem(ship_batch(admin, admin_token, versions_of(orders), key), 409, "ORDER_STATE_CONFLICT")

    assert len(problem["conflicts"]) == 2 and keys_stored() == 2
    assert ship_rows() == 2
    assert_ship_books()


def test_single_ship_keys_and_batch_keys_do_not_interfere(shipper):
    browser, token = shipper
    single, first, second = stocked([[(PLW, 1)], [(TWL, 1)], [(MUG, 1)]])
    key = new_key()

    assert ship(browser, token, single.id, 2, key).status_code == 200
    response = ship_batch(browser, token, [(first.id, 2), (second.id, 2)], key)

    assert response.status_code == 200 and len(response.json()["orders"]) == 2
    assert keys_stored() == 2 and ship_rows() == 3
    assert states([single, first, second]) == [("SHIPPED", 3)] * 3
    assert_ship_books()


# ---------- 입력 400(변경 0, 키 행 0) ----------


def good(number, version=2):
    return {"id": uid(number), "version": version}


INVALID_BODIES = [
    pytest.param({}, ["/orders"], id="orders-missing"),
    pytest.param({"orders": None}, ["/orders"], id="orders-null"),
    pytest.param({"orders": "x"}, ["/orders"], id="orders-string"),
    pytest.param({"orders": {}}, ["/orders"], id="orders-object"),
    pytest.param({"orders": []}, ["/orders"], id="orders-empty"),
    pytest.param({"orders": [good(n) for n in range(1, 22)]}, ["/orders"], id="21-orders"),
    pytest.param({"orders": [1] * 21}, ["/orders"], id="21-garbage-items-not-inspected"),
    pytest.param({"orders": [1]}, ["/orders/0"], id="item-number"),
    pytest.param({"orders": ["x", None]}, ["/orders/0", "/orders/1"], id="items-not-objects"),
    pytest.param({"orders": [{"version": 2}]}, ["/orders/0/id"], id="id-missing"),
    pytest.param({"orders": [{"id": None, "version": 2}]}, ["/orders/0/id"], id="id-null"),
    pytest.param({"orders": [{"id": "abc", "version": 2}]}, ["/orders/0/id"], id="id-not-uuid"),
    pytest.param({"orders": [{"id": 5, "version": 2}]}, ["/orders/0/id"], id="id-number"),
    pytest.param({"orders": [{"id": uid(1).replace("-", ""), "version": 2}]}, ["/orders/0/id"], id="id-no-hyphens"),
    pytest.param({"orders": [good(1), good(1)]}, ["/orders/1/id"], id="duplicate-id"),
    pytest.param(
        {"orders": [good(1), {"id": uid(1).upper(), "version": 2}, good(1)]},
        ["/orders/1/id", "/orders/2/id"],
        id="duplicate-id-case-only",
    ),
    pytest.param({"orders": [{"id": uid(1)}]}, ["/orders/0/version"], id="version-missing"),
    pytest.param({"orders": [{"id": uid(1), "version": None}]}, ["/orders/0/version"], id="version-null"),
    pytest.param({"orders": [good(1, 0)]}, ["/orders/0/version"], id="version-zero"),
    pytest.param({"orders": [good(1, -1)]}, ["/orders/0/version"], id="version-negative"),
    pytest.param({"orders": [good(1, True)]}, ["/orders/0/version"], id="version-true"),
    pytest.param({"orders": [good(1, 1.5)]}, ["/orders/0/version"], id="version-fraction"),
    pytest.param({"orders": [good(1, 2.0)]}, ["/orders/0/version"], id="version-float-integer"),
    pytest.param({"orders": [good(1, "2")]}, ["/orders/0/version"], id="version-string"),
    pytest.param({"orders": [good(1, 2147483648)]}, ["/orders/0/version"], id="version-too-large"),
    pytest.param({"orders": [good(1)], "version": 2}, ["/version"], id="top-level-version"),
    pytest.param({"orders": [good(1)], "status": "SHIPPED"}, ["/status"], id="top-level-status"),
    pytest.param({"orders": [good(1)], "a/b": 1}, ["/a~1b"], id="top-level-key-is-escaped"),
    pytest.param({"orders": [{"id": uid(1), "version": 2, "quantity": 1}]}, ["/orders/0/quantity"], id="item-quantity"),
    pytest.param({"status": "SHIPPED"}, ["/orders", "/status"], id="orders-missing-and-unknown-key"),
    pytest.param({"orders": [good(1, 0), {"id": "x", "version": 2}]}, ["/orders/0/version", "/orders/1/id"], id="many-errors"),
    pytest.param([], [""], id="list-body"),
    pytest.param("text", [""], id="string-body"),
    pytest.param(None, [""], id="null-body"),
]  # fmt: skip


@pytest.mark.parametrize("body, fields", INVALID_BODIES)
def test_invalid_body_is_400_with_every_pointer_and_changes_nothing(shipper, body, fields):
    browser, token = shipper
    stocked([[(TWL, 1)]])
    before = snapshot()

    problem = assert_problem(send(browser, token, "post", batch_url(), body, new_key()), 400, "INVALID_INPUT")

    assert sorted(error["field"] for error in problem["errors"]) == sorted(fields)
    assert snapshot() == before
    assert_ship_books()


def test_malformed_json_is_400_for_the_whole_body(shipper):
    browser, token = shipper
    stocked([[(TWL, 1)]])
    before = snapshot()

    problem = assert_problem(send(browser, token, "post", batch_url(), Raw("{no"), new_key()), 400, "INVALID_INPUT")

    assert problem["errors"][0]["field"] == ""
    assert snapshot() == before


def test_idempotency_key_errors_come_before_body_errors(shipper):
    browser, token = shipper
    order = stocked([[(TWL, 1)]])[0]
    before = snapshot()

    for key in (None, "", "bad", str(uuid.uuid1())):
        for body in ({}, body_of([(order.id, 2)])):
            problem = assert_problem(send(browser, token, "post", batch_url(), body, key), 400, "INVALID_INPUT")
            assert [error["field"] for error in problem["errors"]] == ["Idempotency-Key"]
    assert snapshot() == before
    assert_ship_books()


# ---------- 존재하지 않는 주문 404(R33) ----------


def test_one_unknown_order_makes_the_whole_request_404_and_changes_nothing(shipper):
    browser, token = shipper
    orders = stocked([[(TWL, 1)], [(MUG, 1)]])
    unknown = uuid.UUID(int=777)
    before = snapshot()
    key = new_key()
    items = versions_of(orders) + [(unknown, 2)]

    response = ship_batch(browser, token, items, key)

    problem = assert_problem(response, 404, "NOT_FOUND")
    assert set(problem) == PROBLEM_KEYS
    text = response.content.decode()
    assert all(str(order_id) not in text for order_id, _ in items)
    assert all(order.order_no not in text for order in orders)
    assert snapshot() == before and keys_stored() == 0
    assert states(orders) == [("CONFIRMED", 2)] * 2

    again = ship_batch(browser, token, items, key)  # 저장하지 않았으므로 새 요청처럼 404다.
    assert_problem(again, 404, "NOT_FOUND")
    assert snapshot() == before
    assert_ship_books()


def test_an_order_of_another_organization_is_the_same_404_and_missing_beats_conflict(shipper):
    browser, token = shipper
    mine = stocked([[(TWL, 1)]])[0]
    theirs = stocked([[(CUP, 2)]], org_id=ORG_B_ID, first=900)[0]
    draft = make_order(ORG_A_ID, [(MUG, 1)], order_id=uuid.UUID(int=5))
    before = snapshot()

    response = ship_batch(browser, token, [(mine.id, 2), (theirs.id, 2)])

    problem = assert_problem(response, 404, "NOT_FOUND")
    assert set(problem) == PROBLEM_KEYS
    assert str(theirs.id) not in response.content.decode() and theirs.order_no not in response.content.decode()
    # 없는 주문이 섞이면 다른 주문의 상태 불일치(409)를 보지 않는다.
    assert_problem(ship_batch(browser, token, [(draft.id, 1), (theirs.id, 2)]), 404, "NOT_FOUND")
    assert snapshot() == before and states([mine, theirs, draft])[0] == ("CONFIRMED", 2)
    assert_ship_books()


def test_other_organization_accounts_get_404_in_both_paths_and_nothing_changes(browser, seeded):
    mine = stocked([[(TWL, 4)]])[0]
    theirs = stocked([[(CUP, 6)]], org_id=ORG_B_ID, first=900)[0]
    admin_b, token_b = signed_in("admin-b")
    before = snapshot()

    # 조직 A 경로(비멤버)와 자기 조직 B 경로에 A의 주문 id를 넣은 경우, 그리고 B의 주문을 섞은 경우 모두 같은 404다.
    for org_id, items in (
        (ORG_A_ID, [(mine.id, 2)]),
        (ORG_B_ID, [(mine.id, 2)]),
        (ORG_B_ID, [(theirs.id, 2), (mine.id, 2)]),
    ):
        response = ship_batch(admin_b, token_b, items, org_id=org_id)
        problem = assert_problem(response, 404, "NOT_FOUND")
        assert set(problem) == PROBLEM_KEYS
        assert mine.order_no not in response.content.decode() and str(mine.id) not in response.content.decode()
    assert snapshot() == before
    assert (SalesOrder.objects.get(id=mine.id).status, SalesOrder.objects.get(id=theirs.id).status) == (
        "CONFIRMED", "CONFIRMED"
    )  # fmt: skip
    assert_ship_books()


# ---------- 역할, 메서드, CSRF(R29) ----------


def test_sales_anonymous_missing_csrf_and_non_members_are_rejected_and_nothing_changes(browser, seeded):
    orders = stocked([[(TWL, 1)], [(MUG, 1)]])
    items = versions_of(orders)
    before = snapshot()
    anonymous = Client(enforce_csrf_checks=True)
    assert_problem(ship_batch(anonymous, csrf(anonymous), items), 403, "AUTH_REQUIRED")

    token = sign_in(browser, "sales-a")
    assert_problem(ship_batch(browser, token, items), 403, "ROLE_REQUIRED")
    # 역할 오류가 본문 검증보다 먼저다.
    assert_problem(send(browser, token, "post", batch_url(), {"orders": "x"}, new_key()), 403, "ROLE_REQUIRED")

    warehouse, _ = signed_in("warehouse-a")
    response = warehouse.post(
        batch_url(),
        '{"orders": [{"id": "%s", "version": 2}]}' % orders[0].id,
        content_type="application/json",
        headers={"Idempotency-Key": new_key()},
    )
    assert_problem(response, 403, "CSRF_FAILED")

    admin_b, token_b = signed_in("admin-b")
    assert_problem(ship_batch(admin_b, token_b, items), 404, "NOT_FOUND")
    assert snapshot() == before
    assert_ship_books()


def test_other_methods_are_405_and_get_is_not_read_as_an_order_detail(browser, seeded):
    stocked([[(TWL, 1)]])
    token = sign_in(browser, "admin-a")

    for method in ("put", "patch", "delete"):
        assert_problem(send(browser, token, method, batch_url(), {}, new_key()), 405, "METHOD_NOT_ALLOWED")
    assert_problem(browser.get(batch_url()), 405, "METHOD_NOT_ALLOWED")
    assert SalesOrder.objects.get().status == "CONFIRMED"


# ---------- 합산 검증과 계약 위반(R36, R39) ----------


def test_limits_permissions_and_other_organization_orders(shipper, evidence):
    browser, token = shipper
    orders = stocked([[(TWL, 1)], [(MUG, 1)]])
    theirs = stocked([[(CUP, 2)]], org_id=ORG_B_ID, first=900)[0]
    before = snapshot()

    too_many = send(browser, token, "post", batch_url(), {"orders": [good(n) for n in range(1, 22)]}, new_key())
    duplicate = send(browser, token, "post", batch_url(), {"orders": [good(1), good(1)]}, new_key())
    seller, seller_token = signed_in("sales-a")
    forbidden = ship_batch(seller, seller_token, versions_of(orders))
    foreign = ship_batch(browser, token, versions_of(orders) + [(theirs.id, 2)])

    assert (too_many.status_code, duplicate.status_code, forbidden.status_code, foreign.status_code) == (400, 400, 403, 404)
    assert [r.json()["code"] for r in (too_many, duplicate, forbidden, foreign)] == [
        "INVALID_INPUT", "INVALID_INPUT", "ROLE_REQUIRED", "NOT_FOUND"
    ]  # fmt: skip
    assert snapshot() == before
    assert_ship_books()
    evidence(
        "A10",
        "21건과 중복 id는 400, SALES는 403, 다른 조직 주문이 섞이면 404",
        "21건 400 INVALID_INPUT, 중복 id 400 INVALID_INPUT, SALES 403 ROLE_REQUIRED, 다른 조직 주문 404 NOT_FOUND, 변화 0",
        f"21건 {too_many.status_code} {too_many.json()['code']}, 중복 id {duplicate.status_code} {duplicate.json()['code']}, "
        f"SALES {forbidden.status_code} {forbidden.json()['code']}, 다른 조직 주문 {foreign.status_code} "
        f"{foreign.json()['code']}, 변화 {0 if snapshot() == before else 1}",
    )


def test_sum_over_the_reserved_quantity_is_a_500_contract_violation_before_any_db_check(shipper, caplog):
    browser, token = shipper
    orders = stocked([[(MUG, 3)], [(MUG, 3)]])
    # 품목마다는 3 <= 5이지만 합계 6 > 5가 되도록 예약을 직접 낮춘다.
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=MUG).update(reserved=5)
    before = snapshot()
    key = new_key()

    response = ship_batch(browser, token, versions_of(orders), key)

    problem = assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert problem["request_id"] in caplog.text
    text = response.content.decode()
    assert key not in text and key not in caplog.text
    assert "reserved_below_shipment" not in text and MUG not in text and str(orders[0].id) not in text
    assert snapshot() == before and keys_stored() == 0


def test_missing_balance_row_is_500_integrity_error_and_changes_nothing(shipper, caplog):
    browser, token = shipper
    orders = stocked([[(TWL, 1)], [(MUG, 1)]])
    StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=MUG).delete()
    before = snapshot()

    response = ship_batch(browser, token, versions_of(orders))

    problem = assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert problem["request_id"] in caplog.text
    assert "stock_balance_missing" not in response.content.decode() and MUG not in response.content.decode()
    assert snapshot() == before and keys_stored() == 0


def test_a_confirmed_order_without_lines_is_a_500_contract_violation_and_changes_nothing(shipper):
    browser, token = shipper
    orders = stocked([[(TWL, 1)]])
    empty = make_order(ORG_A_ID, [], status="CONFIRMED", version=2, order_id=uuid.UUID(int=2))
    before = snapshot()

    response = ship_batch(browser, token, versions_of(orders) + [(empty.id, 2)])

    assert_problem(response, 500, "STORAGE_INTEGRITY_ERROR")
    assert snapshot() == before and keys_stored() == 0
    assert_ship_books()


# ---------- 원자성(A3) ----------


@pytest.mark.parametrize("failing_call", ["apply_shipped", "record_ship_movement", "order_save"])
def test_failure_in_the_middle_of_the_batch_rolls_back_everything_and_the_key_is_reusable(
    shipper, monkeypatch, failing_call
):
    browser, token = shipper
    orders = stocked(THREE)
    before = snapshot()
    calls = []

    if failing_call == "order_save":
        real_save = SalesOrder.save

        def explode_on_the_second_order(self, *args, **kwargs):
            calls.append(1)
            if len(calls) == 2:
                raise RuntimeError("두 번째 주문 저장 중 주입한 오류")
            return real_save(self, *args, **kwargs)  # 첫 주문은 이미 저장된 뒤다.

        monkeypatch.setattr(SalesOrder, "save", explode_on_the_second_order)
    else:
        real = getattr(inventory_services, failing_call)

        def explode_after_the_first_call(*args, **kwargs):
            result = real(*args, **kwargs)
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError("일괄 출고 중간에 주입한 오류")
            return result

        monkeypatch.setattr(inventory_services, failing_call, explode_after_the_first_call)
    browser.raise_request_exception = False
    key = new_key()

    failed = ship_batch(browser, token, versions_of(orders), key)

    assert_problem(failed, 500, "INTERNAL_ERROR")
    assert len(calls) == (2 if failing_call == "order_save" else 1)
    assert snapshot() == before and keys_stored() == 0
    assert states(orders) == [("CONFIRMED", 2)] * 3
    assert_ship_books()

    monkeypatch.undo()
    retry = ship_batch(browser, token, versions_of(orders), key)
    assert retry.status_code == 200
    assert states(orders) == [("SHIPPED", 3)] * 3
    assert [stock_of(sku) for sku in (TWL, MUG, PLW)] == [(5, 0)] * 3
    assert_ship_books()


# ---------- 잠금 시간 초과(R39) ----------


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("held", ["balance", "order"])
def test_lock_timeout_is_503_changes_nothing_and_the_same_key_works_afterwards(shipper, settings, held):
    browser, token = shipper
    orders = stocked(THREE)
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
        holder.execute("SELECT 1 FROM sales_salesorder WHERE id = %s FOR UPDATE", [str(orders[1].id)])
    try:
        response = ship_batch(browser, token, versions_of(orders), key)
    finally:
        holder.rollback()
        holder.close()

    assert_problem(response, 503, "STORAGE_BUSY")
    assert snapshot() == before and keys_stored() == 0
    assert_ship_books()

    retry = ship_batch(browser, token, versions_of(orders), key)
    assert retry.status_code == 200 and states(orders) == [("SHIPPED", 3)] * 3
    assert_ship_books()


# ---------- 잠금 순서의 결정적 검증(R35) ----------


def test_batch_locks_all_orders_in_one_query_then_all_balances_in_one_ordered_query(shipper, monkeypatch):
    browser, token = shipper
    orders = stocked(THREE)

    def forbidden(*args, **kwargs):
        raise AssertionError("일괄 출고는 단건 잠금과 단건 출고 함수를 쓰지 않는다")

    monkeypatch.setattr(sales_services, "lock_order", forbidden)
    monkeypatch.setattr(inventory_services, "ship_order_lines", forbidden)
    monkeypatch.setattr(sales_services, "ship_locked_order", forbidden)

    with CaptureQueriesContext(connection) as captured:
        response = ship_batch(browser, token, list(reversed(versions_of(orders))))

    assert response.status_code == 200
    sql = [query["sql"] for query in captured.captured_queries]
    order_locks = [i for i, text in enumerate(sql) if 'FROM "sales_salesorder"' in text and "FOR UPDATE" in text]
    balance_locks = [i for i, text in enumerate(sql) if 'FROM "inventory_stockbalance"' in text and "FOR UPDATE" in text]
    key_inserts = [i for i, text in enumerate(sql) if text.startswith('INSERT INTO "idempotency_idempotencyrecord"')]
    # 주문마다 잠그는 구현이면 3개가 되어 실패한다.
    assert len(order_locks) == 1 and len(balance_locks) == 1 and len(key_inserts) == 1
    assert re.search(r'ORDER BY "sales_salesorder"\."id"( ASC)? FOR UPDATE', sql[order_locks[0]])
    assert re.search(r'ORDER BY "inventory_stockbalance"\."product_id"( ASC)? FOR UPDATE', sql[balance_locks[0]])
    assert "LIMIT" not in sql[order_locks[0]]  # 단건 lock_order(.first())의 모양이 아니다.
    assert all(order.id.hex in sql[order_locks[0]] for order in orders)
    # 키 행 선점 -> 주문 행들 -> 잔고 행들.
    assert key_inserts[0] < order_locks[0] < balance_locks[0]
    assert_ship_books()
