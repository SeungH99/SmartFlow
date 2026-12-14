"""2.0 I-10 주문 내보내기: GET orders/export/.

주문의 품목마다 한 행이다. 목록과 같은 필터 코드로 같은 주문을 고르고(필터 일치), 단가와 금액 열은 ADMIN과 SALES에게만 있다
(4-G a: WAREHOUSE의 파일에는 열 자체가 없다). 행 상한은 품목 행 수에 건다. 수식 이스케이프와 한 스냅숏도 본다.
"""

import datetime

import pytest

from customers.models import Customer
from order_helpers import make_order, make_return
from sales.models import OrderLine, OrderStatus

from export_helpers import AS_OF_PATTERN, all_xlsx_text, as_of_text, list_all, parse_file, read_csv, read_xlsx, xlsx_sheet_xml
from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_receipts import sign_in

pytestmark = pytest.mark.django_db

ORDERS_A = f"/api/v1/organizations/{ORG_A_ID}/orders/"
EXPORT_A = ORDERS_A + "export/"
BASE_HEADERS = ["주문 번호", "원본 주문번호", "상태", "거래처", "SKU", "수량", "출고", "반품"]
PRICE_HEADERS = ["단가", "금액"]
TWL, MUG, PLW, BSK, PLT, RUG = "TWL-4080-GY", "MUG-350-CR", "PLW-5070-BG", "BSK-RTN-M", "PLT-26-WH", "RUG-120-NV"
T = datetime.datetime(2026, 12, 2, 9, 0, 0, tzinfo=datetime.timezone.utc)
SECRET_PRICE = 7777


def export(client, params="", file_format="xlsx", url=EXPORT_A):
    query = "&".join(part for part in (params, "" if file_format == "xlsx" else f"file_format={file_format}") if part)
    return client.get(f"{url}?{query}" if query else url)


def day(offset):
    return T + datetime.timedelta(hours=offset)


@pytest.fixture
def world(browser, seeded):
    """상태가 다른 주문 다섯 건. 수정 시각이 달라 목록 순서가 정해진다."""
    customer = Customer.objects.create(org_id=ORG_A_ID, name="새봄 거래처")
    orders = {
        "draft": make_order(ORG_A_ID, [(TWL, 3, SECRET_PRICE), (MUG, 2, None)], "DRAFT", "SO-X-DRAFT", updated_at=day(1), external_order_no="EXT-0001"),
        "confirmed": make_order(ORG_A_ID, [(PLW, 4, 1000)], "CONFIRMED", "SO-X-CONF", updated_at=day(2), customer=customer),
        "partial": make_order(
            ORG_A_ID, [(RUG, 5, 2000), (PLT, 3, 500)], "PARTIALLY_SHIPPED", "SO-X-PART", updated_at=day(3), shipped={RUG: 2}
        ),
        "shipped": make_order(ORG_A_ID, [(BSK, 2, 4000)], "SHIPPED", "SO-X-SHIP", updated_at=day(4)),
        "cancelled": make_order(ORG_A_ID, [(TWL, 1, 100)], "CANCELLED", "SO-X-CANC", updated_at=day(5)),
    }
    make_return(orders["shipped"], {BSK: 1})
    sign_in(browser, "admin-a")
    return browser, orders, customer


def order_numbers(rows):
    seen = []
    for row in rows:
        if row[0] not in seen:
            seen.append(row[0])
    return seen


# ---------- 모양과 값 ----------


