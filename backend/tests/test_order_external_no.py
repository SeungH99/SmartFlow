"""2.0 I-1(2.0 계획 5절, E2-19) 주문의 원본 주문번호 external_order_no.

초안 생성과 수정에서 선택 입력, 같은 조직에서 취소되지 않은 주문끼리 대소문자 무시로 유일(DB 부분 함수형 유일 인덱스),
중복은 기존 주문의 id와 번호를 담은 저장되는 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS, 목록 검색, 구 본문(필드 없음)으로 저장된 키의 재생,
같은 값의 동시 저장(실제 PostgreSQL, 별도 연결 스레드)을 가상 시드(seed_demo) 위에서 확인한다.
"""

import uuid

import pytest
from django.db import DataError, IntegrityError, transaction

from idempotency.models import IdempotencyRecord
from idempotency.service import canonical_request_hash
from order_helpers import make_order
from organizations.models import Membership
from sales import services
from sales.models import MAX_EXTERNAL_ORDER_NO, OrderLine, OrderStatus, SalesOrder
from sales.views import canonical_order

from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_cancel import cancel, confirmed
from test_order_confirm import confirm, receive_direct
from test_order_delete import delete
from test_order_write import LINE_PRICE, MUG, TWL, URL_A, URL_B, lines_of, patch_url, pid, send
from test_receipts import new_key, run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

NUMBER = "ORD-20261201-0457"
CODE = "EXTERNAL_ORDER_NO_ALREADY_EXISTS"


def create(client, token, external=..., key=None, org_id=ORG_A_ID, pairs=((TWL, 2),), customer=...):
    """주문 초안 생성. external을 주지 않으면(...) 키를 보내지 않는다."""
    body = {"lines": lines_of(*pairs, org_id=org_id)}
    if external is not ...:
        body["external_order_no"] = external
    if customer is not ...:
        body["customer_id"] = customer
    return send(client, token, "post", URL_A if org_id == ORG_A_ID else URL_B, body, key or new_key())


def update(client, token, order_id, version=1, external=..., pairs=((TWL, 2),), key=None):
    """주문 초안 수정. external을 주지 않으면(...) 키를 보내지 않는다(원본 주문번호를 그대로 둔다)."""
    body = {"lines": lines_of(*pairs), "version": version}
    if external is not ...:
        body["external_order_no"] = external
    return send(client, token, "patch", patch_url(order_id), body, key or new_key())


def stored(order_id):
    return SalesOrder.objects.get(id=order_id).external_order_no


def active_count(value, org_id=ORG_A_ID):
    return SalesOrder.objects.filter(org_id=org_id, external_order_no__iexact=value).exclude(status="CANCELLED").count()


@pytest.fixture
def sales(browser, seeded):
    return browser, sign_in(browser, "sales-a")


# ---------- 저장과 읽기 ----------


def test_create_stores_the_trimmed_value_as_typed_and_returns_it_everywhere(sales, evidence):
    browser, token = sales

    response = create(browser, token, f"  {NUMBER.lower()}  ")

    assert response.status_code == 201
    body = response.json()
    assert body["external_order_no"] == NUMBER.lower()
    assert stored(body["id"]) == NUMBER.lower()
    assert browser.get(patch_url(body["id"])).json()["external_order_no"] == NUMBER.lower()
    row = browser.get(URL_A).json()["results"][0]
    assert row["id"] == body["id"] and row["external_order_no"] == NUMBER.lower()
    evidence(
        "I1",
        "원본 주문번호는 앞뒤 공백을 지우고 입력한 표기 그대로 저장되고 생성 응답, 상세, 목록 행이 같은 값을 담는다",
        "201, 저장 ord-20261201-0457, 상세 같음, 목록 같음",
        f"{response.status_code}, 저장 {stored(body['id'])}, 상세 같음, 목록 같음",
    )


@pytest.mark.parametrize("external", [None, "", "   ", "\t \n"])
def test_blank_or_null_is_stored_as_null_and_any_number_of_orders_may_have_none(sales, external):
    browser, token = sales

    for _ in range(3):
        response = create(browser, token, external)
        assert response.status_code == 201
        assert response.json()["external_order_no"] is None
        assert stored(response.json()["id"]) is None
    omitted = create(browser, token)
    assert omitted.status_code == 201 and omitted.json()["external_order_no"] is None
    assert SalesOrder.objects.filter(org_id=ORG_A_ID, external_order_no__isnull=False).count() == 0


