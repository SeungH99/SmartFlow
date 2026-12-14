"""2.0 I-10 재고 내보내기: GET stock-balances/export/.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 파일은 목록과 같은 필터 코드로 같은 행을 고르고(필터 일치), 첫 줄이 기준 시각이며,
한 스냅숏에서 읽고, 행 상한을 넘으면 400이다. 수식 이스케이프(CSV는 앞에 ', xlsx는 문자열 칸)와 한글 파일 이름 헤더도 여기서 본다.
"""

import datetime
import threading

import pytest
from django.db import connection

from catalog.models import Product
from config import importexport
from config.importexport import ExportColumn, render_csv, render_xlsx
from inventory.models import StockBalance

from export_helpers import AS_OF_PATTERN, as_of_text, list_all, parse_file, read_csv, read_xlsx, xlsx_sheet_xml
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

STOCK_A = f"/api/v1/organizations/{ORG_A_ID}/stock-balances/"
STOCK_B = f"/api/v1/organizations/{ORG_B_ID}/stock-balances/"
EXPORT_A = STOCK_A + "export/"
HEADERS = ["SKU", "상품명", "실재고", "예약", "판매 가능", "안전재고"]
TWL, MUG, PLW, BSK, PLT, RUG = "TWL-4080-GY", "MUG-350-CR", "PLW-5070-BG", "BSK-RTN-M", "PLT-26-WH", "RUG-120-NV"


@pytest.fixture
def admin(browser, seeded):
    sign_in(browser, "admin-a")
    return browser


def set_stock(sku, on_hand, reserved=0, org_id=ORG_A_ID):
    StockBalance.objects.filter(org_id=org_id, product__sku=sku).update(on_hand=on_hand, reserved=reserved)


def export(client, params="", file_format="xlsx", url=EXPORT_A):
    query = "&".join(part for part in (params, "" if file_format == "xlsx" else f"file_format={file_format}") if part)
    return client.get(f"{url}?{query}" if query else url)


def skus_of(rows):
    return [row[0] for row in rows]


# ---------- 모양: 열, 기준 시각, 값 ----------


@pytest.mark.parametrize("file_format", ["xlsx", "csv"])
def test_file_has_as_of_line_headers_and_one_row_per_product(admin, file_format):
    set_stock(TWL, 50, 3)
    before = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)

    response = export(admin, file_format=file_format)

    assert response.status_code == 200
    first, headers, rows = parse_file(response, file_format)
    assert first[0] == "기준 시각"
    assert AS_OF_PATTERN.match(as_of_text(first))
    stamp = datetime.datetime.strptime(as_of_text(first), "%Y-%m-%d %H:%M:%S +09:00").replace(tzinfo=datetime.timezone(datetime.timedelta(hours=9)))
    assert before <= stamp <= datetime.datetime.now(datetime.timezone.utc)
    assert headers == HEADERS
    # SKU 오름차순, 상품마다 한 행.
    assert skus_of(rows) == sorted([BSK, MUG, PLT, PLW, RUG, TWL])
    twl = next(row for row in rows if row[0] == TWL)
    expected = ["TWL-4080-GY", "극세사 수건 40×80 그레이", 50, 3, 47, 50]  # 안전재고는 시드 값
    assert twl == (expected if file_format == "xlsx" else [str(value) for value in expected])


def test_the_file_says_when_it_was_read_and_has_the_six_stock_columns(admin, evidence):
    set_stock(TWL, 50, 3)
    response = export(admin)

    first, headers, rows = read_xlsx(response.content)

    assert response.status_code == 200 and AS_OF_PATTERN.match(as_of_text(first)) and headers == HEADERS
    evidence(
        "I10",
        "재고 내보내기 파일은 첫 줄에 기준 시각(한국 시간), 둘째 줄에 여섯 열 머리글이 있고 상품마다 한 행이다",
        "200, 기준 시각 줄, SKU·상품명·실재고·예약·판매 가능·안전재고, 6행",
        f"{response.status_code}, 기준 시각 줄, {'·'.join(headers)}, {len(rows)}행",
    )


