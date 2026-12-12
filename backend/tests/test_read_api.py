"""T2 조회 API 검증: products, stock-balances, stock-movements.

가상 시드(seed_demo)의 조직 a(상품 6개)와 조직 b(상품 3개) 위에 잔고와 원장 행을 직접 만들어 확인한다.
"""

import datetime
import re
import uuid

import pytest
from django.utils import timezone
from rest_framework import serializers

from catalog.models import Product
from config.serializer_fields import UtcDateTimeField
from inventory.models import MovementType, Receipt, StockBalance, StockMovement
from organizations.models import Membership, User
from order_helpers import direct_receipt_no, make_order

# 이 모듈의 fixture와 보조 함수는 인증 테스트와 같은 것을 쓴다.
from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    fast_password_hashing,
    login,
    seeded,
)

pytestmark = pytest.mark.django_db

BASE_A = f"/api/v1/organizations/{ORG_A_ID}/"
BASE_B = f"/api/v1/organizations/{ORG_B_ID}/"
LISTS = ("products/", "stock-balances/", "stock-movements/")
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")
T0 = datetime.datetime(2026, 12, 1, 9, 0, 0, tzinfo=datetime.timezone.utc)


def sign_in(browser, username):
    assert login(browser, username).status_code == 200
    return browser


def product_of(org_id, sku):
    return Product.objects.get(org_id=org_id, sku=sku)


def set_balance(org_id, sku, on_hand, reserved=0):
    product = product_of(org_id, sku)
    StockBalance.objects.filter(org_id=org_id, product=product).update(on_hand=on_hand, reserved=reserved)
    return product


def make_receipt(org_id, sku, username, quantity=5, at=T0, movement_id=None):
    """입고 한 건과 그 RECEIPT 원장 행을 만든다."""
    product = product_of(org_id, sku)
    user = User.objects.get(username=username)
    receipt = Receipt.objects.create(
        org_id=org_id,
        receipt_no=direct_receipt_no(org_id, at),
        product=product,
        quantity=quantity,
        received_by_user=user,
        received_at=at,
    )
    movement = StockMovement.objects.create(
        id=movement_id or uuid.uuid4(),
        org_id=org_id,
        product=product,
        type=MovementType.RECEIPT,
        on_hand_delta=quantity,
        reserved_delta=0,
        actor_user=user,
        occurred_at=at,
        receipt=receipt,
    )
    return receipt, movement


# ---------- 접근: 역할, 로그인, 조직 ----------


@pytest.mark.parametrize("username", ["admin-a", "sales-a", "warehouse-a"])
@pytest.mark.parametrize("path", LISTS)
def test_all_three_roles_can_read_each_list(browser, seeded, username, path):
    sign_in(browser, username)
    response = browser.get(BASE_A + path)
    assert response.status_code == 200
    expected = {"count", "next_cursor", "previous_cursor", "results"} | ({"as_of"} if path == "stock-balances/" else set())
    assert set(response.json()) == expected


@pytest.mark.parametrize("path", LISTS)
def test_anonymous_request_is_auth_required(browser, seeded, path):
    assert_problem(browser.get(BASE_A + path), 403, "AUTH_REQUIRED")


@pytest.mark.parametrize("path", LISTS)
def test_non_member_gets_empty_not_found_without_organization_details(browser, seeded, evidence, path):
    sign_in(browser, "admin-b")
    response = browser.get(BASE_A + path)
    problem = assert_problem(response, 404, "NOT_FOUND")
    assert set(problem) == {"type", "title", "status", "detail", "code", "request_id", "recovery"}
    body = response.content.decode()
    assert ORG_A_ID not in body and "새봄유통" not in body
    unknown = browser.get(f"/api/v1/organizations/{uuid.uuid4()}/{path}")
    assert unknown.status_code == 404
    evidence("A5", f"다른 조직의 {path} 조회는 정보 없는 404다", "404 NOT_FOUND", f"{response.status_code} {problem['code']}")


@pytest.mark.parametrize("path", LISTS)
def test_malformed_organization_id_is_not_found(browser, seeded, path):
    sign_in(browser, "admin-a")
    assert_problem(browser.get(f"/api/v1/organizations/not-a-uuid/{path}"), 404, "NOT_FOUND")