def test_existing_orders_have_null_and_the_value_is_in_every_read(sales):
    browser, token = sales
    old = make_order(ORG_A_ID, [(TWL, 2)])
    assert browser.get(patch_url(old.id)).json()["external_order_no"] is None
    assert [row["external_order_no"] for row in browser.get(URL_A).json()["results"]] == [None]


# ---------- 중복 ----------


def test_same_number_again_is_a_stored_409_with_the_existing_order(sales, evidence):
    browser, token = sales
    first = create(browser, token, NUMBER).json()
    key = new_key()

    second = create(browser, token, NUMBER, key=key)

    problem = assert_problem(second, 409, CODE)
    assert problem["existing_order"] == {"id": first["id"], "order_no": first["order_no"]}
    assert SalesOrder.objects.filter(org_id=ORG_A_ID).count() == 1
    record = IdempotencyRecord.objects.get(key=key)
    assert record.response_status == 409
    replay = create(browser, token, NUMBER, key=key)
    assert replay.status_code == 409 and replay.json() == problem
    assert SalesOrder.objects.filter(org_id=ORG_A_ID).count() == 1
    evidence(
        "I1b",
        "같은 원본 주문번호의 두 번째 저장은 기존 주문의 id와 번호를 담은 저장되는 409이고 주문이 늘지 않는다",
        "409 EXTERNAL_ORDER_NO_ALREADY_EXISTS, 기존 주문 id·번호, 저장된 409, 주문 1건",
        f"{second.status_code} {problem['code']}, 기존 주문 {'id·번호' if problem['existing_order'] == {'id': first['id'], 'order_no': first['order_no']} else '다름'}, "
        f"{'저장된' if record.response_status == 409 else '저장 안 된'} 409, 주문 {SalesOrder.objects.filter(org_id=ORG_A_ID).count()}건",
    )


@pytest.mark.parametrize("variant", [NUMBER.lower(), f"  {NUMBER}  ", NUMBER.title(), f"\t{NUMBER.lower()}\n"])
def test_case_and_surrounding_spaces_do_not_make_a_different_number(sales, variant):
    browser, token = sales
    first = create(browser, token, NUMBER).json()

    problem = assert_problem(create(browser, token, variant), 409, CODE)

    assert problem["existing_order"]["id"] == first["id"]
    assert active_count(NUMBER) == 1


def test_inner_spaces_and_other_characters_make_a_different_number(sales):
    browser, token = sales
    assert create(browser, token, "ORD 1").status_code == 201
    assert create(browser, token, "ORD1").status_code == 201
    assert create(browser, token, "ORD-1").status_code == 201
    assert create(browser, token, "ORD 1").status_code == 409


def test_another_organization_may_use_the_same_number(browser, seeded):
    token = sign_in(browser, "sales-a")
    assert create(browser, token, NUMBER).status_code == 201
    # 같은 번호를 다른 조직의 주문으로 직접 만든다(ORM). 조직마다 따로 유일하다.
    make_order(ORG_B_ID, [(TWL, 1)], external_order_no=NUMBER)
    assert SalesOrder.objects.filter(external_order_no=NUMBER).count() == 2


def test_the_duplicate_error_never_points_at_another_organizations_order(browser, seeded):
    token = sign_in(browser, "sales-a")
    make_order(ORG_B_ID, [(TWL, 1)], external_order_no=NUMBER)

    assert create(browser, token, NUMBER).status_code == 201


@pytest.mark.parametrize("status", ["DRAFT", "CONFIRMED", "SHIPPED"])
def test_every_state_but_cancelled_keeps_the_number_taken(sales, status):
    browser, token = sales
    if status != "DRAFT":
        receive_direct(TWL, 20)
    blocker = make_order(ORG_A_ID, [(TWL, 2)], status=status, version=1 if status == "DRAFT" else 2, external_order_no=NUMBER)

    problem = assert_problem(create(browser, token, NUMBER), 409, CODE)

    assert problem["existing_order"] == {"id": str(blocker.id), "order_no": blocker.order_no}