def test_available_and_safety_stock_columns_match_the_list(admin):
    Product.objects.filter(org_id=ORG_A_ID, sku=BSK).update(safety_stock=8)
    set_stock(BSK, 10, 4)

    _, _, rows = read_xlsx(export(admin).content)

    row = next(row for row in rows if row[0] == BSK)
    listed = next(item for item in list_all(admin, STOCK_A) if item["product"]["sku"] == BSK)
    assert row[2:] == [listed["on_hand"], listed["reserved"], listed["available"], listed["safety_stock"]] == [10, 4, 6, 8]


def test_empty_result_is_a_file_with_only_the_two_lines(admin):
    response = export(admin, "q=%EC%97%86%EB%8A%94%EC%83%81%ED%92%88")

    first, headers, rows = read_xlsx(response.content)
    assert response.status_code == 200
    assert AS_OF_PATTERN.match(as_of_text(first))
    assert headers == HEADERS
    assert rows == []


def test_response_headers_are_a_download_with_a_korean_name_and_an_ascii_fallback(admin, evidence):
    xlsx = export(admin)
    csv_response = export(admin, file_format="csv")

    assert xlsx.headers["Content-Type"] == importexport.XLSX_CONTENT_TYPE
    assert csv_response.headers["Content-Type"] == "text/csv; charset=utf-8"
    for response, extension in ((xlsx, "xlsx"), (csv_response, "csv")):
        disposition = response.headers["Content-Disposition"]
        assert disposition.startswith('attachment; filename="stock-balances_')
        assert f'.{extension}"; filename*=UTF-8\'\'%EC%9E%AC%EA%B3%A0_' in disposition  # 재고_
        assert disposition.endswith(f".{extension}")
        assert response.headers["Cache-Control"] == "no-store"
    disposition = xlsx.headers["Content-Disposition"]
    ascii_part = 'filename="stock-balances_' in disposition
    korean_part = "filename*=UTF-8''%EC%9E%AC%EA%B3%A0_" in disposition  # 재고_
    evidence(
        "I10",
        "내보내기 응답은 첨부 파일이고 한글 파일 이름은 RFC 5987 filename*로, ASCII 대체 이름은 filename으로 함께 주며 저장하지 못하게 no-store다",
        "attachment, ASCII 대체 이름 stock-balances_…, filename*=UTF-8 재고_…, no-store",
        f"{disposition.split(';')[0]}, ASCII 대체 이름 {'stock-balances_…' if ascii_part else '?'}, "
        f"filename*=UTF-8 {'재고_…' if korean_part else '?'}, {xlsx.headers['Cache-Control']}",
    )


def test_csv_has_a_byte_order_mark_and_crlf_lines(admin):
    content = export(admin, file_format="csv").content

    assert content.startswith(b"\xef\xbb\xbf")
    assert b"\r\n" in content
    assert b"\n" not in content.replace(b"\r\n", b"")
    assert "극세사 수건".encode() in content


# ---------- 필터 일치(목록과 같은 필터 코드) ----------


FILTERS = [
    "",
    "q=twl",
    "q=%EB%A8%B8%EA%B7%B8",  # 머그
    "sku=PL",
    "sku=mug-350",
    "stock_state=AVAILABLE",
    "stock_state=OUT_OF_STOCK",
    "low_stock=1",
    "low_stock=1&stock_state=AVAILABLE",
    "include_inactive=1",
    "q=zzz",
]


@pytest.fixture
def varied_stock(admin):
    set_stock(TWL, 50, 50)  # 판매 가능 0
    set_stock(MUG, 4, 0)
    set_stock(PLW, 20, 2)
    set_stock(BSK, 5, 5)  # 판매 가능 0
    set_stock(PLT, 30, 0)
    set_stock(RUG, 10, 9)
    Product.objects.filter(org_id=ORG_A_ID, sku__in=[MUG, RUG]).update(safety_stock=5)
    Product.objects.filter(org_id=ORG_A_ID, sku=PLT).update(is_active=False)
    return admin