@pytest.mark.parametrize("file_format", ["xlsx", "csv"])
def test_one_row_per_order_line_with_status_labels_and_shipped_and_returned_quantities(world, file_format, evidence):
    client, orders, customer = world

    response = export(client, "", file_format)

    assert response.status_code == 200
    first, headers, rows = parse_file(response, file_format)
    assert AS_OF_PATTERN.match(as_of_text(first))
    assert headers == BASE_HEADERS + PRICE_HEADERS
    cast = (lambda value: value) if file_format == "xlsx" else (lambda value: "" if value is None else str(value))
    expected = [
        ["SO-X-CANC", None, "취소됨", None, TWL, 1, 0, 0, 100, 100],
        ["SO-X-SHIP", None, "출고 완료", None, BSK, 2, 2, 1, 4000, 8000],
        ["SO-X-PART", None, "일부 출고", None, RUG, 5, 2, 0, 2000, 10000],
        ["SO-X-PART", None, "일부 출고", None, PLT, 3, 0, 0, 500, 1500],
        ["SO-X-CONF", None, "확정", customer.name, PLW, 4, 0, 0, 1000, 4000],
        ["SO-X-DRAFT", "EXT-0001", "초안", None, TWL, 3, 0, 0, SECRET_PRICE, 3 * SECRET_PRICE],
        ["SO-X-DRAFT", "EXT-0001", "초안", None, MUG, 2, 0, 0, None, None],
    ]
    assert [[cast(value) for value in row] for row in rows] == [[cast(value) for value in row] for row in expected]
    # 행 순서는 목록의 주문 순서(수정 시각 최신순)이고 한 주문 안에서는 품목 순서다.
    listed = [item["order_no"] for item in list_all(client, ORDERS_A)]
    assert order_numbers(rows) == [number for number in listed if number in order_numbers(rows)]
    if file_format == "xlsx":  # 증거는 함수당 한 줄이다(csv 변형은 같은 값을 확인만 한다).
        evidence(
            "I10",
            "주문 내보내기는 주문의 품목마다 한 행이고 상태는 화면의 이름, 출고와 반품은 품목의 수량이며 행 순서는 목록의 주문 순서다",
            "주문 5건에서 7행, 열 10개(단가·금액 포함), 일부 출고 주문의 출고 2, 반품 주문의 반품 1",
            f"주문 {len(order_numbers(rows))}건에서 {len(rows)}행, 열 {len(headers)}개(단가·금액 포함), "
            f"일부 출고 주문의 출고 {next(row for row in rows if row[0] == 'SO-X-PART' and row[4] == RUG)[6]}, "
            f"반품 주문의 반품 {next(row for row in rows if row[0] == 'SO-X-SHIP')[7]}",
        )


def test_a_line_without_a_unit_price_has_empty_price_and_amount_cells(world):
    client, *_ = world

    _, _, rows = read_xlsx(export(client).content)

    row = next(row for row in rows if row[4] == MUG and row[0] == "SO-X-DRAFT")
    assert row[8] is None and row[9] is None


# ---------- 필터 일치 ----------

FILTERS = [
    "",
    "status=DRAFT",
    "status=CONFIRMED,PARTIALLY_SHIPPED",
    "status=SHIPPED",
    "status=CLOSED",
    "q=SO-X-P",
    "q=so-x-",
    "q=EXT-00",
    "q=PLW",
    "q=%EC%83%88%EB%B4%84",  # 새봄(거래처 이름 부분 일치)
    "status=DRAFT,CANCELLED&q=twl",
    "q=nothing-matches",
]


def test_every_filter_selects_the_orders_the_list_pages_through(world, evidence):
    client, *_ = world
    for params in FILTERS:
        listed = [item["order_no"] for item in list_all(client, ORDERS_A, params)]
        _, _, rows = read_xlsx(export(client, params).content)
        assert order_numbers(rows) == listed, params
    evidence(
        "I10",
        "주문 내보내기는 목록과 같은 필터 코드(상태 여러 값, 주문 번호·SKU·거래처·원본 주문번호 검색)로 고르므로 파일의 주문이 목록을 쪽마다 넘겨 모은 주문과 같다",
        f"필터 {len(FILTERS)}개 모두 목록과 같은 주문 순서",
        f"필터 {len(FILTERS)}개 모두 목록과 같은 주문 순서",
    )


@pytest.mark.parametrize("params", FILTERS)
def test_export_orders_are_exactly_the_orders_the_list_pages_through(world, params):
    client, *_ = world
    listed = [item["order_no"] for item in list_all(client, ORDERS_A, params)]

    _, _, rows = read_xlsx(export(client, params).content)

    assert order_numbers(rows) == listed
    assert len(order_numbers(rows)) == client.get(f"{ORDERS_A}?{params}").json()["count"]


@pytest.mark.parametrize("params, field", [("status=NOPE", "/status"), ("status=DRAFT,,SHIPPED", "/status"), ("q=" + "a" * 201, "/q")])
def test_filter_errors_are_the_lists_400(world, params, field):
    client, *_ = world
    listed = client.get(f"{ORDERS_A}?{params}")
    exported = export(client, params)

    assert listed.status_code == exported.status_code == 400
    assert listed.json()["errors"] == exported.json()["errors"]
    assert exported.json()["errors"][0]["field"] == field


