"""T3 Task 2 읽기 API 검증: orders/, orders/{id}/, stock-movements/의 주문 출처와 order_id 필터."""

import datetime
import uuid

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from inventory.models import StockMovement
from order_helpers import T_ORDER, make_order
from test_order_confirm import receive_direct

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_read_api import BASE_A, BASE_B, ISO_Z, make_receipt, sign_in

pytestmark = pytest.mark.django_db

ROLES = ["admin-a", "sales-a", "warehouse-a"]
TWL, MUG, PLW, BSK, PLT = "TWL-4080-GY", "MUG-350-CR", "PLW-5070-BG", "BSK-RTN-M", "PLT-26-WH"


def minutes(n):
    return T_ORDER + datetime.timedelta(minutes=n)


def results(response):
    assert response.status_code == 200
    return response.json()["results"]


def order_nos(response):
    return [row["order_no"] for row in results(response)]


# ---------- 접근 ----------


@pytest.mark.parametrize("username", ROLES)
def test_all_roles_read_list_and_detail(browser, seeded, username):
    order = make_order(ORG_A_ID, [(TWL, 2)])
    sign_in(browser, username)
    assert browser.get(BASE_A + "orders/").status_code == 200
    assert browser.get(f"{BASE_A}orders/{order.id}/").status_code == 200


def test_anonymous_is_auth_required(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 2)])
    assert_problem(browser.get(BASE_A + "orders/"), 403, "AUTH_REQUIRED")
    assert_problem(browser.get(f"{BASE_A}orders/{order.id}/"), 403, "AUTH_REQUIRED")


def test_other_organization_is_empty_not_found(browser, seeded, evidence):
    order = make_order(ORG_A_ID, [(TWL, 2)])
    sign_in(browser, "admin-b")
    for path in ("orders/", f"orders/{order.id}/"):
        response = browser.get(BASE_A + path)
        problem = assert_problem(response, 404, "NOT_FOUND")
        assert set(problem) == {"type", "title", "status", "detail", "code", "request_id", "recovery"}
        body = response.content.decode()
        assert ORG_A_ID not in body and "새봄유통" not in body and order.order_no not in body
    evidence("A5", "다른 조직의 주문 조회는 정보 없는 404다", "404 NOT_FOUND", "404 NOT_FOUND")


def test_inactive_membership_is_forbidden_with_its_own_code(browser, seeded):
    from organizations.models import Membership

    order = make_order(ORG_A_ID, [(TWL, 2)])
    sign_in(browser, "warehouse-a")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(is_active=False)
    assert_problem(browser.get(BASE_A + "orders/"), 403, "MEMBERSHIP_INACTIVE")
    assert_problem(browser.get(f"{BASE_A}orders/{order.id}/"), 403, "MEMBERSHIP_INACTIVE")


def test_list_and_detail_reject_methods_without_a_command(browser, seeded):
    # 쓰기 명령은 POST(목록)와 PATCH, DELETE(상세, 1.0 초안 삭제)뿐이고 나머지 메서드는 405다.
    order = make_order(ORG_A_ID, [(TWL, 2)])
    sign_in(browser, "admin-a")
    headers = {"X-CSRFToken": csrf(browser), "Origin": "http://testserver"}
    unsupported = {"orders/": (browser.put, browser.patch, browser.delete), f"orders/{order.id}/": (browser.post, browser.put)}
    for path, methods in unsupported.items():
        for method in methods:
            response = method(BASE_A + path, {}, content_type="application/json", headers=headers)
            assert response.status_code == 405


# ---------- 목록 ----------


def test_list_fields_and_summary_values(browser, seeded):
    order = make_order(
        ORG_A_ID, [(PLW, 7), (MUG, 3), (TWL, 5)], order_no="SO-2026-000001", updated_at=minutes(5)
    )
    sign_in(browser, "sales-a")
    body = browser.get(BASE_A + "orders/").json()
    assert body["count"] == 1 and body["next_cursor"] is None and body["previous_cursor"] is None
    (row,) = body["results"]
    assert set(row) == {"id", "order_no", "status", "updated_at", "customer", "external_order_no", "line_count", "first_product_name", "total_quantity"}
    assert row["id"] == str(order.id)
    assert row["order_no"] == "SO-2026-000001"
    assert row["status"] == "DRAFT"
    assert ISO_Z.match(row["updated_at"]) and row["updated_at"].endswith("Z")
    assert row["line_count"] == 3 and row["total_quantity"] == 15
    # 입력한 순서(position)의 첫 품목이다. SKU 순이라면 MUG가 앞이다.
    assert row["first_product_name"] == "메모리폼 베개 50×70 베이지"
    assert type(row["line_count"]) is int and type(row["total_quantity"]) is int