def test_every_filter_selects_the_rows_the_list_pages_through(varied_stock, evidence):
    matched = 0
    for params in FILTERS:
        listed = [item["product"]["sku"] for item in list_all(varied_stock, STOCK_A, params)]
        _, _, rows = read_xlsx(export(varied_stock, params).content)
        assert skus_of(rows) == listed, params
        matched += 1
    evidence(
        "I10",
        "재고 내보내기는 목록과 같은 필터 코드(검색, 재고 상태, 부족, 사용 안 함 포함)로 고르므로 파일의 행이 목록을 쪽마다 넘겨 모은 행과 같다",
        f"필터 {len(FILTERS)}개 모두 목록과 같은 SKU 순서",
        f"필터 {matched}개 모두 목록과 같은 SKU 순서",
    )


@pytest.mark.parametrize("params", FILTERS)
def test_export_rows_are_exactly_the_rows_the_list_pages_through(varied_stock, params):
    listed = [item["product"]["sku"] for item in list_all(varied_stock, STOCK_A, params)]

    _, _, rows = read_xlsx(export(varied_stock, params).content)

    assert skus_of(rows) == listed
    # 목록의 count와 같은 수다.
    assert len(rows) == varied_stock.get(f"{STOCK_A}?{params}").json()["count"]


def test_export_without_filters_leaves_out_inactive_products_like_the_list(varied_stock):
    _, _, rows = read_xlsx(export(varied_stock).content)

    assert PLT not in skus_of(rows)
    assert len(rows) == 5


@pytest.mark.parametrize(
    "params, field",
    [("stock_state=NOPE", "/stock_state"), ("low_stock=2", "/low_stock"), ("include_inactive=x", "/include_inactive"), ("q=" + "a" * 201, "/q")],
)
def test_filter_errors_are_the_lists_400(admin, params, field):
    listed = admin.get(f"{STOCK_A}?{params}")
    exported = export(admin, params)

    assert listed.status_code == exported.status_code == 400
    assert listed.json()["errors"] == exported.json()["errors"]
    assert exported.json()["errors"][0]["field"] == field


def test_cursor_and_page_size_are_ignored_the_whole_filter_result_is_one_file(admin):
    _, _, rows = read_xlsx(export(admin, "page_size=1").content)

    assert len(rows) == 6


# ---------- 형식 선택, 메서드, 조직과 역할 ----------


def test_unknown_file_format_is_a_400_on_file_format(admin):
    response = export(admin, "file_format=pdf")

    assert response.status_code == 400
    assert response.json()["errors"][0]["field"] == "/file_format"


@pytest.mark.parametrize("username", ["admin-a", "sales-a", "warehouse-a"])
def test_every_role_can_export_stock_and_the_file_has_no_money_column(browser, seeded, username):
    sign_in(browser, username)

    response = export(browser)

    assert response.status_code == 200
    _, headers, _ = read_xlsx(response.content)
    assert headers == HEADERS


def test_anonymous_gets_auth_required_and_a_post_is_405(browser, seeded):
    assert_problem(browser.get(EXPORT_A), 403, "AUTH_REQUIRED")
    token = sign_in(browser, "admin-a")
    response = browser.post(EXPORT_A, headers={"X-CSRFToken": token, "Origin": "http://testserver"})
    assert_problem(response, 405, "METHOD_NOT_ALLOWED")


def test_another_organizations_export_is_404_and_has_only_its_own_products(browser, seeded):
    sign_in(browser, "admin-a")
    assert_problem(browser.get(STOCK_B + "export/"), 404, "NOT_FOUND")
    sign_in(browser, "admin-b")

    _, _, rows = read_xlsx(browser.get(STOCK_B + "export/").content)

    assert set(skus_of(rows)) == {TWL, "CUP-200-WH", "MAT-6090-GR"}
    assert all(row[1] for row in rows)


def test_the_export_path_is_not_taken_for_a_product_id(admin):
    # stock-balances/export/ 는 상품 ID 경로(adjust)가 아니라 내보내기 뷰다.
    assert export(admin).headers["Content-Type"] == importexport.XLSX_CONTENT_TYPE


