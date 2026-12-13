"""2.0 기능 3(이슈 #93) 안전재고와 재고 부족 알림 검증.

Product.safety_stock(0이면 알림 없음), 상품 등록·수정 API, 재고 목록의 safety_stock · is_low_stock · low_stock=1 필터,
대시보드 영역 low_stock(판매 가능 1 이상이고 안전재고 미만, 판매 불가와 겹치지 않음), 마이그레이션의 DB 기본값과 CHECK,
안전재고 기능 전에 저장된 상품 수정 키의 재생을 확인한다. 부족의 기준은 판매 가능(on_hand - reserved) < 안전재고다(3-A).
"""

import uuid

import pytest
from django.db import DataError, IntegrityError, connection, transaction

from catalog.models import Product
from idempotency.models import IdempotencyRecord
from idempotency.service import canonical_request_hash
from inventory.models import StockBalance
from organizations.models import Membership

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    fast_password_hashing,
    login,
    seeded,
)
from test_order_write import send
from test_receipts import new_key, sign_in

pytestmark = pytest.mark.django_db

BASE_A = f"/api/v1/organizations/{ORG_A_ID}/"
BASE_B = f"/api/v1/organizations/{ORG_B_ID}/"
STOCK_A = BASE_A + "stock-balances/"
DASHBOARD_A = BASE_A + "dashboard/"
TWL, MUG, PLW, BSK, PLT, RUG = "TWL-4080-GY", "MUG-350-CR", "PLW-5070-BG", "BSK-RTN-M", "PLT-26-WH", "RUG-120-NV"
STOCK_LIMIT = 2_147_483_647


def product_of(sku, org_id=ORG_A_ID):
    return Product.objects.get(org_id=org_id, sku=sku)


def stock(sku, on_hand, reserved=0, safety_stock=None, org_id=ORG_A_ID, active=None):
    """상품의 잔고(실재고, 예약)와 안전재고, 사용 여부를 정한다(안전재고와 사용 여부는 준 것만)."""
    product = product_of(sku, org_id)
    StockBalance.objects.filter(org_id=org_id, product=product).update(on_hand=on_hand, reserved=reserved)
    changes = {}
    if safety_stock is not None:
        changes["safety_stock"] = safety_stock
    if active is not None:
        changes["is_active"] = active
    if changes:
        Product.objects.filter(pk=product.pk).update(**changes)
    return product


@pytest.fixture
def clean_slate(seeded):
    """데모 시드가 정한 안전재고를 모두 0으로 되돌리고 잔고도 0으로 둔다. 각 시험이 필요한 상품만 정한다."""
    Product.objects.update(safety_stock=0)
    StockBalance.objects.update(on_hand=0, reserved=0)


@pytest.fixture
def admin(browser, clean_slate):
    return browser, sign_in(browser, "admin-a")


def skus(response):
    return [row["product"]["sku"] for row in response.json()["results"]]


# ---------- 상품 등록·수정 API ----------


def test_a_new_product_defaults_to_no_alert_and_takes_a_safety_stock(admin, evidence):
    browser, token = admin
    plain = send(browser, token, "post", BASE_A + "products/", {"sku": "NEW-1", "name": "기본"}, new_key())
    stocked = send(browser, token, "post", BASE_A + "products/", {"sku": "NEW-2", "name": "안전재고", "safety_stock": 40}, new_key())
    zero = send(browser, token, "post", BASE_A + "products/", {"sku": "NEW-3", "name": "영", "safety_stock": 0}, new_key())

    assert (plain.status_code, plain.json()["safety_stock"]) == (201, 0)
    assert (stocked.status_code, stocked.json()["safety_stock"]) == (201, 40)
    assert (zero.status_code, zero.json()["safety_stock"]) == (201, 0)
    listed = {row["sku"]: row["safety_stock"] for row in browser.get(BASE_A + "products/", {"q": "NEW-"}).json()["results"]}
    assert listed == {"NEW-1": 0, "NEW-2": 40, "NEW-3": 0}
    evidence(
        "I2",
        "상품 등록은 안전재고를 생략하면 0(사용 안 함)이고 보내면 그 값이며, 목록과 응답이 같은 값을 담는다",
        "201 0, 201 40, 201 0, 목록 {NEW-1: 0, NEW-2: 40, NEW-3: 0}",
        f"{plain.status_code} {plain.json()['safety_stock']}, {stocked.status_code} {stocked.json()['safety_stock']}, "
        f"{zero.status_code} {zero.json()['safety_stock']}, 목록 {{{', '.join(f'{k}: {v}' for k, v in sorted(listed.items()))}}}",
    )