def test_a_cancelled_orders_number_is_released_and_still_shown_on_it(sales, evidence):
    browser, token = sales
    receive_direct(TWL, 20)
    blocker = make_order(ORG_A_ID, [(TWL, 2)], status="CONFIRMED", version=2, external_order_no=NUMBER)
    key = new_key()
    first_problem = assert_problem(create(browser, token, NUMBER, key=key), 409, CODE)

    cancelled = cancel(browser, token, blocker.id, 2, note="거래처 요청")
    assert cancelled.status_code == 200
    assert cancelled.json()["external_order_no"] == NUMBER
    row = next(r for r in browser.get(URL_A).json()["results"] if r["id"] == str(blocker.id))
    assert row["status"] == "CANCELLED" and row["external_order_no"] == NUMBER

    # 같은 키의 재시도는 처음의 저장된 409를 그대로 받고, 새 키는 풀린 번호로 만든다.
    replay = create(browser, token, NUMBER, key=key)
    assert replay.status_code == 409 and replay.json() == first_problem
    fresh = create(browser, token, NUMBER)
    assert fresh.status_code == 201 and fresh.json()["external_order_no"] == NUMBER
    assert active_count(NUMBER) == 1
    assert SalesOrder.objects.get(id=blocker.id).status == OrderStatus.CANCELLED
    evidence(
        "I1c",
        "취소된 주문의 번호는 풀려 새 초안이 쓸 수 있고 취소된 주문에는 번호가 그대로 보이며, 막힌 요청의 같은 키 재시도는 처음 409를 재생한다",
        "새 키 201, 취소 주문 번호 유지, 같은 키 409 재생",
        f"새 키 {fresh.status_code}, 취소 주문 번호 {'유지' if stored(blocker.id) == NUMBER else '사라짐'}, 같은 키 {replay.status_code} 재생",
    )


def test_deleting_a_draft_releases_its_number(sales):
    browser, token = sales
    first = create(browser, token, NUMBER).json()
    assert_problem(create(browser, token, NUMBER), 409, CODE)

    assert delete(browser, token, first["id"], 1).status_code == 200

    assert create(browser, token, NUMBER).status_code == 201
    assert active_count(NUMBER) == 1


# ---------- 수정 ----------


def test_update_sets_changes_keeps_and_clears_the_number(sales, evidence):
    browser, token = sales
    order = create(browser, token).json()

    set_ = update(browser, token, order["id"], 1, external=NUMBER)
    assert set_.status_code == 200 and set_.json()["external_order_no"] == NUMBER
    omitted = update(browser, token, order["id"], 2)
    assert omitted.status_code == 200 and omitted.json()["external_order_no"] == NUMBER
    retyped = update(browser, token, order["id"], 3, external=f" {NUMBER.lower()} ")
    assert retyped.status_code == 200 and retyped.json()["external_order_no"] == NUMBER.lower()
    cleared = update(browser, token, order["id"], 4, external=None)
    assert cleared.status_code == 200 and cleared.json()["external_order_no"] is None
    assert stored(order["id"]) is None
    assert update(browser, token, order["id"], 5, external=NUMBER).status_code == 200
    cleared_blank = update(browser, token, order["id"], 6, external="   ")
    assert cleared_blank.status_code == 200 and cleared_blank.json()["external_order_no"] is None
    evidence(
        "I1d",
        "초안 수정은 원본 주문번호를 정하고, 생략하면 그대로 두고, 표기만 바꿔도 되고, null이나 공백뿐인 값은 지운다",
        "정함 200, 생략 200 유지, 표기 변경 200, null 200 지움, 공백뿐 200 지움",
        f"정함 {set_.status_code}, 생략 {omitted.status_code} {'유지' if omitted.json()['external_order_no'] == NUMBER else '바뀜'}, "
        f"표기 변경 {retyped.status_code}, null {cleared.status_code} {'지움' if cleared.json()['external_order_no'] is None else '남음'}, "
        f"공백뿐 {cleared_blank.status_code} {'지움' if cleared_blank.json()['external_order_no'] is None else '남음'}",
    )


def test_update_to_a_number_another_draft_has_is_a_stored_409_and_changes_nothing(sales):
    browser, token = sales
    other = create(browser, token, NUMBER).json()
    mine = create(browser, token, "ORD-MINE", pairs=((MUG, 1),)).json()
    before = (SalesOrder.objects.get(id=mine["id"]).version, [(l.product_id, l.quantity) for l in OrderLine.objects.filter(order_id=mine["id"])])
    key = new_key()

    response = update(browser, token, mine["id"], 1, external=NUMBER.lower(), pairs=((TWL, 7),), key=key)

    problem = assert_problem(response, 409, CODE)
    assert problem["existing_order"] == {"id": other["id"], "order_no": other["order_no"]}
    after = (SalesOrder.objects.get(id=mine["id"]).version, [(l.product_id, l.quantity) for l in OrderLine.objects.filter(order_id=mine["id"])])
    assert after == before
    assert stored(mine["id"]) == "ORD-MINE"
    assert IdempotencyRecord.objects.get(key=key).response_status == 409
    assert update(browser, token, mine["id"], 1, external=NUMBER.lower(), pairs=((TWL, 7),), key=key).json() == problem