# ---------- 행 상한 ----------


def test_rows_over_the_limit_are_a_400_and_exactly_the_limit_passes(admin, settings, evidence):
    settings.EXPORT_MAX_ROWS = 6
    assert export(admin).status_code == 200

    settings.EXPORT_MAX_ROWS = 5
    response = export(admin)

    assert response.status_code == 400
    body = response.json()
    assert body["code"] == "INVALID_INPUT"
    assert body["errors"][0]["field"] == "/rows"
    assert body["errors"][0]["code"] == "EXPORT_TOO_MANY_ROWS"
    assert "필터를 좁혀" in body["errors"][0]["message"]
    assert body["row_count"] == 6 and body["row_limit"] == 5
    # 필터로 좁히면 같은 상한에서도 통과한다.
    assert export(admin, "sku=MUG").status_code == 200
    # csv도 같다.
    assert export(admin, file_format="csv").status_code == 400
    evidence(
        "I10",
        "내보낼 행이 상한(10,000행; 시험은 6행으로 낮춰 확인)을 넘으면 400 INVALID_INPUT이고 행 수와 상한을 알리며, 상한과 같으면 통과한다",
        "6행 200, 5행 상한에 6행 400 EXPORT_TOO_MANY_ROWS(row_count 6, row_limit 5), 필터로 좁히면 200",
        f"6행 200, 5행 상한에 6행 {response.status_code} {body['errors'][0]['code']}(row_count {body['row_count']}, row_limit {body['row_limit']}), 필터로 좁히면 200",
    )


def test_default_limit_is_ten_thousand_rows():
    from django.conf import settings

    assert settings.EXPORT_MAX_ROWS == 10_000


# ---------- 수식 이스케이프(E2-21) ----------

DANGEROUS = ["=1+1", "+1+1", "-2+3", "@SUM(1)", "\t=1+1", "\r=1+1"]


@pytest.fixture
def dangerous_names(admin):
    products = list(Product.objects.filter(org_id=ORG_A_ID).order_by("sku"))
    for product, name in zip(products, DANGEROUS):
        Product.objects.filter(id=product.id).update(name=name)
    return {product.sku: name for product, name in zip(products, DANGEROUS)}


def test_csv_puts_a_quote_before_a_name_that_starts_with_a_formula_character(admin, dangerous_names, evidence):
    _, _, rows = read_csv(export(admin, file_format="csv").content)

    by_sku = {row[0]: row[1] for row in rows}
    for sku, name in dangerous_names.items():
        assert by_sku[sku] == "'" + name
    # 위험하지 않은 이름과 숫자 칸은 그대로다.
    assert all(not row[1].startswith("'") for row in rows if row[0] not in dangerous_names)
    assert all(row[2].lstrip("-").isdigit() for row in rows)
    evidence(
        "I10",
        "CSV 내보내기는 =, +, -, @, 탭, 캐리지 리턴으로 시작하는 문자열 칸 앞에 '를 붙이고 숫자 칸은 그대로 둔다",
        "위험한 이름 6개 모두 앞에 ', 위험하지 않은 이름과 숫자 칸 불변",
        f"위험한 이름 {sum(by_sku[sku] == chr(39) + name for sku, name in dangerous_names.items())}개 모두 앞에 ', 위험하지 않은 이름과 숫자 칸 불변",
    )


def test_xlsx_writes_the_same_names_as_string_cells_never_as_formulas(admin, dangerous_names, evidence):
    response = export(admin)

    _, _, rows = read_xlsx(response.content)
    by_sku = {row[0]: row[1] for row in rows}
    for sku, name in dangerous_names.items():
        # XML 읽기는 줄 끝 \r을 \n으로 바꾼다. 값이 문자열 칸이라는 것이 요점이다.
        assert by_sku[sku] == name.replace("\r", "\n")
    sheet = xlsx_sheet_xml(response.content)
    assert "<f>" not in sheet and "<f " not in sheet
    assert 't="inlineStr"' in sheet or 't="s"' in sheet
    import io
    import openpyxl

    cells = [cell for row in openpyxl.load_workbook(io.BytesIO(response.content)).worksheets[0].iter_rows(min_row=3) for cell in row]
    assert {cell.data_type for cell in cells if isinstance(cell.value, str)} == {"s"}
    evidence(
        "I10",
        "xlsx 내보내기는 같은 값을 문자열 칸(data_type s)으로 써서 시트 XML에 수식(<f>)이 하나도 없다",
        "위험한 이름 6개 모두 값 그대로의 문자열 칸, 시트의 <f> 0개",
        f"위험한 이름 {sum(by_sku[sku] == name.replace(chr(13), chr(10)) for sku, name in dangerous_names.items())}개 모두 값 그대로의 문자열 칸, 시트의 <f> {sheet.count('<f')}개",
    )