def test_an_update_sets_and_clears_the_safety_stock_and_leaves_it_when_omitted(admin, evidence):
    browser, token = admin
    product = product_of(TWL)
    url = BASE_A + f"products/{product.id}/"

    set_it = send(browser, token, "patch", url, {"safety_stock": 120}, new_key())
    renamed = send(browser, token, "patch", url, {"name": "이름만 바꿈"}, new_key())
    cleared = send(browser, token, "patch", url, {"safety_stock": 0}, new_key())

    assert (set_it.status_code, set_it.json()["safety_stock"]) == (200, 120)
    assert (renamed.status_code, renamed.json()["safety_stock"]) == (200, 120)
    assert (cleared.status_code, cleared.json()["safety_stock"]) == (200, 0)
    assert Product.objects.get(pk=product.pk).safety_stock == 0
    evidence(
        "I2b",
        "상품 수정은 안전재고를 정하고 0으로 끄며, 키를 보내지 않으면 그대로 둔다",
        "200 120, 200 120(이름만 바꿈), 200 0(끔)",
        f"{set_it.status_code} {set_it.json()['safety_stock']}, {renamed.status_code} {renamed.json()['safety_stock']}(이름만 바꿈), "
        f"{cleared.status_code} {cleared.json()['safety_stock']}(끔)",
    )


def test_a_safety_stock_can_change_even_when_the_sku_is_locked_and_the_product_is_inactive(admin):
    browser, token = admin
    stock(TWL, 10)
    with_history = product_of(TWL)
    # 이력이 생겨 SKU가 잠긴 상품도, 사용 안 함 상품도 안전재고는 고칠 수 있다.
    from order_helpers import make_order

    make_order(ORG_A_ID, [(TWL, 1)], status="DRAFT")
    inactive = product_of(RUG)
    Product.objects.filter(pk=inactive.pk).update(is_active=False)

    locked = send(browser, token, "patch", BASE_A + f"products/{with_history.id}/", {"safety_stock": 7}, new_key())
    off = send(browser, token, "patch", BASE_A + f"products/{inactive.id}/", {"safety_stock": 9}, new_key())

    assert (locked.status_code, locked.json()["safety_stock"], locked.json()["has_history"]) == (200, 7, True)
    assert (off.status_code, off.json()["safety_stock"], off.json()["is_active"]) == (200, 9, False)


@pytest.mark.parametrize(
    "value, field_message",
    [
        (-1, "0 이상"),
        (STOCK_LIMIT + 1, "0 이상"),
        (1.5, "정수"),
        (5.0, "정수"),
        ("10", "정수"),
        (True, "정수"),
        (None, "정수"),
        ([1], "정수"),
    ],
)
def test_an_invalid_safety_stock_is_400_on_create_and_update_and_saves_nothing(admin, value, field_message):
    browser, token = admin
    product = product_of(TWL)
    before = IdempotencyRecord.objects.count()

    created = send(browser, token, "post", BASE_A + "products/", {"sku": "BAD-1", "name": "나쁜 값", "safety_stock": value}, new_key())
    updated = send(browser, token, "patch", BASE_A + f"products/{product.id}/", {"safety_stock": value}, new_key())

    for response in (created, updated):
        problem = assert_problem(response, 400, "INVALID_INPUT")
        assert [error["field"] for error in problem["errors"]] == ["/safety_stock"]
        assert field_message in problem["errors"][0]["message"]
    assert not Product.objects.filter(sku="BAD-1").exists()
    assert Product.objects.get(pk=product.pk).safety_stock == 0
    assert IdempotencyRecord.objects.count() == before