def test_saving_the_orders_own_number_again_is_not_a_duplicate(sales):
    browser, token = sales
    order = create(browser, token, NUMBER).json()

    assert update(browser, token, order["id"], 1, external=NUMBER).status_code == 200
    assert update(browser, token, order["id"], 2, external=NUMBER.upper()).status_code == 200
    assert update(browser, token, order["id"], 3, external=NUMBER.lower()).status_code == 200


def test_a_confirmed_orders_number_cannot_be_changed(sales):
    browser, token = sales
    order = confirmed((TWL, 2), extra=5)
    order = SalesOrder.objects.get(id=order.id)
    order.external_order_no = NUMBER
    order.save(update_fields=["external_order_no"])

    response = update(browser, token, order.id, 2, external="ORD-OTHER")

    assert_problem(response, 409, "ORDER_STATE_CONFLICT")
    assert stored(order.id) == NUMBER


def test_the_number_survives_confirmation_and_shipping(sales):
    browser, token = sales
    receive_direct(TWL, 20)
    order = create(browser, token, NUMBER).json()

    confirmed_body = confirm(browser, token, order["id"], 1).json()
    assert confirmed_body["status"] == "CONFIRMED" and confirmed_body["external_order_no"] == NUMBER
    assert_problem(create(browser, token, NUMBER.lower()), 409, CODE)


# ---------- 입력 검사 ----------


def test_the_longest_allowed_number_is_accepted(sales):
    browser, token = sales
    value = "A" * MAX_EXTERNAL_ORDER_NO

    response = create(browser, token, value)

    assert response.status_code == 201 and response.json()["external_order_no"] == value
    assert update(browser, token, response.json()["id"], 1, external=("B" * 10).center(MAX_EXTERNAL_ORDER_NO + 6)).status_code == 200


@pytest.mark.parametrize(
    "value, field",
    [
        ("A" * (MAX_EXTERNAL_ORDER_NO + 1), "/external_order_no"),
        (123, "/external_order_no"),
        (True, "/external_order_no"),
        (["ORD-1"], "/external_order_no"),
        ("ORD-\u0000-1", "/external_order_no"),
        ("ORD-\ud800-1", "/external_order_no"),
        # 제어 문자(Cc)는 안쪽에 있으면 거절한다(상품 SKU, 거래처 이름과 같다). 양끝의 것은 공백처럼 지워진다(아래 테스트).
        ("ORD-\n-1", "/external_order_no"),
        ("ORD-\t-1", "/external_order_no"),
        ("ORD-\r\n-1", "/external_order_no"),
        ("ORD-\x7f-1", "/external_order_no"),
        ("ORD-\x1b-1", "/external_order_no"),
    ],
)
def test_bad_values_are_a_400_on_the_field_for_create_and_update(sales, value, field):
    browser, token = sales
    order = create(browser, token).json()
    before = SalesOrder.objects.count()

    created = create(browser, token, value)
    updated = update(browser, token, order["id"], 1, external=value)

    for response in (created, updated):
        problem = assert_problem(response, 400, "INVALID_INPUT")
        assert problem["errors"][0]["field"] == field
    assert SalesOrder.objects.count() == before
    assert stored(order["id"]) is None


def test_a_control_character_inside_is_a_400_with_the_same_sentence_as_other_unusable_characters(sales):
    browser, token = sales

    problem = assert_problem(create(browser, token, "ORD-\n-1"), 400, "INVALID_INPUT")

    assert problem["errors"] == [{"field": "/external_order_no", "message": "사용할 수 없는 문자가 있습니다."}]


def test_a_control_character_at_either_end_is_trimmed_like_a_space(sales):
    browser, token = sales

    created = create(browser, token, "\tORD-TRIM-1\r\n")

    assert created.status_code == 201 and created.json()["external_order_no"] == "ORD-TRIM-1"
    assert_problem(create(browser, token, "ord-trim-1\n"), 409, CODE)