@pytest.mark.parametrize("path", LISTS)
def test_inactive_membership_is_forbidden_with_its_own_code(browser, seeded, path):
    sign_in(browser, "warehouse-a")
    Membership.objects.filter(org_id=ORG_A_ID, user__username="warehouse-a").update(is_active=False)
    assert_problem(browser.get(BASE_A + path), 403, "MEMBERSHIP_INACTIVE")


def test_multi_membership_user_sees_only_the_requested_organization(browser, seeded):
    sign_in(browser, "multi")
    skus_a = [row["sku"] for row in browser.get(BASE_A + "products/").json()["results"]]
    skus_b = [row["sku"] for row in browser.get(BASE_B + "products/").json()["results"]]
    assert "RUG-120-NV" in skus_a and "CUP-200-WH" not in skus_a
    assert "CUP-200-WH" in skus_b and "RUG-120-NV" not in skus_b


def test_lists_accept_only_get(browser, seeded):
    sign_in(browser, "admin-a")
    for path in LISTS:
        assert_problem(browser.post(BASE_A + path, {}, content_type="application/json"), 403, "CSRF_FAILED")


# ---------- products ----------


def test_products_list_has_exact_fields_and_sorted_order(browser, seeded):
    sign_in(browser, "sales-a")
    data = browser.get(BASE_A + "products/").json()
    assert data["count"] == 6 and data["next_cursor"] is None and data["previous_cursor"] is None
    assert [row["sku"] for row in data["results"]] == [
        "BSK-RTN-M",
        "MUG-350-CR",
        "PLT-26-WH",
        "PLW-5070-BG",
        "RUG-120-NV",
        "TWL-4080-GY",
    ]
    first = data["results"][0]
    # 1.0 기능 2(상품 화면): 사용 여부, 이력 여부, 등록 시각이 더해졌다.
    assert set(first) == {"id", "sku", "name", "is_active", "has_history", "created_at", "default_price", "default_cost", "safety_stock"}
    assert first["is_active"] is True and first["has_history"] is False
    assert first["id"] == str(product_of(ORG_A_ID, "BSK-RTN-M").id)
    assert first["name"] == "라탄 수납 바구니 중형"


@pytest.mark.parametrize("raw", ["PL", "pl", " p l ", "\tpL\n"])
def test_products_sku_prefix_is_normalized(browser, seeded, raw):
    sign_in(browser, "admin-a")
    data = browser.get(BASE_A + "products/", {"sku": raw}).json()
    assert [row["sku"] for row in data["results"]] == ["PLT-26-WH", "PLW-5070-BG"]
    assert data["count"] == 2


def test_products_sku_filter_is_prefix_not_substring_and_escapes_wildcards(browser, seeded):
    sign_in(browser, "admin-a")
    assert browser.get(BASE_A + "products/", {"sku": "RTN"}).json()["count"] == 0
    assert browser.get(BASE_A + "products/", {"sku": "%"}).json()["count"] == 0
    assert browser.get(BASE_A + "products/", {"sku": "_"}).json()["count"] == 0
    assert browser.get(BASE_A + "products/", {"sku": "MUG-350-CR"}).json()["count"] == 1


@pytest.mark.parametrize("raw", ["", "   "])
def test_products_blank_sku_means_no_filter(browser, seeded, raw):
    sign_in(browser, "admin-a")
    assert browser.get(BASE_A + "products/", {"sku": raw}).json()["count"] == 6


def test_products_empty_result_is_200(browser, seeded):
    sign_in(browser, "admin-a")
    response = browser.get(BASE_A + "products/", {"sku": "ZZZ"})
    assert response.status_code == 200
    assert response.json() == {"count": 0, "next_cursor": None, "previous_cursor": None, "results": []}


def test_products_cursor_pages_follow_the_contract(browser, seeded):
    sign_in(browser, "admin-a")
    first = browser.get(BASE_A + "products/", {"page_size": 4}).json()
    second = browser.get(BASE_A + "products/", {"page_size": 4, "cursor": first["next_cursor"]}).json()
    assert first["count"] == second["count"] == 6
    assert len(first["results"]) == 4 and len(second["results"]) == 2
    assert first["previous_cursor"] is None and second["next_cursor"] is None
    assert not {row["id"] for row in first["results"]} & {row["id"] for row in second["results"]}
    # 되돌아가면 첫 쪽과 같고, 거기서 앞은 없다.
    back = browser.get(BASE_A + "products/", {"page_size": 4, "cursor": second["previous_cursor"]}).json()
    assert back["results"] == first["results"] and back["previous_cursor"] is None
    # 이어 읽기의 쪽 크기를 바꿔도 위치는 같다.
    resized = browser.get(BASE_A + "products/", {"page_size": 1, "cursor": first["next_cursor"]}).json()
    assert resized["results"] == second["results"][:1]
    for query in ({"page": 1}, {"page_size": 0}, {"page_size": 101}, {"page_size": "-1"}, {"cursor": "x"}):
        problem = assert_problem(browser.get(BASE_A + "products/", query), 400, "INVALID_INPUT")
        assert problem["errors"][0]["field"] in ("/page", "/page_size", "/cursor")