def test_the_boundary_values_zero_and_the_limit_are_accepted(admin):
    browser, token = admin
    product = product_of(TWL)
    url = BASE_A + f"products/{product.id}/"

    top = send(browser, token, "patch", url, {"safety_stock": STOCK_LIMIT}, new_key())
    zero = send(browser, token, "patch", url, {"safety_stock": 0}, new_key())

    assert (top.status_code, top.json()["safety_stock"]) == (200, STOCK_LIMIT)
    assert (zero.status_code, zero.json()["safety_stock"]) == (200, 0)


def test_only_an_admin_writes_the_safety_stock(browser, clean_slate):
    product = product_of(TWL)
    for username in ("warehouse-a", "sales-a"):
        token = sign_in(browser, username)
        response = send(browser, token, "patch", BASE_A + f"products/{product.id}/", {"safety_stock": 5}, new_key())
        assert_problem(response, 403, "ROLE_REQUIRED")
    assert Product.objects.get(pk=product.pk).safety_stock == 0


def test_another_organizations_product_is_404_for_a_safety_stock_update(admin):
    browser, token = admin
    other = product_of(TWL, ORG_B_ID)

    response = send(browser, token, "patch", BASE_A + f"products/{other.id}/", {"safety_stock": 5}, new_key())

    assert response.status_code == 404
    assert Product.objects.get(pk=other.pk).safety_stock == 0


# ---------- 마이그레이션: DB 기본값과 CHECK ----------