# ---------- 역할별 열(4-G a) ----------


@pytest.mark.parametrize("username, has_price", [("admin-a", True), ("sales-a", True), ("warehouse-a", False)])
@pytest.mark.parametrize("file_format", ["xlsx", "csv"])
def test_price_columns_exist_only_for_admin_and_sales(world, username, has_price, file_format):
    client, *_ = world
    sign_in(client, username)

    response = export(client, "", file_format)

    assert response.status_code == 200
    _, headers, rows = parse_file(response, file_format)
    assert headers == (BASE_HEADERS + PRICE_HEADERS if has_price else BASE_HEADERS)
    assert all(len(row) == len(headers) for row in rows)
    # 열만이 아니라 값도 파일 어디에도 없다: 단가(7777)와 그 금액(23331)이 없다.
    text = response.content.decode("utf-8-sig") if file_format == "csv" else all_xlsx_text(response.content)
    assert (str(SECRET_PRICE) in text) is has_price
    assert (str(3 * SECRET_PRICE) in text) is has_price
    assert ("단가" in text) is has_price and ("금액" in text) is has_price
    # 같은 주문, 같은 품목 행이다(열만 다르다).
    assert [row[:8] for row in rows] and len(rows) == 7


def test_warehouse_file_has_the_same_rows_as_the_admin_file_without_the_price_columns(world, evidence):
    client, *_ = world
    admin_response = export(client)
    admin_headers, admin_rows = read_xlsx(admin_response.content)[1:]
    sign_in(client, "warehouse-a")

    warehouse_response = export(client)
    warehouse_headers, warehouse_rows = read_xlsx(warehouse_response.content)[1:]

    assert warehouse_rows == [row[:8] for row in admin_rows]
    text = all_xlsx_text(warehouse_response.content)
    evidence(
        "I10",
        "단가·금액 열은 ADMIN과 SALES에게만 있다: WAREHOUSE의 파일은 같은 행에서 열 자체가 없고 단가·금액 값이 파일 어디에도 없다(xlsx)",
        "ADMIN 10열, WAREHOUSE 8열(단가·금액 없음), 값 7777·23331 없음, 행 7개 동일",
        f"ADMIN {len(admin_headers)}열, WAREHOUSE {len(warehouse_headers)}열(단가·금액 {'있음' if '단가' in text or '금액' in text else '없음'}), "
        f"값 {SECRET_PRICE}·{3 * SECRET_PRICE} {'있음' if str(SECRET_PRICE) in text or str(3 * SECRET_PRICE) in text else '없음'}, 행 {len(warehouse_rows)}개 동일",
    )


# ---------- 조직, 권한, 형식 ----------


def test_other_organization_orders_never_appear_and_the_other_path_is_404(world):
    client, *_ = world
    make_order(ORG_B_ID, [(TWL, 1, 1000)], "CONFIRMED", "SO-B-ONLY", updated_at=day(9))

    _, _, rows = read_xlsx(export(client).content)

    assert "SO-B-ONLY" not in order_numbers(rows)
    assert_problem(client.get(f"/api/v1/organizations/{ORG_B_ID}/orders/export/"), 404, "NOT_FOUND")


def test_export_path_is_not_taken_for_an_order_id_and_post_is_405(world):
    client, *_ = world
    token = csrf(client)

    assert export(client).headers["Content-Type"].startswith("application/vnd.openxmlformats")
    response = client.post(EXPORT_A, headers={"X-CSRFToken": token, "Origin": "http://testserver"})
    assert_problem(response, 405, "METHOD_NOT_ALLOWED")


def test_anonymous_gets_auth_required(browser, seeded):
    assert_problem(browser.get(EXPORT_A), 403, "AUTH_REQUIRED")


def test_response_headers_have_a_korean_name_and_an_ascii_fallback(world):
    client, *_ = world

    xlsx = export(client)
    csv_response = export(client, file_format="csv")

    for response, extension in ((xlsx, "xlsx"), (csv_response, "csv")):
        disposition = response.headers["Content-Disposition"]
        assert disposition.startswith('attachment; filename="orders_')
        assert f".{extension}\"; filename*=UTF-8''%EC%A3%BC%EB%AC%B8_" in disposition  # 주문_
    assert csv_response.headers["Content-Type"] == "text/csv; charset=utf-8"