def test_list_sorted_by_updated_at_desc_then_id_desc(browser, seeded):
    old = make_order(ORG_A_ID, [(TWL, 1)], updated_at=minutes(1))
    new = make_order(ORG_A_ID, [(TWL, 1)], updated_at=minutes(9))
    ties = [make_order(ORG_A_ID, [(TWL, 1)], updated_at=minutes(5)) for _ in range(4)]
    expected = [new.id] + sorted((o.id for o in ties), reverse=True) + [old.id]
    sign_in(browser, "admin-a")
    ids = [row["id"] for row in results(browser.get(BASE_A + "orders/"))]
    assert ids == [str(i) for i in expected]


def test_status_filter_and_invalid_status(browser, seeded):
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-D")
    make_order(ORG_A_ID, [(MUG, 1)], status="CONFIRMED", order_no="SO-C")
    make_order(ORG_A_ID, [(PLW, 1)], status="SHIPPED", order_no="SO-S")
    make_order(ORG_A_ID, [(BSK, 1)], status="CANCELLED", order_no="SO-X")
    sign_in(browser, "admin-a")
    for status, expected in (("DRAFT", "SO-D"), ("CONFIRMED", "SO-C"), ("SHIPPED", "SO-S"), ("CANCELLED", "SO-X")):
        assert order_nos(browser.get(BASE_A + "orders/", {"status": status})) == [expected]
    assert len(results(browser.get(BASE_A + "orders/", {"status": ""}))) == 4
    for bad in ("draft", "ARCHIVED", "DRAFT,,SHIPPED", "DRAFT,", ",DRAFT", "DRAFT,archived", "DRAFT, SHIPPED"):
        problem = assert_problem(browser.get(BASE_A + "orders/", {"status": bad}), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["/status"]


def test_status_filter_takes_several_statuses_with_commas_and_drops_duplicates(browser, seeded):
    """2.0 I-4(계획 E2-10): 쉼표로 이은 여러 값. 각 값은 OrderStatus.values이고 중복은 뺀다. 단일 값 요청은 그대로 동작한다."""
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-D")
    make_order(ORG_A_ID, [(MUG, 1)], status="CONFIRMED", order_no="SO-C")
    make_order(ORG_A_ID, [(PLW, 1)], status="SHIPPED", order_no="SO-S")
    make_order(ORG_A_ID, [(BSK, 4)], status="PARTIALLY_SHIPPED", shipped={BSK: 1}, order_no="SO-P")
    make_order(ORG_A_ID, [(TWL, 4)], status="CLOSED", shipped={TWL: 1}, order_no="SO-L")
    sign_in(browser, "warehouse-a")
    for status, expected in (
        ("CONFIRMED,PARTIALLY_SHIPPED", {"SO-C", "SO-P"}),
        ("PARTIALLY_SHIPPED,CONFIRMED", {"SO-C", "SO-P"}),
        ("CONFIRMED,CONFIRMED,PARTIALLY_SHIPPED,PARTIALLY_SHIPPED", {"SO-C", "SO-P"}),
        ("PARTIALLY_SHIPPED", {"SO-P"}),
        ("CLOSED", {"SO-L"}),
        ("DRAFT,SHIPPED,CLOSED", {"SO-D", "SO-S", "SO-L"}),
    ):
        response = browser.get(BASE_A + "orders/", {"status": status})
        assert sorted(order_nos(response)) == sorted(expected), status
        assert response.json()["count"] == len(expected), status
    # 새 상태의 배지 값이 요약에도 그대로 나간다.
    by_no = {row["order_no"]: row["status"] for row in results(browser.get(BASE_A + "orders/"))}
    assert (by_no["SO-P"], by_no["SO-L"]) == ("PARTIALLY_SHIPPED", "CLOSED")


def test_q_matches_order_number_prefix_case_insensitively(browser, seeded):
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2026-000042")
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-2026-000100")
    make_order(ORG_A_ID, [(TWL, 1)], order_no="XSO-2026-000042")
    sign_in(browser, "admin-a")
    assert sorted(order_nos(browser.get(BASE_A + "orders/", {"q": "SO-2026-0000"}))) == ["SO-2026-000042"]
    assert sorted(order_nos(browser.get(BASE_A + "orders/", {"q": "so-2026-0000"}))) == ["SO-2026-000042"]
    assert len(results(browser.get(BASE_A + "orders/", {"q": "SO-2026"}))) == 2
    # 접두 검색이므로 중간 일부는 맞지 않는다.
    assert results(browser.get(BASE_A + "orders/", {"q": "2026-000042"})) == []


def test_q_matches_line_sku_prefix_with_case_and_spaces(browser, seeded):
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-T")
    make_order(ORG_A_ID, [(PLW, 1), (MUG, 1)], order_no="SO-PM")
    sign_in(browser, "admin-a")
    assert order_nos(browser.get(BASE_A + "orders/", {"q": "twl-40"})) == ["SO-T"]
    assert order_nos(browser.get(BASE_A + "orders/", {"q": "  mug -350  "})) == ["SO-PM"]
    assert order_nos(browser.get(BASE_A + "orders/", {"q": "PLW-5070-BG"})) == ["SO-PM"]
    assert results(browser.get(BASE_A + "orders/", {"q": "WL-40"})) == []


def test_q_with_several_matching_lines_returns_order_once(browser, seeded):
    make_order(ORG_A_ID, [(TWL, 1), (MUG, 1), (PLW, 1), (BSK, 1), (PLT, 1)], order_no="SO-MANY")
    sign_in(browser, "admin-a")
    body = browser.get(BASE_A + "orders/", {"q": "M"}).json()  # MUG 하나만 SKU가 M으로 시작한다
    assert body["count"] == 1
    body = browser.get(BASE_A + "orders/", {"q": "P"}).json()  # PLW와 PLT 두 품목이 맞는다
    assert body["count"] == 1 and order_nos_of(body) == ["SO-MANY"]
    # 주문 번호와 SKU가 동시에 맞아도 한 번이다.
    make_order(ORG_A_ID, [(PLW, 1)], order_no="PLW-ORDER")
    body = browser.get(BASE_A + "orders/", {"q": "PLW"}).json()
    assert body["count"] == 2


def order_nos_of(body):
    return [row["order_no"] for row in body["results"]]


def test_q_intersects_with_status(browser, seeded):
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-1")
    make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED", order_no="SO-2")
    sign_in(browser, "admin-a")
    assert order_nos(browser.get(BASE_A + "orders/", {"q": "TWL", "status": "CONFIRMED"})) == ["SO-2"]
    assert results(browser.get(BASE_A + "orders/", {"q": "MUG", "status": "CONFIRMED"})) == []


@pytest.mark.parametrize("q", ["", "   ", "\t "])
def test_blank_q_is_no_filter(browser, seeded, q):
    make_order(ORG_A_ID, [(TWL, 1)])
    make_order(ORG_A_ID, [(MUG, 1)])
    sign_in(browser, "admin-a")
    assert browser.get(BASE_A + "orders/", {"q": q}).json()["count"] == 2


@pytest.mark.parametrize("q", ["%", "_", "SO%", "S_-", "%TWL", "T_L"])
def test_like_wildcards_in_q_are_literal(browser, seeded, q):
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-WILD")
    sign_in(browser, "admin-a")
    assert results(browser.get(BASE_A + "orders/", {"q": q})) == []


def test_like_wildcards_match_only_when_stored_literally(browser, seeded):
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SO_50%-X")
    make_order(ORG_A_ID, [(TWL, 1)], order_no="SOA50ZZ")
    sign_in(browser, "admin-a")
    assert order_nos(browser.get(BASE_A + "orders/", {"q": "SO_50%"})) == ["SO_50%-X"]


def test_list_cursor_pagination_follows_the_contract(browser, seeded):
    for i in range(5):
        make_order(ORG_A_ID, [(TWL, 1)], updated_at=minutes(i))
    sign_in(browser, "admin-a")
    url = BASE_A + "orders/"
    first = browser.get(url, {"page_size": 2}).json()
    assert first["count"] == 5 and len(first["results"]) == 2 and first["next_cursor"] and first["previous_cursor"] is None
    middle = browser.get(url, {"page_size": 2, "cursor": first["next_cursor"]}).json()
    assert len(middle["results"]) == 2 and middle["next_cursor"] and middle["previous_cursor"]
    last = browser.get(url, {"page_size": 2, "cursor": middle["next_cursor"]}).json()
    assert len(last["results"]) == 1 and last["next_cursor"] is None and last["previous_cursor"]
    # 앞으로 돌아가면 같은 쪽이 나온다.
    back = browser.get(url, {"page_size": 2, "cursor": last["previous_cursor"]}).json()
    assert back["results"] == middle["results"] and back["next_cursor"] and back["previous_cursor"]
    for query in ({"page": 0}, {"page": 1}, {"page_size": 0}, {"page_size": 101}, {"page": "x"}, {"cursor": "x"}):
        assert_problem(browser.get(url, query), 400, "INVALID_INPUT")


def test_empty_list_is_ok(browser, seeded):
    sign_in(browser, "admin-a")
    body = browser.get(BASE_A + "orders/").json()
    assert body == {"count": 0, "next_cursor": None, "previous_cursor": None, "results": []}


def test_list_never_mixes_other_organization_orders(browser, seeded):
    own = make_order(ORG_A_ID, [(TWL, 1)], order_no="SO-A")
    make_order(ORG_B_ID, [("TWL-4080-GY", 9)], order_no="SO-B")
    sign_in(browser, "multi")
    body = browser.get(BASE_A + "orders/").json()
    assert body["count"] == 1 and order_nos_of(body) == ["SO-A"] and body["results"][0]["id"] == str(own.id)
    # q와 status로도 다른 조직 주문이 새지 않는다.
    assert results(browser.get(BASE_A + "orders/", {"q": "SO-B"})) == []
    assert order_nos(browser.get(BASE_B + "orders/")) == ["SO-B"]


def query_count(browser, url, params=None):
    with CaptureQueriesContext(connection) as captured:
        assert browser.get(url, params or {}).status_code == 200
    return len(captured)


def test_list_query_count_is_constant(browser, seeded):
    sign_in(browser, "admin-a")
    make_order(ORG_A_ID, [(TWL, 1)])
    one = query_count(browser, BASE_A + "orders/")
    for i in range(12):
        make_order(ORG_A_ID, [(TWL, 1), (MUG, 2), (PLW, 3), (BSK, 4)][: 1 + i % 4], updated_at=minutes(i))
    assert query_count(browser, BASE_A + "orders/") == one
    assert query_count(browser, BASE_A + "orders/", {"page_size": 2}) == one
    assert query_count(browser, BASE_A + "orders/", {"page_size": 100, "q": "M", "status": "DRAFT"}) == one
    assert one == 6  # 세션, 사용자, 멤버십, 건수, 쪽의 키, 쪽의 행


# ---------- 상세 ----------


def test_detail_exact_body_for_draft(browser, seeded):
    order = make_order(
        ORG_A_ID, [(TWL, 4), (BSK, 6), (MUG, 2)], order_no="SO-2026-000007", created_at=minutes(0), updated_at=minutes(3), version=4
    )
    sign_in(browser, "warehouse-a")
    body = browser.get(f"{BASE_A}orders/{order.id}/").json()
    assert list(body) == [
        "id", "order_no", "status", "version", "customer", "external_order_no", "lines", "order_total", "created_at", "updated_at", "confirmed_at", "shipped_at", "cancelled_at", "cancelled_by", "cancel_note", "closed_at", "closed_by", "close_note", "shipments", "returns", "movements_url",
    ]
    assert body["id"] == str(order.id) and body["order_no"] == "SO-2026-000007"
    assert body["status"] == "DRAFT" and body["version"] == 4
    assert body["created_at"] == "2026-12-02T09:00:00Z" and body["updated_at"] == "2026-12-02T09:03:00Z"
    assert body["confirmed_at"] is None and body["shipped_at"] is None
    assert body["movements_url"] == f"/api/v1/organizations/{ORG_A_ID}/stock-movements/?order_id={order.id}"
    # 입력한 순서(position)이고 SKU 순이 아니다. position은 응답에 없다.
    assert [(l["product"]["sku"], l["quantity"]) for l in body["lines"]] == [(TWL, 4), (BSK, 6), (MUG, 2)]
    first = body["lines"][0]
    assert set(first) == {"id", "product", "quantity", "shipped_quantity", "returned_quantity", "unit_price", "line_amount"} and set(first["product"]) == {"id", "sku", "name"}
    # 1.0 기능 7: make_order의 기본 단가 1,000원. 금액과 합계는 서버가 계산한다(4 + 6 + 2 = 12개).
    assert (first["unit_price"], first["line_amount"]) == (1000, 4000)
    assert body["order_total"] == 12000
    assert first["product"]["name"] == "극세사 수건 40×80 그레이" and type(first["quantity"]) is int
    assert type(body["version"]) is int


def test_detail_lines_follow_position_not_sku_or_id(browser, seeded):
    order = make_order(ORG_A_ID, [(MUG, 1), (TWL, 1)])
    # 입력 순서를 뒤집는다(수정으로 순서만 바뀐 상황).
    for line in order.lines.all():
        line.position = 3 - line.position
        line.save(update_fields=["position"])
    sign_in(browser, "admin-a")
    body = browser.get(f"{BASE_A}orders/{order.id}/").json()
    assert [l["product"]["sku"] for l in body["lines"]] == [TWL, MUG]
    summary = results(browser.get(BASE_A + "orders/"))[0]
    assert summary["first_product_name"] == "극세사 수건 40×80 그레이"


def test_detail_confirmed_and_shipped_times(browser, seeded):
    confirmed = make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED", created_at=minutes(0))
    shipped = make_order(ORG_A_ID, [(TWL, 1)], status="SHIPPED", created_at=minutes(0))
    sign_in(browser, "admin-a")
    body = browser.get(f"{BASE_A}orders/{confirmed.id}/").json()
    assert body["confirmed_at"] == "2026-12-02T09:10:00Z" and body["shipped_at"] is None
    body = browser.get(f"{BASE_A}orders/{shipped.id}/").json()
    assert body["confirmed_at"] == "2026-12-02T09:10:00Z" and body["shipped_at"] == "2026-12-02T09:20:00Z"
    assert "shipped_by" not in body and "shipped_by_user" not in body


def test_detail_not_found_cases(browser, seeded):
    order_b = make_order(ORG_B_ID, [("TWL-4080-GY", 1)])
    sign_in(browser, "admin-a")
    problems = []
    for order_id in (uuid.uuid4(), order_b.id, "not-a-uuid", "12345", str(uuid.uuid4()).replace("-", "")):
        response = browser.get(f"{BASE_A}orders/{order_id}/")
        problems.append(assert_problem(response, 404, "NOT_FOUND"))
        assert str(order_b.order_no) not in response.content.decode()
    for problem in problems:
        problem.pop("request_id")
    assert all(problem == problems[0] for problem in problems)


def test_detail_accepts_uppercase_uuid(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)])
    sign_in(browser, "admin-a")
    assert browser.get(f"{BASE_A}orders/{str(order.id).upper()}/").status_code == 200


