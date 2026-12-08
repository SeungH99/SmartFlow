"""A8 경계 입력 감사에서 기존 테스트가 덮지 못한 두 곳을 채운다.

A8(경계 입력) 사례와 이미 덮고 있는 기존 테스트의 대응(여기서 다시 쓰지 않는다):
- 주문 생성 본문(빈 품목, 21개, 중복 SKU, 수량 0·음수·소수·문자열·상한 초과): test_order_write.py
  (test_invalid_create_body_is_400_with_pointers_and_changes_nothing, test_twenty_lines_and_quantity_bounds_are_accepted)
- 입고 수량 경계와 잔고 상한: test_receipts.py(test_invalid_quantity_is_400_and_changes_nothing, test_quantity_bounds_are_accepted,
  test_result_above_the_limit_is_400_on_quantity_and_changes_nothing)
- 확정, 출고, 일괄 출고의 본문 오류와 주문 상태, 버전 오류: test_order_confirm.py, test_order_ship.py, test_order_ship_batch.py
- 재고 부족 응답과 변동 없음, 수량 경계(가용 = 실재고 - 예약): test_order_confirm.py
- 잔고 행 없음: test_order_confirm.py, test_order_ship.py, test_order_ship_batch.py, test_receipts.py 각각의
  test_missing_balance_row_*
- 빈 페이지, 범위 밖 쪽, 쪽 크기 오류와 정렬: test_read_api.py, test_order_read_api.py
- 동일 조직만 조회: test_read_api.py(do_not_mix_organizations 테스트들), test_order_read_api.py

기존 테스트가 보지 않던 것은 다음 둘만 여기에 둔다.

1. 주문 수정(PATCH)의 품목 입력 경계. 생성(POST)은 test_order_write.py가 33가지 본문으로 보지만 수정은 한 가지
   조합(상품 ID 오류 + 수량 0 + 버전 0)만 본다. 둘이 같은 검증 함수를 쓰더라도 수정 경로가 변경 없이 거부하는지는
   따로 확인해야 한다(검증은 저장 전에 끝나야 하고, 거부된 수정은 DRAFT 주문과 잔고를 건드리지 않는다).
2. 같은 updated_at 주문이 쪽 경계에 걸칠 때의 정렬. 전체 목록의 순서는 test_order_read_api.py가 보지만,
   쪽을 나눠 읽어도 같은 순서가 이어지고 빠지거나 겹치는 행이 없는지는 원장 목록만 확인했다.
"""

import uuid

import pytest

from order_helpers import T_ORDER, make_order
from sales.models import SalesOrder

from test_auth import (  # noqa: F401
    ORG_A_ID,
    assert_problem,
    browser,
    fast_password_hashing,
    seeded,
)
from test_order_read_api import minutes
from test_order_write import (  # noqa: F401
    BSK,
    MUG,
    PLW,
    TWL,
    balances,
    counts,
    line_view,
    lines_of,
    make_draft,
    patch_url,
    pid,
    sales,
    send,
    update,
)
from test_read_api import BASE_A, sign_in
from test_receipts import new_key

pytestmark = pytest.mark.django_db


def bad_update_bodies():
    """(이름, 본문, 기대 오류 필드). 버전은 모두 올바르다(1)."""
    ok = lambda sku: {"product_id": pid(sku), "quantity": 1}  # noqa: E731
    return [
        ("빈 품목", {"lines": [], "version": 1}, ["/lines"]),
        (
            "21개 품목",
            {"lines": [{"product_id": str(uuid.uuid4()), "quantity": 1} for _ in range(21)], "version": 1},
            ["/lines"],
        ),
        ("중복 SKU", {"lines": [ok(TWL), ok(MUG), ok(TWL)], "version": 1}, ["/lines/2/product_id"]),
        ("수량 0", {"lines": [{"product_id": pid(TWL), "quantity": 0}], "version": 1}, ["/lines/0/quantity"]),
        ("소수 수량", {"lines": [{"product_id": pid(TWL), "quantity": 1.5}], "version": 1}, ["/lines/0/quantity"]),
        (
            "상한 초과 수량",
            {"lines": [{"product_id": pid(TWL), "quantity": 1000001}], "version": 1},
            ["/lines/0/quantity"],
        ),
    ]