def test_number_columns_are_not_neutralized_so_minus_five_stays_a_number():
    columns = (ExportColumn("이름", "text"), ExportColumn("수량", "count"))
    as_of = datetime.datetime(2026, 12, 13, 5, 0, 0, tzinfo=datetime.timezone.utc)

    _, _, csv_rows = read_csv(render_csv(columns, [("-x", -5), (None, None)], as_of))
    _, _, xlsx_rows = read_xlsx(render_xlsx(columns, [("-x", -5), ("=y", 7)], as_of, "시트"))

    assert csv_rows == [["'-x", "-5"], ["", ""]]
    assert xlsx_rows == [["-x", -5], ["=y", 7]]
    assert as_of_text(read_csv(render_csv(columns, [], as_of))[0]) == "2026-12-13 14:00:00 +09:00"


def test_control_characters_xml_cannot_hold_are_dropped_instead_of_failing(admin):
    Product.objects.filter(org_id=ORG_A_ID, sku=MUG).update(name="머그\x01컵\x0b")

    xlsx = read_xlsx(export(admin).content)[2]
    csv_rows = read_csv(export(admin, file_format="csv").content)[2]

    assert next(row for row in xlsx if row[0] == MUG)[1] == "머그컵"
    assert next(row for row in csv_rows if row[0] == MUG)[1] == "머그컵"


# ---------- 한 스냅숏 ----------


@pytest.mark.django_db(transaction=True)
def test_a_write_committed_while_the_file_is_being_made_does_not_reach_the_file(browser, seeded, monkeypatch, evidence):
    sign_in(browser, "admin-a")
    set_stock(TWL, 50, 0)
    original = importexport.render_csv
    seen = {}

    def writer():
        StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=TWL).update(on_hand=999)
        connection.close()

    def slow_render(columns, rows, as_of):
        # 행을 읽기 전에 다른 연결이 수량을 바꿔 커밋한다. 스냅숏은 첫 쿼리(건수)에서 이미 잡혀 있다.
        thread = threading.Thread(target=writer)
        thread.start()
        thread.join()
        seen["committed"] = StockBalance.objects.filter(org_id=ORG_A_ID, product__sku=TWL).first().on_hand
        return original(columns, rows, as_of)

    monkeypatch.setattr(importexport, "render_csv", slow_render)
    response = export(browser, file_format="csv")

    _, _, rows = read_csv(response.content)
    assert next(row for row in rows if row[0] == TWL)[2] == "50"
    assert seen["committed"] == 50  # 같은 스냅숏 안에서는 다른 연결의 커밋이 보이지 않는다.
    # 파일을 만든 뒤의 새 읽기는 바뀐 값이다(기준 시각으로 구분한다).
    assert StockBalance.objects.get(org_id=ORG_A_ID, product__sku=TWL).on_hand == 999
    evidence(
        "I10",
        "파일의 모든 행은 한 스냅숏(REPEATABLE READ)이라 건수를 센 뒤 다른 연결이 커밋한 수량 변경은 그 파일에 들어가지 않는다",
        "파일 실재고 50(커밋 뒤 새 읽기는 999)",
        f"파일 실재고 {next(row for row in rows if row[0] == TWL)[2]}(커밋 뒤 새 읽기는 {StockBalance.objects.get(org_id=ORG_A_ID, product__sku=TWL).on_hand})",
    )