def test_detail_query_count_is_constant(browser, seeded):
    sign_in(browser, "admin-a")
    small = make_order(ORG_A_ID, [(TWL, 1)])
    large = make_order(ORG_A_ID, [(TWL, 1), (MUG, 2), (PLW, 3), (BSK, 4), (PLT, 5)])
    count_small = query_count(browser, f"{BASE_A}orders/{small.id}/")
    # 세션, 사용자, 멤버십, 주문, 품목과 상품, 출고 건(출고한 적이 없으면 출고 품목은 읽지 않는다), 반품 건(반품한 적이 없으면 반품 품목은 읽지 않는다)
    assert query_count(browser, f"{BASE_A}orders/{large.id}/") == count_small == 7


def test_detail_query_count_is_constant_with_shipments(browser, seeded):
    """2.0 I-3(E2-29): 출고 건과 출고 품목은 미리 읽어 출고 건 수와 품목 수에 쿼리 수가 묶이지 않는다."""
    from sales.models import Shipment, ShipmentLine

    for sku in (TWL, MUG, PLW, BSK, PLT):
        receive_direct(sku, 20)
    sign_in(browser, "admin-a")
    small = make_order(ORG_A_ID, [(TWL, 1)], status="SHIPPED", version=3)
    large = make_order(ORG_A_ID, [(TWL, 1), (MUG, 2), (PLW, 3), (BSK, 4), (PLT, 5)], status="SHIPPED", version=3)
    count_small = query_count(browser, f"{BASE_A}orders/{small.id}/")
    # 같은 주문에 출고 건을 더 붙여도(부분 출고가 생기는 2.0 이후의 모양) 쿼리 수는 같다.
    first = Shipment.objects.get(order=large)
    for number in range(2, 5):
        extra = Shipment.objects.create(
            org_id=ORG_A_ID, shipment_no=f"SH-2026-9000{number:02d}", order=large, shipped_at=first.shipped_at,
            shipped_by_user=first.shipped_by_user,
        )
        for line in large.lines.all():
            ShipmentLine.objects.create(org_id=ORG_A_ID, shipment=extra, order_line=line, quantity=1)
    assert query_count(browser, f"{BASE_A}orders/{large.id}/") == count_small == 8  # 위 7개에 출고 품목
    assert len(browser.get(f"{BASE_A}orders/{large.id}/").json()["shipments"]) == 4