# ---------- 행 상한: 주문 수가 아니라 품목 행 수 ----------


def test_the_limit_counts_order_lines_not_orders(world, settings, evidence):
    client, *_ = world
    settings.EXPORT_MAX_ROWS = 7
    assert export(client).status_code == 200

    settings.EXPORT_MAX_ROWS = 6
    response = export(client)

    assert response.status_code == 400
    body = response.json()
    assert body["errors"][0]["code"] == "EXPORT_TOO_MANY_ROWS" and body["errors"][0]["field"] == "/rows"
    assert body["row_count"] == 7 and body["row_limit"] == 6
    # 주문은 다섯 건뿐이다. 필터로 좁히면 같은 상한에서 통과한다.
    assert export(client, "status=SHIPPED").status_code == 200
    evidence(
        "I10",
        "주문 내보내기의 행 상한은 주문 수가 아니라 품목 행 수에 건다: 주문 5건 7행은 상한 7에서 통과하고 상한 6에서 400이다",
        "상한 7 200, 상한 6 400 EXPORT_TOO_MANY_ROWS(row_count 7)",
        f"상한 7 200, 상한 6 {response.status_code} {body['errors'][0]['code']}(row_count {body['row_count']})",
    )


# ---------- 수식 이스케이프(E2-21) ----------


@pytest.fixture
def hostile(world):
    client, orders, _ = world
    customer = Customer.objects.create(org_id=ORG_A_ID, name="-2+3 거래처")
    order = make_order(ORG_A_ID, [(MUG, 1, 100)], "DRAFT", "SO-X-HOSTILE", updated_at=day(20), customer=customer, external_order_no="=cmd|' /C calc'!A0")
    return client


def test_csv_neutralizes_text_cells_that_start_like_a_formula(hostile):
    _, _, rows = read_csv(export(hostile, "q=SO-X-HOSTILE", "csv").content)

    assert rows[0][:5] == ["SO-X-HOSTILE", "'=cmd|' /C calc'!A0", "초안", "'-2+3 거래처", MUG]
    # 숫자 칸은 문자열이 되지 않는다.
    assert rows[0][5:8] == ["1", "0", "0"]


def test_xlsx_writes_them_as_string_cells(hostile):
    response = export(hostile, "q=SO-X-HOSTILE")

    _, _, rows = read_xlsx(response.content)
    assert rows[0][:5] == ["SO-X-HOSTILE", "=cmd|' /C calc'!A0", "초안", "-2+3 거래처", MUG]
    sheet = xlsx_sheet_xml(response.content)
    assert "<f>" not in sheet and "<f " not in sheet


# ---------- 한 스냅숏 ----------


@pytest.mark.django_db(transaction=True)
def test_one_snapshot_for_the_count_and_the_rows(browser, seeded, monkeypatch):
    from config import importexport
    import threading
    from django.db import connection

    make_order(ORG_A_ID, [(TWL, 1, 100), (MUG, 1, 100)], "DRAFT", "SO-X-SNAP", updated_at=day(1))
    sign_in(browser, "admin-a")
    original = importexport.render_csv

    def writer():
        order_line = OrderLine.objects.filter(order__order_no="SO-X-SNAP").order_by("position").first()
        OrderLine.objects.filter(order__order_no="SO-X-SNAP").exclude(id=order_line.id).delete()
        connection.close()

    def slow_render(columns, rows, as_of):
        thread = threading.Thread(target=writer)
        thread.start()
        thread.join()
        return original(columns, rows, as_of)

    monkeypatch.setattr(importexport, "render_csv", slow_render)
    response = export(browser, "q=SO-X-SNAP", "csv")

    _, _, rows = read_csv(response.content)
    # 건수를 센 뒤 다른 연결이 품목 하나를 지웠지만 파일은 센 때의 두 행 그대로다.
    assert [row[4] for row in rows] == [TWL, MUG]
    assert OrderLine.objects.filter(order__order_no="SO-X-SNAP").count() == 1