def test_the_length_limit_counts_characters_not_bytes(sales):
    browser, token = sales
    korean = "가" * MAX_EXTERNAL_ORDER_NO

    assert create(browser, token, korean).status_code == 201
    assert_problem(create(browser, token, korean + "가"), 400, "INVALID_INPUT")


# ---------- DB 제약 ----------


def test_the_database_check_rejects_an_empty_string(seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)])

    with pytest.raises(IntegrityError) as error, transaction.atomic():
        SalesOrder.objects.filter(id=order.id).update(external_order_no="")

    assert "sales_order_external_no_length" in str(error.value)


def test_the_database_column_rejects_an_overlong_value(seeded):
    order = make_order(ORG_A_ID, [(TWL, 1)])

    with pytest.raises(DataError), transaction.atomic():
        SalesOrder.objects.filter(id=order.id).update(external_order_no="A" * (MAX_EXTERNAL_ORDER_NO + 1))


def test_the_unique_index_is_partial_functional_and_by_organization(seeded, evidence):
    from django.db import connection

    with connection.cursor() as cursor:
        cursor.execute("SELECT indexdef FROM pg_indexes WHERE indexname = 'sales_order_org_external_no_uniq'")
        (definition,) = cursor.fetchone()
        cursor.execute(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'sales_order_external_no_length'"
        )
        ((_, check),) = cursor.fetchall()
    assert definition.startswith("CREATE UNIQUE INDEX sales_order_org_external_no_uniq ON public.sales_salesorder")
    assert "org_id, lower((external_order_no)::text)" in definition
    assert "external_order_no IS NOT NULL" in definition and "'CANCELLED'" in definition
    assert "length" in check.lower() and "64" in check
    evidence(
        "I1e",
        "DB에 길이 CHECK와 (org, lower(external_order_no)) 부분 유일 인덱스(NULL과 취소됨 제외)가 있다",
        "유일 인덱스: org_id, lower(external_order_no), NULL 아님, CANCELLED 아님. 길이 CHECK 1~64",
        "유일 인덱스: "
        + ("org_id, lower(external_order_no), " if "org_id, lower((external_order_no)::text)" in definition else "다름, ")
        + ("NULL 아님, CANCELLED 아님. " if "external_order_no IS NOT NULL" in definition and "'CANCELLED'" in definition else "조건 다름. ")
        + "길이 CHECK 1~64",
    )


def test_the_unique_index_rejects_a_case_only_duplicate_written_around_the_services(seeded):
    make_order(ORG_A_ID, [(TWL, 1)], external_order_no=NUMBER)

    with pytest.raises(IntegrityError) as error, transaction.atomic():
        make_order(ORG_A_ID, [(MUG, 1)], external_order_no=NUMBER.lower())

    assert services.EXTERNAL_ORDER_NO_UNIQUE in str(error.value)
    assert services.is_external_order_no_violation(error.value)


# ---------- 목록 검색 ----------


def test_list_search_finds_orders_by_the_start_of_the_original_number(sales, evidence):
    browser, token = sales
    wanted = make_order(ORG_A_ID, [(TWL, 1)], external_order_no="ORD-20261201-0457")
    cancelled = make_order(ORG_A_ID, [(MUG, 1)], status="CANCELLED", external_order_no="ORD-20261201-0999")
    make_order(ORG_A_ID, [(TWL, 1)], external_order_no="XYZ-1")
    make_order(ORG_A_ID, [(TWL, 1)])
    make_order(ORG_B_ID, [(TWL, 1)], external_order_no="ORD-20261201-0457")

    def found(q):
        response = browser.get(URL_A, {"q": q})
        assert response.status_code == 200
        return {row["id"] for row in response.json()["results"]}

    assert found("ORD-20261201") == {str(wanted.id), str(cancelled.id)}
    assert found("ord-20261201-0457") == {str(wanted.id)}
    assert found("ORD-20261201-0457") == {str(wanted.id)}
    assert found("0457") == set()
    assert found("ORD%") == set()
    assert found("OR_") == set()
    evidence(
        "I1f",
        "주문 목록 검색 q가 원본 주문번호의 앞부분(대소문자 무시)에 걸리고 다른 조직 주문과 번호 없는 주문은 섞이지 않는다",
        "ORD-20261201 2건, 전체 번호 1건, 중간 일부 0건, 와일드카드 0건",
        f"ORD-20261201 {len(found('ORD-20261201'))}건, 전체 번호 {len(found('ORD-20261201-0457'))}건, "
        f"중간 일부 {len(found('0457'))}건, 와일드카드 {len(found('ORD%')) + len(found('OR_'))}건",
    )