# ---------- stock-movements: 주문 출처 ----------


def movements(browser, **params):
    response = browser.get(BASE_A + "stock-movements/", params)
    assert response.status_code == 200
    return response.json()["results"]


def test_movements_order_id_returns_order_rows_with_source(browser, seeded):
    confirmed = make_order(ORG_A_ID, [(TWL, 3), (MUG, 2)], status="CONFIRMED", order_no="SO-C")
    shipped = make_order(ORG_A_ID, [(PLW, 4)], status="SHIPPED", order_no="SO-S")
    sign_in(browser, "sales-a")
    rows = movements(browser, order_id=str(confirmed.id))
    assert len(rows) == 2 and {row["type"] for row in rows} == {"RESERVE"}
    line_ids = {str(line.id) for line in confirmed.lines.all()}
    for row in rows:
        assert row["source"] == {
            "type": "SALES_ORDER",
            "order_id": str(confirmed.id),
            "order_line_id": row["source"]["order_line_id"],
            "order_no": "SO-C",
        }
        assert row["source"]["order_line_id"] in line_ids
        assert (row["on_hand_delta"], row["reserved_delta"]) in {(0, 3), (0, 2)}
    rows = movements(browser, order_id=str(shipped.id))
    assert {row["type"] for row in rows} == {"SHIP", "RESERVE"}
    assert len(rows) == 2 and all(row["source"]["order_no"] == "SO-S" for row in rows)
    ship = next(row for row in rows if row["type"] == "SHIP")
    assert (ship["on_hand_delta"], ship["reserved_delta"]) == (-4, -4)
    assert all(isinstance(value, str) for row in rows for value in row["source"].values())