def test_invalid_update_lines_are_400_and_leave_the_draft_balances_and_keys_untouched(sales, evidence):
    browser, token = sales
    order = make_draft(browser, token)
    before = (
        SalesOrder.objects.values().get(),
        line_view(SalesOrder.objects.get()),
        balances(),
        counts(),
    )

    rejected = []
    for name, body, expected_fields in bad_update_bodies():
        response = send(browser, token, "patch", patch_url(order["id"]), body, new_key())
        problem = assert_problem(response, 400, "INVALID_INPUT")
        assert sorted(error["field"] for error in problem["errors"]) == expected_fields, name
        assert all(error["message"] for error in problem["errors"]), name
        after = (
            SalesOrder.objects.values().get(),
            line_view(SalesOrder.objects.get()),
            balances(),
            counts(),
        )
        assert after == before, f"{name}: 거부한 수정이 상태를 바꿨다"
        rejected.append((response.status_code, problem["code"]))
    assert len(set(rejected)) == 1

    # 거부는 키도 소비하지 않고 버전도 올리지 않으므로, 같은 버전 1로 경계 수량(1과 1,000,000)을 받아들인다.
    accepted = update(browser, token, order["id"], [(TWL, 1), (MUG, 1000000)], 1)
    assert accepted.status_code == 200
    body = accepted.json()
    assert body["version"] == 2
    assert [line["quantity"] for line in body["lines"]] == [1, 1000000]

    evidence(
        "A8",
        "주문 수정에서 빈 품목, 21개, 중복 SKU, 수량 0·소수·상한 초과는 400이고 DRAFT 주문, 품목, 잔고, 키는 그대로다",
        "400 INVALID_INPUT x6, 변화 0, 같은 버전 1로 경계 수량 1과 1,000,000 수정은 200 v2",
        f"{rejected[0][0]} {rejected[0][1]} x{len(rejected)}, 변화 0, "
        f"같은 버전 1로 경계 수량 {body['lines'][0]['quantity']}과 {body['lines'][1]['quantity']:,} 수정은 "
        f"{accepted.status_code} v{body['version']}",
    )


def test_pages_keep_the_order_when_updated_at_ties_straddle_the_page_boundary(browser, seeded, evidence):
    # 같은 updated_at 5건: 정렬은 id 내림차순으로 이어지고, 쪽 크기 2로 나눠도 순서가 같다.
    ties = [make_order(ORG_A_ID, [(TWL, 1)], updated_at=minutes(5)) for _ in range(5)]
    newest = make_order(ORG_A_ID, [(TWL, 1)], updated_at=minutes(9))
    oldest = make_order(ORG_A_ID, [(TWL, 1)], updated_at=minutes(1))
    expected = [str(newest.id)] + [str(i) for i in sorted((o.id for o in ties), reverse=True)] + [str(oldest.id)]
    sign_in(browser, "admin-a")

    whole = browser.get(BASE_A + "orders/", {"page_size": 100}).json()
    assert [row["id"] for row in whole["results"]] == expected

    pages = [browser.get(BASE_A + "orders/", {"page_size": 3}).json()]
    for _ in range(2):
        pages.append(browser.get(BASE_A + "orders/", {"page_size": 3, "cursor": pages[-1]["next_cursor"]}).json())
    assert [len(page["results"]) for page in pages] == [3, 3, 1]
    paged_ids = [row["id"] for page in pages for row in page["results"]]
    assert paged_ids == expected
    assert len(set(paged_ids)) == len(paged_ids)
    assert all(page["count"] == 7 for page in pages)
    assert pages[0]["previous_cursor"] is None and pages[1]["next_cursor"] and pages[2]["next_cursor"] is None

    # 되돌아가도 같은 쪽이다(경계에 걸린 같은 시각 주문이 빠지거나 겹치지 않는다).
    back = browser.get(BASE_A + "orders/", {"page_size": 3, "cursor": pages[2]["previous_cursor"]}).json()
    assert back["results"] == pages[1]["results"]
    page_param = browser.get(BASE_A + "orders/", {"page_size": 3, "page": 4})
    assert page_param.status_code == 400

    evidence(
        "A8",
        "같은 updated_at 주문 5건이 쪽 경계에 걸쳐도 cursor로 이어 붙인 순서가 전체 순서와 같고 빠지거나 겹치는 행이 없다",
        "3+3+1행, 전체 순서와 같음(updated_at 내림차순, 같으면 id 내림차순), 중복 0, 되돌아가면 같은 쪽, page는 400",
        "3+3+1행, 전체 순서와 같음(updated_at 내림차순, 같으면 id 내림차순), 중복 0, "
        f"되돌아가면 {'같은' if back['results'] == pages[1]['results'] else '다른'} 쪽, page는 {page_param.status_code}",
    )