# ---------- 구 본문 키 재생 ----------


def store_old_key(org_id, username, operation, target_key, canonical, status, body, key):
    """원본 주문번호 기능 전에 저장된 키를 흉내 낸다: 그 시절의 정규 본문(필드 없음)으로 해시를 만든 기록이다."""
    membership = Membership.objects.get(org_id=org_id, user__username=username)
    method = "PATCH" if operation == "orders.update" else "POST"
    IdempotencyRecord.objects.create(
        org_id=org_id,
        user_id=membership.user_id,
        operation=operation,
        target_key=target_key,
        key=key,
        request_hash=canonical_request_hash(method, operation, target_key, canonical),
        response_status=status,
        response_body=body,
    )


def test_canonical_bodies_without_the_field_are_unchanged():
    line = (uuid.uuid4(), 3, 1000)
    plain = {"lines": [{"product_id": str(line[0]), "quantity": 3, "unit_price": 1000}]}

    assert canonical_order([line], services.UNCHANGED) == plain
    assert canonical_order([line], None) == plain
    assert canonical_order([line], None, None) == plain
    assert canonical_order([line], services.UNCHANGED, services.UNCHANGED, keep_null=True, version=2) == {**plain, "version": 2}
    customer = uuid.uuid4()
    assert canonical_order([line], customer, None) == {**plain, "customer_id": str(customer)}
    # 값이 있으면 들어가고, 수정은 null도 들어간다(생략과 다른 요청).
    assert canonical_order([line], None, NUMBER) == {**plain, "external_order_no": NUMBER}
    assert canonical_order([line], services.UNCHANGED, None, keep_null=True)["external_order_no"] is None


def test_a_create_key_stored_before_the_field_existed_still_replays(sales, evidence):
    browser, token = sales
    key = new_key()
    product = pid(TWL)
    body = {"lines": [{"product_id": product, "quantity": 2, "unit_price": LINE_PRICE}]}
    old_canonical = {"lines": [{"product_id": product, "quantity": 2, "unit_price": LINE_PRICE}]}
    old_response = {"id": str(uuid.uuid4()), "order_no": "SO-2026-000001"}
    store_old_key(ORG_A_ID, "sales-a", "orders.create", "collection", old_canonical, 201, old_response, key)

    replay = send(browser, token, "post", URL_A, body, key)

    assert replay.status_code == 201 and replay.json() == old_response
    assert SalesOrder.objects.count() == 0
    # 같은 키에 원본 주문번호를 더하면 내용이 다른 요청이다.
    changed = send(browser, token, "post", URL_A, {**body, "external_order_no": NUMBER}, key)
    assert_problem(changed, 409, "IDEMPOTENCY_KEY_CONFLICT")
    evidence(
        "I1g",
        "원본 주문번호 기능 전에 저장된 생성 키(본문에 필드 없음)는 같은 본문으로 다시 보내면 저장된 응답을 재생하고 주문이 늘지 않는다",
        "재생 201 저장된 응답, 주문 0건, 필드를 더한 같은 키는 409 IDEMPOTENCY_KEY_CONFLICT",
        f"재생 {replay.status_code} {'저장된 응답' if replay.json() == old_response else '다른 응답'}, 주문 {SalesOrder.objects.count()}건, "
        f"필드를 더한 같은 키는 {changed.status_code} {changed.json()['code']}",
    )


def test_an_update_key_stored_before_the_field_existed_still_replays(sales):
    browser, token = sales
    order = create(browser, token, NUMBER).json()
    key = new_key()
    product = pid(TWL)
    old_canonical = {"lines": [{"product_id": product, "quantity": 2, "unit_price": LINE_PRICE}], "version": 1}
    old_response = {"id": order["id"], "marker": "stored"}
    store_old_key(ORG_A_ID, "sales-a", "orders.update", order["id"], old_canonical, 200, old_response, key)

    replay = send(
        browser,
        token,
        "patch",
        patch_url(order["id"]),
        {"lines": [{"product_id": product, "quantity": 2, "unit_price": LINE_PRICE}], "version": 1},
        key,
    )

    assert replay.status_code == 200 and replay.json() == old_response
    assert SalesOrder.objects.get(id=order["id"]).version == 1 and stored(order["id"]) == NUMBER