def test_movements_order_id_ordering_is_occurred_at_desc_then_id_desc(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 1), (MUG, 1), (PLW, 1)], status="SHIPPED")
    StockMovement.objects.update(occurred_at=minutes(30))  # 모두 같은 시각: id 내림차순
    sign_in(browser, "admin-a")
    ids = [row["id"] for row in movements(browser, order_id=str(order.id))]
    assert ids == sorted(ids, reverse=True) and len(ids) == 6
    StockMovement.objects.filter(type="SHIP", order_line__product__sku=TWL).update(occurred_at=minutes(99))
    assert movements(browser, order_id=str(order.id))[0]["type"] == "SHIP"


def test_movements_order_id_intersects_with_product_id(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 3), (MUG, 2)], status="CONFIRMED")
    other = make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")
    sign_in(browser, "admin-a")
    from test_read_api import product_of

    rows = movements(browser, order_id=str(order.id), product_id=str(product_of(ORG_A_ID, TWL).id))
    assert len(rows) == 1 and rows[0]["product"]["sku"] == TWL and rows[0]["source"]["order_id"] == str(order.id)
    # product_id만 걸면 다른 주문의 행도 나온다. order_id를 더하면 그 주문의 행만 남는다.
    assert len(movements(browser, product_id=str(product_of(ORG_A_ID, TWL).id))) == 2
    assert {row["source"]["order_id"] for row in movements(browser, product_id=str(product_of(ORG_A_ID, TWL).id))} == {
        str(order.id),
        str(other.id),
    }
    assert all(row["source"]["order_id"] == str(order.id) for row in movements(browser, order_id=str(order.id)))