def test_products_do_not_mix_organizations(browser, seeded, evidence):
    sign_in(browser, "admin-a")
    data = browser.get(BASE_A + "products/").json()
    ids_b = {str(p.id) for p in Product.objects.filter(org_id=ORG_B_ID)}
    leaked = [row for row in data["results"] if row["id"] in ids_b]
    assert data["count"] == 6 and not leaked
    evidence("A5", "상품 목록과 건수에 다른 조직 상품이 섞이지 않는다", "다른 조직 행 0건", f"다른 조직 행 {len(leaked)}건")
    sign_in(browser, "admin-b")
    data_b = browser.get(BASE_B + "products/").json()
    assert data_b["count"] == 3
    assert {row["sku"] for row in data_b["results"]} == {"TWL-4080-GY", "CUP-200-WH", "MAT-6090-GR"}


# ---------- stock-balances ----------


def test_balances_have_exact_fields_available_and_utc_z_time(browser, seeded):
    set_balance(ORG_A_ID, "MUG-350-CR", on_hand=10, reserved=3)
    sign_in(browser, "warehouse-a")
    data = browser.get(BASE_A + "stock-balances/", {"sku": "MUG"}).json()
    assert data["count"] == 1
    row = data["results"][0]
    assert set(row) == {"product", "on_hand", "reserved", "available", "updated_at", "is_active", "default_price", "default_cost", "safety_stock", "is_low_stock"}
    # 1.0 기능 7: SKU 선택 모달이 주문 초안의 단가를 채우는 기본 판매가(seed_demo가 채운다).
    assert row["default_price"] == 7500
    # 입고 화면이 SKU를 고르면 매입 단가를 채우는 기본 매입가(seed_demo가 채운다).
    assert row["default_cost"] == 4700
    assert row["product"] == {
        "id": str(product_of(ORG_A_ID, "MUG-350-CR").id),
        "sku": "MUG-350-CR",
        "name": "스톤웨어 머그 350ml 크림",
    }
    assert (row["on_hand"], row["reserved"], row["available"]) == (10, 3, 7)
    assert all(type(row[key]) is int for key in ("on_hand", "reserved", "available"))
    assert ISO_Z.match(row["updated_at"])


def test_balances_seeded_zero_rows_and_sort_by_sku(browser, seeded):
    sign_in(browser, "admin-a")
    data = browser.get(BASE_A + "stock-balances/").json()
    assert data["count"] == 6
    assert [row["product"]["sku"] for row in data["results"]] == sorted(row["product"]["sku"] for row in data["results"])
    assert all(row["available"] == 0 for row in data["results"])


def test_balances_stock_state_filter(browser, seeded):
    set_balance(ORG_A_ID, "BSK-RTN-M", on_hand=5, reserved=5)  # 가용 0
    set_balance(ORG_A_ID, "MUG-350-CR", on_hand=5, reserved=4)  # 가용 1
    set_balance(ORG_A_ID, "RUG-120-NV", on_hand=9, reserved=0)  # 가용 9
    sign_in(browser, "sales-a")
    available = browser.get(BASE_A + "stock-balances/", {"stock_state": "AVAILABLE"}).json()
    out = browser.get(BASE_A + "stock-balances/", {"stock_state": "OUT_OF_STOCK"}).json()
    assert [row["product"]["sku"] for row in available["results"]] == ["MUG-350-CR", "RUG-120-NV"]
    assert available["count"] == 2
    assert [row["product"]["sku"] for row in out["results"]] == [
        "BSK-RTN-M",
        "PLT-26-WH",
        "PLW-5070-BG",
        "TWL-4080-GY",
    ]
    assert out["count"] == 4
    assert all(row["available"] == 0 for row in out["results"])
    combined = browser.get(BASE_A + "stock-balances/", {"stock_state": "OUT_OF_STOCK", "sku": "pl"}).json()
    assert [row["product"]["sku"] for row in combined["results"]] == ["PLT-26-WH", "PLW-5070-BG"]