def test_omitting_and_clearing_the_number_are_different_update_requests(sales):
    browser, token = sales
    order = create(browser, token, NUMBER).json()
    key = new_key()
    assert update(browser, token, order["id"], 1, key=key).status_code == 200

    other = update(browser, token, order["id"], 1, external=None, key=key)

    assert_problem(other, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert stored(order["id"]) == NUMBER


def test_the_same_request_with_the_same_key_replays_the_stored_response(sales):
    browser, token = sales
    key = new_key()

    first = create(browser, token, NUMBER, key=key)
    second = create(browser, token, NUMBER, key=key)

    assert first.status_code == 201 and second.status_code == 201 and second.json() == first.json()
    assert SalesOrder.objects.filter(org_id=ORG_A_ID).count() == 1


# ---------- 동시 저장 ----------


@pytest.mark.django_db(transaction=True)
def test_two_creates_with_the_same_number_at_once_let_exactly_one_through(browser, seeded, evidence):
    token = sign_in(browser, "sales-a")
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads(
        [lambda c=c, n=n: create(c, token, n) for c, n in zip(clients, (NUMBER, NUMBER.lower()))]
    )

    codes = sorted(r.status_code for r in responses)
    assert codes == [201, 409]
    winner = next(r for r in responses if r.status_code == 201).json()
    problem = assert_problem(next(r for r in responses if r.status_code == 409), 409, CODE)
    assert problem["existing_order"] == {"id": winner["id"], "order_no": winner["order_no"]}
    assert SalesOrder.objects.filter(org_id=ORG_A_ID).count() == 1
    assert active_count(NUMBER) == 1
    evidence(
        "I1h",
        "같은 원본 주문번호(대소문자만 다름)를 두 요청이 동시에 생성하면 정확히 하나만 201이고 나머지는 409이며 주문은 1건이다",
        "201 1건, 409 1건, 주문 1건",
        f"201 {codes.count(201)}건, 409 {codes.count(409)}건, 주문 {SalesOrder.objects.filter(org_id=ORG_A_ID).count()}건",
    )


@pytest.mark.django_db(transaction=True)
def test_two_updates_to_the_same_number_at_once_let_exactly_one_through(browser, seeded, evidence):
    token = sign_in(browser, "sales-a")
    first = make_order(ORG_A_ID, [(TWL, 1)])
    second = make_order(ORG_A_ID, [(MUG, 1)])
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads(
        [lambda c=c, o=o: update(c, token, o.id, 1, external=NUMBER) for c, o in zip(clients, (first, second))]
    )

    codes = sorted(r.status_code for r in responses)
    assert codes == [200, 409]
    problem = assert_problem(next(r for r in responses if r.status_code == 409), 409, CODE)
    winner = next(o for o in (first, second) if stored(o.id) == NUMBER)
    loser = first if winner is second else second
    assert problem["existing_order"] == {"id": str(winner.id), "order_no": winner.order_no}
    assert stored(loser.id) is None and SalesOrder.objects.get(id=loser.id).version == 1
    assert active_count(NUMBER) == 1
    evidence(
        "I1i",
        "서로 다른 두 초안을 동시에 같은 원본 주문번호로 수정하면 정확히 하나만 200이고 나머지는 409이며 진 쪽은 바뀌지 않는다",
        "200 1건, 409 1건, 번호를 가진 주문 1건, 진 쪽 version 1",
        f"200 {codes.count(200)}건, 409 {codes.count(409)}건, 번호를 가진 주문 {active_count(NUMBER)}건, 진 쪽 version {SalesOrder.objects.get(id=loser.id).version}",
    )


@pytest.mark.django_db(transaction=True)
def test_a_create_and_an_update_racing_for_the_same_number_let_exactly_one_through(browser, seeded):
    token = sign_in(browser, "sales-a")
    draft = make_order(ORG_A_ID, [(MUG, 1)])
    clients = [thread_client(browser) for _ in range(2)]

    responses = run_in_threads(
        [lambda: create(clients[0], token, NUMBER), lambda: update(clients[1], token, draft.id, 1, external=NUMBER)]
    )

    codes = sorted(r.status_code for r in responses)
    assert codes.count(409) == 1 and set(codes) <= {200, 201, 409}
    assert active_count(NUMBER) == 1