def test_movements_order_id_other_organization_and_unknown_are_not_found(browser, seeded):
    order_b = make_order(ORG_B_ID, [("TWL-4080-GY", 1)], status="CONFIRMED", order_no="SO-FOREIGN")
    sign_in(browser, "admin-a")
    problems = []
    for order_id in (order_b.id, uuid.uuid4()):
        response = browser.get(BASE_A + "stock-movements/", {"order_id": str(order_id)})
        problems.append(assert_problem(response, 404, "NOT_FOUND"))
        assert "SO-FOREIGN" not in response.content.decode()
    for problem in problems:
        problem.pop("request_id")
    assert problems[0] == problems[1]


@pytest.mark.parametrize("value", ["not-uuid", "", "12345", "a" * 32])
def test_movements_order_id_bad_format_is_400(browser, seeded, value):
    sign_in(browser, "admin-a")
    problem = assert_problem(browser.get(BASE_A + "stock-movements/", {"order_id": value}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/order_id"]


def test_movements_order_and_receipt_together_is_400_with_both_fields(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")
    receipt, _ = make_receipt(ORG_A_ID, TWL, "admin-a")
    sign_in(browser, "admin-a")
    problem = assert_problem(
        browser.get(BASE_A + "stock-movements/", {"order_id": str(order.id), "receipt_id": str(receipt.id)}),
        400,
        "INVALID_INPUT",
    )
    assert [error["field"] for error in problem["errors"]] == ["/order_id", "/receipt_id"]
    # 형식 오류가 먼저다. 둘 다 없는 ID여도 두 필드 오류가 404보다 먼저다.
    problem = assert_problem(
        browser.get(BASE_A + "stock-movements/", {"order_id": "x", "receipt_id": str(receipt.id)}), 400, "INVALID_INPUT"
    )
    assert [error["field"] for error in problem["errors"]] == ["/order_id"]
    problem = assert_problem(
        browser.get(BASE_A + "stock-movements/", {"order_id": str(uuid.uuid4()), "receipt_id": str(uuid.uuid4())}),
        400,
        "INVALID_INPUT",
    )
    assert [error["field"] for error in problem["errors"]] == ["/order_id", "/receipt_id"]


def test_movements_draft_order_has_no_rows(browser, seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)])
    sign_in(browser, "admin-a")
    body = browser.get(BASE_A + "stock-movements/", {"order_id": str(order.id)}).json()
    assert body == {"count": 0, "next_cursor": None, "previous_cursor": None, "results": []}


def test_receipt_rows_keep_receipt_source_next_to_order_rows(browser, seeded):
    receipt, movement = make_receipt(ORG_A_ID, TWL, "admin-a")
    order = make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")
    sign_in(browser, "admin-a")
    rows = {row["id"]: row for row in movements(browser)}
    assert rows[str(movement.id)]["source"] == {"type": "RECEIPT", "receipt_id": str(receipt.id), "receipt_no": receipt.receipt_no}
    reserve = next(row for row in rows.values() if row["type"] == "RESERVE")
    assert reserve["source"]["type"] == "SALES_ORDER" and reserve["source"]["order_id"] == str(order.id)
    # 입고 필터는 주문 행을 섞지 않는다.
    only = movements(browser, receipt_id=str(receipt.id))
    assert [row["id"] for row in only] == [str(movement.id)]


def test_movements_order_filter_query_count_is_constant(browser, seeded):
    sign_in(browser, "admin-a")
    one = make_order(ORG_A_ID, [(TWL, 1)], status="CONFIRMED")
    many = make_order(ORG_A_ID, [(TWL, 1), (MUG, 1), (PLW, 1), (BSK, 1), (PLT, 1)], status="SHIPPED")
    count_one = query_count(browser, BASE_A + "stock-movements/", {"order_id": str(one.id)})
    assert query_count(browser, BASE_A + "stock-movements/", {"order_id": str(many.id)}) == count_one
    assert query_count(browser, BASE_A + "stock-movements/", {"page_size": 100}) == count_one - 1  # 존재 확인이 빠진다
    assert count_one == 7  # 세션, 사용자, 멤버십, 주문 확인, 건수, 쪽의 키, 쪽의 행(상품, 행위자, 품목, 주문은 JOIN)