@pytest.mark.parametrize("value", ["available", "IN_STOCK", "", "AVAILABLE,OUT_OF_STOCK"])
def test_balances_unknown_stock_state_is_invalid_input(browser, seeded, value):
    sign_in(browser, "admin-a")
    problem = assert_problem(browser.get(BASE_A + "stock-balances/", {"stock_state": value}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/stock_state"]
    assert not value or value not in str(problem)


def test_balances_empty_result_and_pagination(browser, seeded):
    set_balance(ORG_A_ID, "MUG-350-CR", on_hand=1)
    sign_in(browser, "admin-a")
    empty = browser.get(BASE_A + "stock-balances/", {"sku": "ZZZ"})
    assert empty.status_code == 200
    body = empty.json()
    assert body.pop("as_of")
    assert body == {"count": 0, "next_cursor": None, "previous_cursor": None, "results": []}
    first = browser.get(BASE_A + "stock-balances/", {"page_size": 5}).json()
    paged = browser.get(BASE_A + "stock-balances/", {"page_size": 5, "cursor": first["next_cursor"]}).json()
    assert paged["count"] == 6 and len(paged["results"]) == 1 and paged["next_cursor"] is None
    assert paged["previous_cursor"]
    assert_problem(browser.get(BASE_A + "stock-balances/", {"page": 7}), 400, "INVALID_INPUT")
    assert_problem(browser.get(BASE_A + "stock-balances/", {"page_size": 101}), 400, "INVALID_INPUT")


def test_balances_do_not_mix_organizations(browser, seeded, evidence):
    set_balance(ORG_A_ID, "TWL-4080-GY", on_hand=4)
    set_balance(ORG_B_ID, "TWL-4080-GY", on_hand=900)  # 같은 SKU, 다른 조직
    set_balance(ORG_B_ID, "CUP-200-WH", on_hand=77)
    sign_in(browser, "admin-a")
    data = browser.get(BASE_A + "stock-balances/").json()
    available = browser.get(BASE_A + "stock-balances/", {"stock_state": "AVAILABLE"}).json()
    leaked = [row for row in data["results"] if row["on_hand"] in (900, 77) or row["product"]["sku"] == "CUP-200-WH"]
    assert data["count"] == 6 and not leaked
    assert available["count"] == 1 and available["results"][0]["on_hand"] == 4
    evidence("A5", "재고 잔고 목록과 건수에 다른 조직 행이 섞이지 않는다", "다른 조직 행 0건", f"다른 조직 행 {len(leaked)}건")
    sign_in(browser, "admin-b")
    assert browser.get(BASE_B + "stock-balances/").json()["count"] == 3


def test_balances_query_count_does_not_grow_with_page_size(browser, seeded, django_assert_num_queries):
    for sku in ("BSK-RTN-M", "MUG-350-CR", "PLT-26-WH", "PLW-5070-BG", "RUG-120-NV", "TWL-4080-GY"):
        set_balance(ORG_A_ID, sku, on_hand=3, reserved=1)
    sign_in(browser, "admin-a")
    with django_assert_num_queries(6):  # 세션, 사용자, 멤버십, 건수, 쪽의 키, 쪽의 행
        one = browser.get(BASE_A + "stock-balances/", {"page_size": 1})
    with django_assert_num_queries(6):
        many = browser.get(BASE_A + "stock-balances/", {"page_size": 100})
    assert len(one.json()["results"]) == 1 and len(many.json()["results"]) == 6


def test_balances_response_has_as_of_server_time(browser, seeded):
    sign_in(browser, "sales-a")
    before = timezone.now()
    data = browser.get(BASE_A + "stock-balances/", {"page_size": 8}).json()
    after = timezone.now()
    assert list(data) == ["count", "next_cursor", "previous_cursor", "as_of", "results"]
    assert ISO_Z.match(data["as_of"])
    as_of = datetime.datetime.fromisoformat(data["as_of"].replace("Z", "+00:00"))
    assert before <= as_of <= after
    # 빈 결과에도 as_of가 있다.
    empty = browser.get(BASE_A + "stock-balances/", {"q": "ZZZ-NONE"}).json()
    assert empty["results"] == [] and ISO_Z.match(empty["as_of"])
    # 다른 목록의 모양은 그대로다.
    assert "as_of" not in browser.get(BASE_A + "products/").json()


def test_balances_q_matches_sku_prefix_or_name_substring_case_insensitively(browser, seeded):
    sign_in(browser, "sales-a")

    def skus(**query):
        return [row["product"]["sku"] for row in browser.get(BASE_A + "stock-balances/", query).json()["results"]]

    # SKU 접두(대소문자 무시).
    assert skus(q="pl") == ["PLT-26-WH", "PLW-5070-BG"]
    assert skus(q=" Mug-350 ") == ["MUG-350-CR"]
    # SKU 가운데 조각은 SKU 쪽에서는 맞지 않는다. 이름에도 없으면 빈 결과다.
    assert skus(q="350-CR") == []
    # 이름 부분 일치. 한글과 공백이 든 검색어도 된다.
    assert skus(q="머그") == ["MUG-350-CR"]
    assert skus(q="라탄 수납") == ["BSK-RTN-M"]
    # 두 쪽이 모두 맞아도 행은 한 번만 나온다.
    Product.objects.filter(org_id=ORG_A_ID, sku="MUG-350-CR").update(name="MUG 머그")
    assert skus(q="mug") == ["MUG-350-CR"]
    # LIKE 와일드카드는 글자 그대로다.
    assert skus(q="%") == [] and skus(q="_") == []
    # 기존 sku 접두와 함께 쓰면 교집합이다.
    assert skus(q="머그", sku="PL") == []
    assert skus(q="머그", sku="mug") == ["MUG-350-CR"]
    # 빈 q는 보내지 않은 것과 같다.
    assert len(skus(q="   ")) == 6


def test_balances_q_with_stock_state_and_cursor_pages(browser, seeded):
    set_balance(ORG_A_ID, "PLT-26-WH", on_hand=4)
    set_balance(ORG_A_ID, "PLW-5070-BG", on_hand=2, reserved=2)
    set_balance(ORG_A_ID, "RUG-120-NV", on_hand=9)
    sign_in(browser, "admin-a")
    path = BASE_A + "stock-balances/"
    out = browser.get(path, {"q": "pl", "stock_state": "OUT_OF_STOCK"}).json()
    assert [row["product"]["sku"] for row in out["results"]] == ["PLW-5070-BG"] and out["count"] == 1
    available = browser.get(path, {"q": "pl", "stock_state": "AVAILABLE"}).json()
    assert [row["product"]["sku"] for row in available["results"]] == ["PLT-26-WH"]
    assert all(row["available"] >= 1 for row in available["results"])
    # 필터가 걸린 목록도 count는 필터 결과이고 cursor로 이어 읽는다.
    first = browser.get(path, {"stock_state": "OUT_OF_STOCK", "page_size": 2}).json()
    second = browser.get(path, {"stock_state": "OUT_OF_STOCK", "page_size": 2, "cursor": first["next_cursor"]}).json()
    assert first["count"] == second["count"] == 4
    assert len(first["results"]) == 2 and len(second["results"]) == 2
    assert not {row["product"]["id"] for row in first["results"]} & {row["product"]["id"] for row in second["results"]}


def test_balances_q_does_not_mix_organizations(browser, seeded):
    sign_in(browser, "admin-a")
    assert browser.get(BASE_A + "stock-balances/", {"q": "CUP"}).json()["count"] == 0
    sign_in(browser, "admin-b")
    assert browser.get(BASE_B + "stock-balances/", {"q": "CUP"}).json()["count"] == 1


def test_balances_q_too_long_or_nul_is_invalid_input(browser, seeded):
    sign_in(browser, "admin-a")
    for value in ("가" * 201, "a\x00b"):
        problem = assert_problem(browser.get(BASE_A + "stock-balances/", {"q": value}), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["/q"]
    assert browser.get(BASE_A + "stock-balances/", {"q": "가" * 200}).status_code == 200


@pytest.mark.parametrize("path", ["products/", "stock-balances/"])
def test_sku_prefix_too_long_or_nul_is_invalid_input(browser, seeded, path):
    sign_in(browser, "admin-a")
    for value in ("A" * 201, "a\x00b"):
        problem = assert_problem(browser.get(BASE_A + path, {"sku": value}), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["/sku"]
    assert browser.get(BASE_A + path, {"sku": "A" * 200}).status_code == 200


def test_balances_q_and_state_query_count_is_constant(browser, seeded, django_assert_num_queries):
    for sku in ("BSK-RTN-M", "MUG-350-CR", "PLT-26-WH", "PLW-5070-BG", "RUG-120-NV", "TWL-4080-GY"):
        set_balance(ORG_A_ID, sku, on_hand=3, reserved=1)
    sign_in(browser, "admin-a")
    query = {"q": "머그", "stock_state": "AVAILABLE"}
    with django_assert_num_queries(6):  # 세션, 사용자, 멤버십, 건수, 쪽의 키, 쪽의 행
        one = browser.get(BASE_A + "stock-balances/", {**query, "page_size": 8})
    with django_assert_num_queries(6):
        many = browser.get(BASE_A + "stock-balances/", {"q": "pl", "stock_state": "AVAILABLE", "page_size": 100})
    assert len(one.json()["results"]) == 1 and len(many.json()["results"]) == 2


# ---------- stock-movements ----------


def test_movement_row_fields_receipt_source_and_actor(browser, seeded):
    User.objects.filter(username="warehouse-a").update(first_name="가상", last_name="창고")
    User.objects.filter(username="admin-a").update(first_name="", last_name="")
    receipt, movement = make_receipt(ORG_A_ID, "MUG-350-CR", "warehouse-a", quantity=12)
    make_receipt(ORG_A_ID, "RUG-120-NV", "admin-a", quantity=3, at=T0 + datetime.timedelta(hours=1))
    sign_in(browser, "sales-a")
    data = browser.get(BASE_A + "stock-movements/").json()
    assert data["count"] == 2
    row = next(item for item in data["results"] if item["id"] == str(movement.id))
    assert set(row) == {
        "id",
        "product",
        "type",
        "on_hand_delta",
        "reserved_delta",
        "actor",
        "occurred_at",
        "source",
    }
    assert row["product"] == {
        "id": str(movement.product_id),
        "sku": "MUG-350-CR",
        "name": "스톤웨어 머그 350ml 크림",
    }
    assert (row["type"], row["on_hand_delta"], row["reserved_delta"]) == ("RECEIPT", 12, 0)
    assert row["actor"] == {"user_id": str(User.objects.get(username="warehouse-a").id), "display_name": "가상 창고"}
    assert row["occurred_at"] == "2026-12-01T09:00:00Z"
    assert row["source"] == {"type": "RECEIPT", "receipt_id": str(receipt.id), "receipt_no": receipt.receipt_no}
    other = next(item for item in data["results"] if item["id"] != str(movement.id))
    assert other["actor"]["display_name"] == "admin-a"  # R8: 이름이 비면 username


def test_movements_order_is_occurred_at_desc_then_id_desc(browser, seeded):
    ids = sorted(uuid.uuid4() for _ in range(3))
    # 같은 시각 두 건(ID로 정렬)과 더 이른 한 건, 더 늦은 한 건.
    make_receipt(ORG_A_ID, "BSK-RTN-M", "admin-a", at=T0, movement_id=ids[0])
    make_receipt(ORG_A_ID, "MUG-350-CR", "admin-a", at=T0, movement_id=ids[2])
    make_receipt(ORG_A_ID, "PLT-26-WH", "admin-a", at=T0 - datetime.timedelta(days=1), movement_id=ids[1])
    _, latest = make_receipt(ORG_A_ID, "RUG-120-NV", "admin-a", at=T0 + datetime.timedelta(days=1))
    sign_in(browser, "admin-a")
    data = browser.get(BASE_A + "stock-movements/").json()
    assert [row["id"] for row in data["results"]] == [str(latest.id), str(ids[2]), str(ids[0]), str(ids[1])]
    # 쪽을 나눠도 같은 순서가 이어진다(같은 시각 두 건이 쪽 경계에 걸린다).
    first = browser.get(BASE_A + "stock-movements/", {"page_size": 3}).json()
    second = browser.get(BASE_A + "stock-movements/", {"page_size": 3, "cursor": first["next_cursor"]}).json()
    assert [row["id"] for row in first["results"] + second["results"]] == [row["id"] for row in data["results"]]


def test_movements_filter_by_product_and_receipt_intersect(browser, seeded):
    receipt_mug, move_mug = make_receipt(ORG_A_ID, "MUG-350-CR", "admin-a")
    receipt_rug, move_rug = make_receipt(ORG_A_ID, "RUG-120-NV", "admin-a", at=T0 + datetime.timedelta(hours=1))
    sign_in(browser, "admin-a")
    url = BASE_A + "stock-movements/"
    mug_id, rug_id = str(move_mug.product_id), str(move_rug.product_id)

    by_product = browser.get(url, {"product_id": mug_id}).json()
    assert [row["id"] for row in by_product["results"]] == [str(move_mug.id)] and by_product["count"] == 1
    by_receipt = browser.get(url, {"receipt_id": str(receipt_rug.id)}).json()
    assert [row["id"] for row in by_receipt["results"]] == [str(move_rug.id)]
    both = browser.get(url, {"product_id": rug_id, "receipt_id": str(receipt_rug.id)}).json()
    assert both["count"] == 1
    # 교집합이 비면 200과 빈 결과다.
    mismatch = browser.get(url, {"product_id": mug_id, "receipt_id": str(receipt_rug.id)})
    assert mismatch.status_code == 200 and mismatch.json()["results"] == [] and mismatch.json()["count"] == 0
    # 존재하는 상품에 원장이 없으면 빈 결과다.
    no_rows = browser.get(url, {"product_id": str(product_of(ORG_A_ID, "PLT-26-WH").id)})
    assert no_rows.status_code == 200 and no_rows.json()["results"] == []
    # 대문자 UUID도 같은 UUID다.
    assert browser.get(url, {"product_id": mug_id.upper()}).json()["count"] == 1


def test_movements_empty_ledger_is_200(browser, seeded):
    sign_in(browser, "admin-a")
    response = browser.get(BASE_A + "stock-movements/")
    assert response.status_code == 200
    assert response.json() == {"count": 0, "next_cursor": None, "previous_cursor": None, "results": []}


@pytest.mark.parametrize(
    "value", ["", "abc", "11111111111141118111111111111111", "{11111111-1111-4111-8111-111111111111}", "1" * 40]
)
@pytest.mark.parametrize("name", ["product_id", "receipt_id"])
def test_movements_non_uuid_filter_is_invalid_input(browser, seeded, name, value):
    sign_in(browser, "admin-a")
    problem = assert_problem(browser.get(BASE_A + "stock-movements/", {name: value}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == [f"/{name}"]
    assert all(error["message"] for error in problem["errors"])


def test_movements_reports_every_malformed_filter_together(browser, seeded):
    sign_in(browser, "admin-a")
    problem = assert_problem(
        browser.get(BASE_A + "stock-movements/", {"product_id": "x", "receipt_id": "y"}), 400, "INVALID_INPUT"
    )
    assert [error["field"] for error in problem["errors"]] == ["/product_id", "/receipt_id"]


def test_movements_order_id_filter_behaviour(browser, seeded):
    """order_id: 형식 오류만 400, 현재 조직에 없는 주문은 404, 있는 주문은 200(R24)."""
    sign_in(browser, "admin-a")
    url = BASE_A + "stock-movements/"
    for value in ("not-uuid", ""):
        problem = assert_problem(browser.get(url, {"order_id": value}), 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["/order_id"]
    assert_problem(browser.get(url, {"order_id": str(uuid.uuid4())}), 404, "NOT_FOUND")
    order = make_order(ORG_A_ID, [("MUG-350-CR", 1)])
    response = browser.get(url, {"order_id": str(order.id)})
    assert response.status_code == 200 and response.json()["results"] == []


def test_movements_unknown_or_foreign_ids_are_not_found_without_details(browser, seeded, evidence):
    make_receipt(ORG_A_ID, "MUG-350-CR", "admin-a")
    receipt_b, _ = make_receipt(ORG_B_ID, "CUP-200-WH", "admin-b")
    foreign_product = str(product_of(ORG_B_ID, "CUP-200-WH").id)
    sign_in(browser, "admin-a")
    url = BASE_A + "stock-movements/"
    cases = [
        {"product_id": foreign_product},
        {"receipt_id": str(receipt_b.id)},
        {"product_id": str(uuid.uuid4())},
        {"receipt_id": str(uuid.uuid4())},
    ]
    problems = []
    for query in cases:
        response = browser.get(url, query)
        problems.append(assert_problem(response, 404, "NOT_FOUND"))
        assert set(problems[-1]) == {"type", "title", "status", "detail", "code", "request_id", "recovery"}
        body = response.content.decode()
        assert all(value not in body for value in query.values()) and "한빛유통" not in body
    # 없는 ID와 다른 조직 ID는 응답으로 구분되지 않는다.
    for problem in problems:
        problem.pop("request_id")
    assert all(problem == problems[0] for problem in problems)
    evidence("A5", "다른 조직의 product_id, receipt_id 필터는 정보 없는 404다", "404 NOT_FOUND x4", f"404 NOT_FOUND x{len(problems)}")


def test_movements_do_not_mix_organizations(browser, seeded, evidence):
    make_receipt(ORG_A_ID, "MUG-350-CR", "admin-a")
    make_receipt(ORG_B_ID, "TWL-4080-GY", "admin-b", quantity=100)
    make_receipt(ORG_B_ID, "CUP-200-WH", "admin-b", quantity=200)
    sign_in(browser, "admin-a")
    data = browser.get(BASE_A + "stock-movements/").json()
    leaked = [row for row in data["results"] if row["on_hand_delta"] in (100, 200)]
    assert data["count"] == 1 and not leaked
    evidence("A5", "원장 목록과 건수에 다른 조직 행이 섞이지 않는다", "다른 조직 행 0건", f"다른 조직 행 {len(leaked)}건")
    sign_in(browser, "admin-b")
    assert browser.get(BASE_B + "stock-movements/").json()["count"] == 2


def test_movements_pagination_and_page_errors(browser, seeded):
    for index, sku in enumerate(("BSK-RTN-M", "MUG-350-CR", "PLT-26-WH")):
        make_receipt(ORG_A_ID, sku, "admin-a", at=T0 + datetime.timedelta(minutes=index))
    sign_in(browser, "admin-a")
    url = BASE_A + "stock-movements/"
    first = browser.get(url, {"page_size": 2}).json()
    assert len(first["results"]) == 2
    second = browser.get(url, {"page_size": 2, "cursor": first["next_cursor"]}).json()
    assert len(second["results"]) == 1 and second["next_cursor"] is None and second["count"] == 3
    for query in ({"page": 0}, {"page_size": 101}, {"page": "a"}, {"cursor": "a"}):
        assert_problem(browser.get(url, query), 400, "INVALID_INPUT")


def test_movements_query_count_does_not_grow_with_page_size(browser, seeded, django_assert_num_queries):
    skus = ("BSK-RTN-M", "MUG-350-CR", "PLT-26-WH", "PLW-5070-BG", "RUG-120-NV", "TWL-4080-GY")
    for index, sku in enumerate(skus):
        make_receipt(ORG_A_ID, sku, ("admin-a", "warehouse-a")[index % 2], at=T0 + datetime.timedelta(minutes=index))
    sign_in(browser, "admin-a")
    with django_assert_num_queries(6):  # 세션, 사용자, 멤버십, 건수, 쪽의 키, 쪽의 행(상품과 행위자는 JOIN)
        one = browser.get(BASE_A + "stock-movements/", {"page_size": 1})
    with django_assert_num_queries(6):
        many = browser.get(BASE_A + "stock-movements/", {"page_size": 100})
    assert len(one.json()["results"]) == 1 and len(many.json()["results"]) == 6


def test_movements_filtered_query_count_is_constant(browser, seeded, django_assert_num_queries):
    receipt, movement = make_receipt(ORG_A_ID, "MUG-350-CR", "admin-a")
    for index, sku in enumerate(("BSK-RTN-M", "PLT-26-WH", "RUG-120-NV")):
        make_receipt(ORG_A_ID, sku, "warehouse-a", at=T0 + datetime.timedelta(minutes=index))
    sign_in(browser, "admin-a")
    query = {"product_id": str(movement.product_id), "receipt_id": str(receipt.id)}
    # 기본 6 + 상품 확인 1 + 입고 확인 1
    with django_assert_num_queries(8):
        response = browser.get(BASE_A + "stock-movements/", query)
    assert response.json()["count"] == 1


# ---------- 시각 형식 ----------


def test_utc_datetime_field_ignores_current_time_zone():
    class Probe(serializers.Serializer):
        at = UtcDateTimeField()

    seoul = datetime.timezone(datetime.timedelta(hours=9))
    value = datetime.datetime(2026, 12, 2, 18, 0, 0, tzinfo=seoul)
    with timezone.override("Asia/Seoul"):
        assert Probe({"at": value}).data["at"] == "2026-12-02T09:00:00Z"
    assert Probe({"at": value}).data["at"] == "2026-12-02T09:00:00Z"