def test_the_column_has_a_db_default_so_old_code_can_still_insert_products(admin, evidence):
    """배포 중 이전 코드는 safety_stock 열을 모르고 INSERT한다. 배포 스크립트는 DB를 되돌리지 않으므로 DB 기본값이 있어야 한다."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT column_default, is_nullable FROM information_schema.columns "
            "WHERE table_name = 'catalog_product' AND column_name = 'safety_stock'"
        )
        default, nullable = cursor.fetchone()
        # 이전 코드의 INSERT: 안전재고 열이 없다.
        new_id = uuid.uuid4()
        cursor.execute(
            "INSERT INTO catalog_product (id, org_id, sku, name, is_active, default_price, default_cost) "
            "VALUES (%s, %s, 'OLD-CODE-1', '이전 코드가 만든 상품', true, NULL, NULL)",
            [new_id, ORG_A_ID],
        )
        cursor.execute("SELECT safety_stock FROM catalog_product WHERE id = %s", [new_id])
        stored = cursor.fetchone()[0]

    assert (default, nullable, stored) == ("0", "NO", 0)
    evidence(
        "I2c",
        "안전재고 열은 DB 기본값 0이라 이 열을 모르는 이전 코드의 상품 INSERT가 그대로 통한다",
        "기본값 0, NOT NULL, 이전 코드 INSERT 뒤 값 0",
        f"기본값 {default}, {'NOT NULL' if nullable == 'NO' else 'NULL 허용'}, 이전 코드 INSERT 뒤 값 {stored}",
    )


def test_the_database_check_rejects_a_negative_safety_stock(admin):
    with pytest.raises(IntegrityError, match="product_safety_stock_range"), transaction.atomic():
        Product.objects.filter(pk=product_of(TWL).pk).update(safety_stock=-1)


def test_a_value_over_the_limit_never_reaches_the_column(admin):
    """int4 열이라 상한 초과는 CHECK보다 먼저 막힌다(CHECK의 상한은 계획의 명세를 지키려는 이중 방어다)."""
    with pytest.raises(DataError), transaction.atomic():
        Product.objects.filter(pk=product_of(TWL).pk).update(safety_stock=STOCK_LIMIT + 1)


def test_the_database_check_accepts_the_range_ends(admin):
    for value in (0, STOCK_LIMIT):
        assert Product.objects.filter(pk=product_of(TWL).pk).update(safety_stock=value) == 1


# ---------- 멱등 키 호환 ----------


def store_old_key(username, operation, target_key, canonical, status, body, key):
    """안전재고 기능 전에 저장된 키를 흉내 낸다: 그 시절의 정규 본문(안전재고 없음)으로 해시를 만든 기록이다."""
    membership = Membership.objects.get(org_id=ORG_A_ID, user__username=username)
    method = {"products.create": "POST", "products.update": "PATCH"}[operation]
    IdempotencyRecord.objects.create(
        org_id=ORG_A_ID,
        user_id=membership.user_id,
        operation=operation,
        target_key=target_key,
        key=key,
        request_hash=canonical_request_hash(method, operation, target_key, canonical),
        response_status=status,
        response_body=body,
    )


def test_an_update_key_stored_before_the_feature_still_replays(admin, evidence):
    browser, token = admin
    product = product_of(TWL)
    url = BASE_A + f"products/{product.id}/"
    key = new_key()
    old_response = {"id": str(product.id), "sku": TWL, "name": "그 시절에 저장된 응답"}
    store_old_key("admin-a", "products.update", str(product.id), {"name": "그 시절의 이름", "default_price": 9000}, 200, old_response, key)

    replay = send(browser, token, "patch", url, {"name": "그 시절의 이름", "default_price": 9000}, key)

    assert replay.status_code == 200 and replay.json() == old_response
    assert Product.objects.get(pk=product.pk).name != "그 시절의 이름"
    # 같은 키에 안전재고를 더하면 내용이 다른 요청이다.
    changed = send(browser, token, "patch", url, {"name": "그 시절의 이름", "default_price": 9000, "safety_stock": 5}, key)
    assert_problem(changed, 409, "IDEMPOTENCY_KEY_CONFLICT")
    evidence(
        "I2d",
        "안전재고 기능 전에 저장된 상품 수정 키는 같은 본문으로 다시 보내면 저장된 응답을 재생하고 상품은 바뀌지 않으며, 안전재고를 더한 같은 키는 키 충돌이다",
        "재생 200 저장된 응답, 상품 그대로, 안전재고를 더한 같은 키는 409 IDEMPOTENCY_KEY_CONFLICT",
        f"재생 {replay.status_code} {'저장된 응답' if replay.json() == old_response else '다른 응답'}, "
        f"상품 {'그대로' if Product.objects.get(pk=product.pk).name != '그 시절의 이름' else '바뀜'}, "
        f"안전재고를 더한 같은 키는 {changed.status_code} {changed.json()['code']}",
    )


def test_a_create_key_stored_before_the_feature_still_replays(admin):
    browser, token = admin
    key = new_key()
    old_response = {"id": str(uuid.uuid4()), "sku": "OLD-1", "name": "그 시절"}
    store_old_key("admin-a", "products.create", "collection", {"sku": "OLD-1", "name": "그 시절"}, 201, old_response, key)

    replay = send(browser, token, "post", BASE_A + "products/", {"sku": "OLD-1", "name": "그 시절"}, key)

    assert replay.status_code == 201 and replay.json() == old_response
    assert not Product.objects.filter(sku="OLD-1").exists()


def test_the_same_update_with_a_safety_stock_replays_the_stored_response(admin):
    browser, token = admin
    url = BASE_A + f"products/{product_of(TWL).id}/"
    key = new_key()
    first = send(browser, token, "patch", url, {"safety_stock": 15}, key)
    Product.objects.filter(sku=TWL, org_id=ORG_A_ID).update(safety_stock=99)

    replay = send(browser, token, "patch", url, {"safety_stock": 15}, key)

    assert first.status_code == replay.status_code == 200 and replay.json() == first.json()
    assert product_of(TWL).safety_stock == 99


# ---------- 재고 목록: safety_stock, is_low_stock, low_stock=1 ----------


def test_the_stock_row_carries_the_safety_stock_and_a_server_computed_flag(admin):
    browser, _ = admin
    stock(MUG, 10, 3, safety_stock=8)  # 판매 가능 7 < 8

    rows = {row["product"]["sku"]: row for row in browser.get(STOCK_A).json()["results"]}

    assert (rows[MUG]["safety_stock"], rows[MUG]["available"], rows[MUG]["is_low_stock"]) == (8, 7, True)
    assert (rows[TWL]["safety_stock"], rows[TWL]["is_low_stock"]) == (0, False)
    assert all(type(row["is_low_stock"]) is bool for row in rows.values())


@pytest.mark.parametrize(
    "on_hand, reserved, safety_stock, low",
    [
        (50, 0, 50, False),  # 판매 가능 == 안전재고는 부족이 아니다(3-A)
        (49, 0, 50, True),  # 안전재고보다 1 작다
        (51, 0, 50, False),
        (10, 4, 7, True),  # 6 < 7
        (10, 3, 7, False),  # 7 == 7
        (5, 5, 1, True),  # 판매 가능 0, 안전재고 1: 부족(판매 불가이기도 하다)
        (0, 0, 1, True),
        (5, 5, 0, False),  # 안전재고 0은 사용 안 함
        (0, 0, 0, False),
        (1, 0, 0, False),
        (STOCK_LIMIT, 0, STOCK_LIMIT, False),
        (STOCK_LIMIT - 1, 0, STOCK_LIMIT, True),
    ],
)
def test_the_low_stock_boundary_is_available_below_the_safety_stock(admin, on_hand, reserved, safety_stock, low):
    browser, _ = admin
    stock(MUG, on_hand, reserved, safety_stock=safety_stock)

    row = browser.get(STOCK_A, {"sku": MUG}).json()["results"][0]
    filtered = skus(browser.get(STOCK_A, {"low_stock": "1"}))

    assert row["is_low_stock"] is low
    assert (MUG in filtered) is low


def test_the_low_stock_filter_keeps_only_low_active_rows_and_skips_zero_and_inactive(admin, evidence):
    browser, _ = admin
    stock(MUG, 5, 0, safety_stock=40)  # 부족
    stock(PLW, 36, 0, safety_stock=36)  # 같음: 부족 아님
    stock(BSK, 2, 0, safety_stock=0)  # 안전재고 0: 제외
    stock(PLT, 3, 0, safety_stock=10, active=False)  # 사용 안 함: 제외
    stock(RUG, 0, 0, safety_stock=4)  # 판매 가능 0: 부족(S03은 판매 불가 배지와 캡션을 함께 보인다)
    stock(TWL, 100, 0, safety_stock=50)  # 충분

    low = browser.get(STOCK_A, {"low_stock": "1"}).json()
    with_inactive = browser.get(STOCK_A, {"low_stock": "1", "include_inactive": "1"}).json()
    everything = browser.get(STOCK_A).json()

    assert [row["product"]["sku"] for row in low["results"]] == [MUG, RUG]
    assert low["count"] == 2 and all(row["is_low_stock"] for row in low["results"])
    # 사용 안 함 상품은 include_inactive를 줘도 부족 목록에 오르지 않고, 그 행의 is_low_stock도 거짓이다.
    assert skus(browser.get(STOCK_A, {"low_stock": "1", "include_inactive": "1"})) == [MUG, RUG]
    assert with_inactive["count"] == 2
    inactive_row = next(row for row in browser.get(STOCK_A, {"include_inactive": "1"}).json()["results"] if row["product"]["sku"] == PLT)
    assert inactive_row["is_low_stock"] is False
    assert everything["count"] == 5  # 사용 안 함(PLT)은 기본 목록에서 빠진다
    evidence(
        "I2e",
        "low_stock=1은 판매 가능이 안전재고보다 작은 사용 중 상품만 담는다(같으면 제외, 안전재고 0 제외, 사용 안 함 제외, 판매 가능 0은 포함)",
        "MUG-350-CR, RUG-120-NV 2건",
        f"{', '.join(skus(browser.get(STOCK_A, {'low_stock': '1'})))} {low['count']}건",
    )


def test_the_low_stock_filter_is_an_and_with_the_other_filters(admin, evidence):
    browser, _ = admin
    stock(MUG, 5, 0, safety_stock=40)  # 부족, 판매 가능 5
    stock(PLW, 10, 10, safety_stock=40)  # 부족, 판매 가능 0
    stock(RUG, 3, 0, safety_stock=40)  # 부족, 판매 가능 3
    stock(TWL, 100, 0, safety_stock=50)  # 충분

    both = browser.get(STOCK_A, {"low_stock": "1", "stock_state": "AVAILABLE"})
    out = browser.get(STOCK_A, {"low_stock": "1", "stock_state": "OUT_OF_STOCK"})
    searched = browser.get(STOCK_A, {"low_stock": "1", "q": "mug"})
    by_prefix = browser.get(STOCK_A, {"low_stock": "1", "sku": "R"})
    nothing = browser.get(STOCK_A, {"low_stock": "1", "q": "TWL"})

    assert skus(both) == [MUG, RUG] and both.json()["count"] == 2
    assert skus(out) == [PLW] and out.json()["count"] == 1
    assert skus(searched) == [MUG]
    assert skus(by_prefix) == [RUG]
    assert nothing.json()["count"] == 0 and nothing.json()["results"] == []
    evidence(
        "I2f",
        "low_stock=1은 stock_state, 검색과 AND다(부족 + 판매 가능, 부족 + 판매 불가, 부족 + 검색, 충분한 상품 검색)",
        "MUG-350-CR RUG-120-NV, PLW-5070-BG, MUG-350-CR, 0건",
        f"{' '.join(skus(both))}, {' '.join(skus(out))}, {' '.join(skus(searched))}, {nothing.json()['count']}건",
    )


def test_the_low_stock_filter_pages_by_keyset_and_counts_the_filtered_rows(admin):
    browser, _ = admin
    for sku in (MUG, PLW, BSK, PLT, RUG):
        stock(sku, 1, 0, safety_stock=5)

    first = browser.get(STOCK_A, {"low_stock": "1", "page_size": 2}).json()
    second = browser.get(STOCK_A, {"low_stock": "1", "page_size": 2, "cursor": first["next_cursor"]}).json()
    third = browser.get(STOCK_A, {"low_stock": "1", "page_size": 2, "cursor": second["next_cursor"]}).json()

    assert first["count"] == second["count"] == third["count"] == 5
    paged = [row["product"]["sku"] for page in (first, second, third) for row in page["results"]]
    assert paged == sorted([MUG, PLW, BSK, PLT, RUG])
    assert third["next_cursor"] is None


@pytest.mark.parametrize("value", ["0", "true", "", "yes", "1,0"])
def test_any_other_low_stock_value_is_400(admin, value):
    browser, _ = admin
    problem = assert_problem(browser.get(STOCK_A, {"low_stock": value}), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/low_stock"]


def test_low_stock_never_mixes_organizations(admin):
    browser, _ = admin
    stock(MUG, 1, 0, safety_stock=50, org_id=ORG_A_ID)
    stock(TWL, 1, 0, safety_stock=50, org_id=ORG_B_ID)

    assert skus(browser.get(STOCK_A, {"low_stock": "1"})) == [MUG]
    sign_in(browser, "admin-b")
    assert skus(browser.get(BASE_B + "stock-balances/", {"low_stock": "1"})) == [TWL]


def test_every_role_reads_the_low_stock_filter(browser, clean_slate):
    stock(MUG, 1, 0, safety_stock=50)
    for username in ("admin-a", "sales-a", "warehouse-a"):
        sign_in(browser, username)
        assert skus(browser.get(STOCK_A, {"low_stock": "1"})) == [MUG]


# ---------- 대시보드 영역 low_stock ----------


@pytest.fixture
def dashboard(browser, clean_slate):
    def read(username="admin-a", url=DASHBOARD_A):
        assert login(browser, username).status_code == 200
        response = browser.get(url)
        assert response.status_code == 200
        return response.json()["areas"]

    return read


def test_the_area_lists_low_stock_with_available_at_least_one_and_the_least_available_first(dashboard, evidence):
    stock(MUG, 45, 0, safety_stock=50)  # 45 < 50
    stock(BSK, 10, 8, safety_stock=5)  # 2 < 5
    stock(PLW, 20, 0, safety_stock=20)  # 같음: 제외
    stock(RUG, 0, 0, safety_stock=10)  # 판매 가능 0: 판매 불가가 맡는다
    stock(PLT, 5, 5, safety_stock=3)  # 판매 가능 0: 판매 불가가 맡는다
    stock(TWL, 80, 0, safety_stock=0)  # 안전재고 0: 제외

    areas = dashboard()

    area = areas["low_stock"]
    assert area["count"] == 2
    assert [(row["product"]["sku"], row["available"], row["safety_stock"]) for row in area["rows"]] == [(BSK, 2, 5), (MUG, 45, 50)]
    assert set(area["rows"][0]) == {"product", "available", "safety_stock"}
    assert set(area["rows"][0]["product"]) == {"id", "sku", "name"}
    out_skus = {row["product"]["sku"] for row in areas["out_of_stock"]["rows"]}
    low_skus = {row["product"]["sku"] for row in area["rows"]}
    assert {RUG, PLT} <= out_skus and not low_skus & out_skus
    evidence(
        "I2g",
        "대시보드 재고 부족 영역은 판매 가능 1 이상이고 안전재고 미만인 상품만 판매 가능이 적은 순으로 보이고, 판매 불가 영역과 겹치지 않는다",
        "BSK-RTN-M 2/5, MUG-350-CR 45/50, 판매 불가 영역과 겹침 0건",
        f"{', '.join(f'{row['product']['sku']} {row['available']}/{row['safety_stock']}' for row in area['rows'])}, 판매 불가 영역과 겹침 {len(low_skus & out_skus)}건",
    )


def test_the_area_is_top_five_with_the_full_count(dashboard):
    for index, sku in enumerate((TWL, MUG, PLW, BSK, PLT, RUG)):
        stock(sku, 10 + index, 0, safety_stock=100)

    area = dashboard()["low_stock"]

    assert area["count"] == 6
    assert [row["available"] for row in area["rows"]] == [10, 11, 12, 13, 14]


def test_equal_available_quantities_are_ordered_by_sku(dashboard):
    for sku in (PLW, MUG, TWL):
        stock(sku, 5, 0, safety_stock=9)

    assert [row["product"]["sku"] for row in dashboard()["low_stock"]["rows"]] == [MUG, PLW, TWL]


def test_the_area_skips_inactive_products(dashboard):
    stock(MUG, 5, 0, safety_stock=9, active=False)
    stock(PLW, 5, 0, safety_stock=9)

    area = dashboard()["low_stock"]

    assert area["count"] == 1 and [row["product"]["sku"] for row in area["rows"]] == [PLW]


def test_the_area_has_no_rows_when_nothing_is_low(dashboard):
    assert dashboard()["low_stock"] == {"count": 0, "rows": []}


def test_the_area_never_mixes_organizations(dashboard):
    stock(MUG, 5, 0, safety_stock=9, org_id=ORG_A_ID)
    stock(TWL, 3, 0, safety_stock=9, org_id=ORG_B_ID)

    assert [row["product"]["sku"] for row in dashboard("admin-a")["low_stock"]["rows"]] == [MUG]
    assert [row["product"]["sku"] for row in dashboard("admin-b", DASHBOARD_B)["low_stock"]["rows"]] == [TWL]


DASHBOARD_B = BASE_B + "dashboard/"


def test_every_role_gets_the_area_and_the_other_areas_are_unchanged(dashboard):
    stock(MUG, 5, 0, safety_stock=9)
    stock(RUG, 0, 0, safety_stock=9)

    for username, expected in (
        ("admin-a", {"pending_approval", "awaiting_ship", "low_stock", "out_of_stock", "drafts"}),
        ("sales-a", {"low_stock", "out_of_stock", "drafts"}),
        ("warehouse-a", {"awaiting_ship", "low_stock", "out_of_stock"}),
    ):
        areas = dashboard(username)
        assert set(areas) == expected
        assert areas["low_stock"]["count"] == 1
        assert RUG in {row["product"]["sku"] for row in areas["out_of_stock"]["rows"]}


def test_a_failing_low_stock_area_is_reported_alone(browser, clean_slate, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("집계 실패(시험)")

    monkeypatch.setattr("dashboard.services.low_stock", boom)
    assert login(browser, "admin-a").status_code == 200

    body = browser.get(DASHBOARD_A).json()

    assert body["areas"]["low_stock"] is None
    assert body["unavailable"]["low_stock"]["code"] == "DASHBOARD_UNAVAILABLE"
    assert body["areas"]["out_of_stock"] is not None
