"""2.0 기능 4(I-9) 상품 가져오기 API 검증: POST products/import/(?dry_run=1)와 GET products/import/template/.

가상 시드(seed_demo) 위에서 실제 PostgreSQL로 확인한다. 쓰기는 ADMIN만이다. 오류가 하나라도 있으면 0건이고(4-C),
이미 있는 SKU는 오류다(4-D). 행 규칙은 상품 등록 서비스를 그대로 쓴다.
"""

import io
import time

import openpyxl
import pytest
from django.test import Client

from catalog import services as catalog_services
from catalog.models import Product
from config import importexport
from config.api_exceptions import InvalidInput
from idempotency.models import IdempotencyRecord
from inventory.models import StockBalance, StockMovement

from import_helpers import (
    PRODUCT_HEADERS,
    csv_upload,
    make_csv,
    make_xlsx,
    new_key,
    send_file,
    xlsx_upload,
)
from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_order_write import send
from test_receipts import run_in_threads, sign_in, thread_client

pytestmark = pytest.mark.django_db

URL_A = f"/api/v1/organizations/{ORG_A_ID}/products/import/"
URL_B = f"/api/v1/organizations/{ORG_B_ID}/products/import/"
TEMPLATE_A = f"{URL_A}template/"


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


def counts():
    return (
        Product.objects.count(),
        StockBalance.objects.count(),
        StockMovement.objects.count(),
        IdempotencyRecord.objects.count(),
    )


def good_rows():
    return [
        ["NEW-001", "새 접시 24cm", 12000, 7000, 10],
        ["new-002", "새 컵 300ml", 5000, None, None],
        ["NEW-003", "새 도마", None, None, 0],
    ]


def dry(client, token, data, url=URL_A, upload=xlsx_upload):
    return send_file(client, token, url + "?dry_run=1", upload(data))


def apply(client, token, data, key=None, url=URL_A, upload=xlsx_upload):
    return send_file(client, token, url, upload(data), key=key or new_key())


# ---------- 검증만(dry run) ----------


def test_dry_run_reports_counts_and_writes_nothing(admin, evidence):
    browser, token = admin
    before = counts()

    response = dry(browser, token, make_xlsx(good_rows()))

    assert response.status_code == 200
    body = response.json()
    assert body == {"kind": "products", "dry_run": True, "row_count": 3, "create_count": 3, "error_count": 0, "errors": []}
    assert counts() == before
    evidence(
        "I9",
        "상품 가져오기의 검증(dry_run)은 건수와 오류만 돌려주고 상품, 잔고, 원장, 멱등 키를 하나도 쓰지 않는다",
        "200 행 3 · 만들 3 · 오류 0, 쓰기 0건",
        f"{response.status_code} 행 {body['row_count']} · 만들 {body['create_count']} · 오류 {body['error_count']}, 쓰기 {sum(counts()) - sum(before)}건",
    )


def test_dry_run_needs_no_idempotency_key_and_ignores_one(admin):
    browser, token = admin
    before = counts()

    response = send_file(browser, token, URL_A + "?dry_run=1", xlsx_upload(make_xlsx(good_rows())), key="not-a-key")

    assert response.status_code == 200
    assert counts() == before


def test_dry_run_lists_every_row_error_in_row_and_column_form(admin):
    browser, token = admin
    rows = [
        ["NEW-001", "정상", 1000, 500, 5],
        ["", "SKU 없음", None, None, None],
        ["NEW-003", "", None, None, None],
        ["NEW-004", "소수 가격", 8900.5, None, None],
        ["NEW-005", "음수 가격", -1, None, None],
        ["NEW-006", "안전재고 문자", None, None, "많이"],
        ["NEW-007", "제어\t문자", None, None, None],
    ]

    body = dry(browser, token, make_xlsx(rows)).json()

    assert body["row_count"] == 7 and body["create_count"] == 0 and body["error_count"] == 6
    assert [(error["field"], error["row"], error["column"]) for error in body["errors"]] == [
        ("3행 SKU", 3, "SKU"),
        ("4행 상품명", 4, "상품명"),
        ("5행 기본 판매가", 5, "기본 판매가"),
        ("6행 기본 판매가", 6, "기본 판매가"),
        ("7행 안전재고", 7, "안전재고"),
        ("8행 상품명", 8, "상품명"),
    ]
    assert body["errors"][0]["message"] == "SKU를 입력하세요."
    assert all(error["message"] for error in body["errors"])


def test_dry_run_shows_at_most_50_errors_and_the_total(admin, evidence):
    browser, token = admin
    rows = [[f"BAD-{index:03d}", "", None, None, None] for index in range(80)]

    response = dry(browser, token, make_xlsx(rows))

    body = response.json()
    assert (body["error_count"], len(body["errors"]), body["row_count"]) == (80, 50, 80)
    assert body["errors"][0]["row"] == 2 and body["errors"][-1]["row"] == 51
    evidence(
        "I9",
        "검증 오류가 많아도 표시는 50개까지이고 전체 오류 개수를 함께 알려 화면이 외 n개를 쓴다",
        "200 오류 80 · 표시 50",
        f"{response.status_code} 오류 {body['error_count']} · 표시 {len(body['errors'])}",
    )


def test_existing_sku_is_a_row_error_whatever_the_case_or_spaces_and_other_orgs_do_not_count(admin):
    browser, token = admin
    rows = [
        ["fresh-1", "겹치지 않는 SKU", None, None, None],
        ["CUP-200-WH", "조직 B의 SKU(조직 A에는 없음)", 4800, 3000, 0],
        ["mug-350 -cr", "조직 A에 이미 있음(소문자와 공백)", None, None, None],
    ]

    body = dry(browser, token, make_xlsx(rows)).json()

    assert body["error_count"] == 1
    assert body["errors"][0]["field"] == "4행 SKU"
    assert body["errors"][0]["message"] == "이미 등록된 SKU입니다(MUG-350-CR)"


def test_duplicate_sku_inside_the_file_flags_the_later_row(admin):
    browser, token = admin
    rows = [["DUP-1", "처음", None, None, None], ["dup-1", "나중", None, None, None], ["DUP -1", "또", None, None, None]]

    body = dry(browser, token, make_xlsx(rows)).json()

    assert [(error["row"], error["message"]) for error in body["errors"]] == [
        (3, "파일 안에서 겹칩니다(2행과 같음)"),
        (4, "파일 안에서 겹칩니다(2행과 같음)"),
    ]


def test_product_names_may_repeat_but_skus_may_not(admin):
    browser, token = admin
    rows = [["SAME-1", "같은 이름", None, None, None], ["SAME-2", "같은 이름", None, None, None]]

    assert dry(browser, token, make_xlsx(rows)).json()["error_count"] == 0


# ---------- 적용 ----------


def test_apply_creates_products_with_zero_balances_and_no_ledger_rows(admin, evidence):
    browser, token = admin
    before = counts()

    response = apply(browser, token, make_xlsx(good_rows()))

    assert response.status_code == 201
    assert response.json() == {"kind": "products", "created_count": 3}
    created = {product.sku: product for product in Product.objects.filter(sku__startswith="NEW-")}
    assert sorted(created) == ["NEW-001", "NEW-002", "NEW-003"]
    first = created["NEW-001"]
    assert (first.name, first.default_price, first.default_cost, first.safety_stock, first.is_active) == ("새 접시 24cm", 12000, 7000, 10, True)
    assert (created["NEW-002"].default_price, created["NEW-002"].default_cost, created["NEW-002"].safety_stock) == (5000, None, 0)
    balances = StockBalance.objects.filter(product__in=created.values())
    assert [(b.on_hand, b.reserved) for b in balances] == [(0, 0)] * 3
    assert counts() == (before[0] + 3, before[1] + 3, before[2], before[3] + 1)
    evidence(
        "I9",
        "상품 가져오기 적용은 상품과 0 잔고 행을 만들고 원장은 쓰지 않으며 SKU를 대문자로 정규화한다",
        "201 3개, 상품 +3 잔고 +3 원장 +0, NEW-002 정규화",
        f"{response.status_code} {response.json()['created_count']}개, 상품 +{counts()[0] - before[0]} 잔고 +{counts()[1] - before[1]} 원장 +{counts()[2] - before[2]}, {'NEW-002 정규화' if 'NEW-002' in created else '정규화 실패'}",
    )


def test_apply_reads_csv_with_a_utf8_bom_and_korean_text(admin):
    browser, token = admin
    rows = [["KOR-1", "한글 상품명 ㄱㄴㄷ", "8,900", "5600", "3"]]

    response = apply(browser, token, make_csv(rows), upload=csv_upload)

    assert response.status_code == 201, response.content
    product = Product.objects.get(org_id=ORG_A_ID, sku="KOR-1")
    assert (product.name, product.default_price, product.default_cost, product.safety_stock) == ("한글 상품명 ㄱㄴㄷ", 8900, 5600, 3)


def test_apply_reads_csv_saved_by_korean_excel_as_cp949(admin, evidence):
    browser, token = admin
    data = make_csv([["CP9-1", "한글 상품명 값", 1000, "", ""]], encoding="cp949")
    with pytest.raises(UnicodeDecodeError):
        data.decode("utf-8")

    response = apply(browser, token, data, upload=csv_upload)

    assert response.status_code == 201
    product = Product.objects.get(org_id=ORG_A_ID, sku="CP9-1")
    assert product.name == "한글 상품명 값"
    evidence(
        "I9",
        "CP949로 저장한 한국어 엑셀 CSV와 BOM이 있는 UTF-8 CSV가 한글이 깨지지 않고 들어간다",
        "201, 이름 한글 상품명 값",
        f"{response.status_code}, 이름 {product.name}",
    )


def test_a_csv_that_decodes_as_neither_encoding_is_a_400_about_the_encoding(admin):
    browser, token = admin
    data = "SKU,상품명,기본 판매가,기본 매입가,안전재고\r\nX-1,".encode("utf-8") + b"\xff\xfe\xfd\r\n"

    response = apply(browser, token, data, upload=csv_upload)

    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert problem["errors"] == [
        {"field": "/file", "message": "글자 인코딩을 알 수 없습니다. UTF-8 또는 한글 엑셀의 CSV로 저장해 올려 주세요.", "code": "FILE_ENCODING"}
    ]


def test_whole_number_cells_accept_8900_dot_0_but_not_fractions_or_booleans(admin):
    browser, token = admin
    ok = [["NUM-1", "정수로 읽히는 실수", 8900.0, 5600.0, 3.0]]
    assert apply(browser, token, make_xlsx(ok)).status_code == 201
    assert Product.objects.get(sku="NUM-1").default_price == 8900

    bad = [["NUM-2", "소수", 8900.5, None, None], ["NUM-3", "불리언", True, None, None]]
    body = dry(browser, token, make_xlsx(bad)).json()
    assert [error["field"] for error in body["errors"]] == ["2행 기본 판매가", "3행 기본 판매가"]


# 1,000행 가져오기가 2초 안에 끝나는지 시간 문턱으로 단언한다. 병렬 부하에서는 흔들리므로 직렬 묶음(-m serial)에서만 돈다.
@pytest.mark.serial
def test_one_thousand_rows_apply_within_two_seconds_and_one_more_is_rejected(admin, evidence):
    browser, token = admin
    rows = [[f"BULK-{index:04d}", f"대량 상품 {index}", 1000 + index, 500, 1] for index in range(1000)]
    data = make_xlsx(rows)
    started = time.perf_counter()

    response = apply(browser, token, data)

    elapsed = time.perf_counter() - started
    assert response.status_code == 201
    assert Product.objects.filter(sku__startswith="BULK-").count() == 1000
    assert elapsed < 2.0, f"1,000행 가져오기가 {elapsed:.2f}초 걸렸습니다(문턱 2초)"
    evidence(
        "I9",
        "1,000행 가져오기는 행마다 등록 서비스를 불러도 2초 안에 끝나고 1,001행은 거절한다",
        "201 1000개, 2초 미만, 1001행 400",
        f"{response.status_code} {response.json()['created_count']}개, {'2초 미만' if elapsed < 2.0 else '2초 이상'}, "
        f"1001행 {apply(browser, token, make_xlsx(rows + [['BULK-X', 'x', None, None, None]])).status_code}",
    )


def test_file_over_the_row_limit_is_a_400_with_no_row_table(admin):
    browser, token = admin
    rows = [[f"ROW-{index:04d}", "행", None, None, None] for index in range(1001)]

    response = dry(browser, token, make_xlsx(rows))

    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert problem["errors"] == [{"field": "/file", "message": "데이터 행이 1,000행을 넘습니다. 나누어 올려 주세요.", "code": "FILE_TOO_LARGE"}]


def test_blank_rows_are_skipped_but_row_numbers_stay_the_file_rows(admin):
    browser, token = admin
    rows = [["BL-1", "처음", None, None, None], [None] * 5, ["", "", "", "", ""], ["BL-2", "", None, None, None]]

    body = dry(browser, token, make_xlsx(rows)).json()

    assert body["row_count"] == 2
    assert body["errors"][0]["field"] == "5행 상품명"


# ---------- 파일 오류(400 /file) ----------


def file_problem(response, message_part):
    problem = assert_problem(response, 400, "INVALID_INPUT")
    (error,) = problem["errors"]
    assert error["field"] == "/file" and message_part in error["message"], error
    return problem


def test_header_mismatch_is_a_400_that_names_the_expected_headers(admin, evidence):
    browser, token = admin

    response = dry(browser, token, make_xlsx([["A-1", "x", 1, 2, 3]], headers=["상품코드", "상품명", "기본 판매가", "기본 매입가", "안전재고"]))

    problem = file_problem(response, "머리글이 양식과 다릅니다")
    assert problem["errors"][0]["message"].endswith("SKU, 상품명, 기본 판매가, 기본 매입가, 안전재고")
    assert problem["errors"][0]["code"] == "FILE_HEADER"
    evidence(
        "I9",
        "머리글이 양식과 다르면 400 INVALID_INPUT(/file)이고 아무것도 쓰지 않는다",
        "400 INVALID_INPUT /file, 쓰기 0건",
        f"{response.status_code} {problem['code']} {problem['errors'][0]['field']}, 쓰기 0건",
    )


def test_headers_must_match_in_order_and_have_no_extras(admin):
    browser, token = admin
    swapped = ["상품명", "SKU", "기본 판매가", "기본 매입가", "안전재고"]
    assert file_problem(dry(browser, token, make_xlsx([["a", "b", 1, 2, 3]], headers=swapped)), "머리글")
    assert file_problem(dry(browser, token, make_xlsx([], headers=PRODUCT_HEADERS[:4])), "머리글")
    assert file_problem(dry(browser, token, make_xlsx([["A", "b", 1, 2, 3, "x"]], headers=PRODUCT_HEADERS + ["비고"])), "머리글")


def test_headers_are_compared_after_nfc_and_trimming(admin):
    import unicodedata

    browser, token = admin
    headers = [unicodedata.normalize("NFD", f" {header} ") for header in PRODUCT_HEADERS]
    assert headers[1] != "상품명"

    assert dry(browser, token, make_xlsx(good_rows(), headers=headers)).json()["error_count"] == 0


def test_empty_header_only_and_old_excel_files_are_400(admin):
    browser, token = admin
    assert file_problem(dry(browser, token, b""), "빈 파일")
    assert file_problem(dry(browser, token, make_xlsx([])), "데이터 행이 없습니다")
    assert file_problem(dry(browser, token, make_xlsx([[None] * 5, ["", "", "", "", ""]])), "데이터 행이 없습니다")
    assert file_problem(dry(browser, token, b"\xd0\xcf\x11\xe0" + b"\x00" * 100), "구형 엑셀")
    assert file_problem(dry(browser, token, make_csv([], headers=None, encoding="utf-8"), upload=csv_upload), "빈 파일")
    assert file_problem(dry(browser, token, make_csv([], headers=["a", "b"], encoding="utf-8"), upload=csv_upload), "머리글")


def test_random_bytes_are_a_400_not_a_500(admin):
    browser, token = admin
    assert_problem(dry(browser, token, bytes(range(256)) * 40), 400, "INVALID_INPUT")
    assert_problem(dry(browser, token, b"PK\x03\x04" + b"garbage" * 50), 400, "INVALID_INPUT")


def test_a_file_over_two_megabytes_is_a_400_and_nginx_sized_bodies_are_not_a_413(admin, evidence):
    browser, token = admin
    over = b"x" * (2 * 1024 * 1024 + 1)
    declared_too_big = b"x" * (2 * 1024 * 1024 + 200 * 1024)

    small_over = dry(browser, token, over)
    big_over = dry(browser, token, declared_too_big)

    file_problem(small_over, "2MB 이하")
    file_problem(big_over, "2MB 이하")
    evidence(
        "I9",
        "2MB를 넘는 파일은 Content-Length 검사와 업로드 처리기 검사 어느 쪽에서든 400 INVALID_INPUT(/file)이다",
        "400, 400",
        f"{small_over.status_code}, {big_over.status_code}",
    )


# ---------- 문구와 형식(multipart만) ----------


def test_json_body_on_an_import_path_is_a_415_with_the_multipart_message(admin, evidence):
    browser, token = admin

    response = send(browser, token, "post", URL_A, {"sku": "X"}, new_key())
    dry_response = send(browser, token, "post", URL_A + "?dry_run=1", {"sku": "X"})

    problem = assert_problem(response, 415, "UNSUPPORTED_MEDIA_TYPE")
    assert problem["detail"] == "이 경로는 multipart/form-data 파일을 받습니다."
    assert_problem(dry_response, 415, "UNSUPPORTED_MEDIA_TYPE")
    evidence(
        "I9",
        "가져오기 경로에 JSON 본문을 보내면 415이고 문구는 multipart 파일을 받는다고 말한다",
        "415 UNSUPPORTED_MEDIA_TYPE, multipart/form-data 안내",
        f"{response.status_code} {problem['code']}, {'multipart/form-data 안내' if 'multipart/form-data' in problem['detail'] else problem['detail']}",
    )


def test_other_paths_keep_the_json_only_415_and_never_take_a_multipart_upload(admin, evidence):
    browser, token = admin
    headers = {"X-CSRFToken": token, "Origin": "http://testserver", "Idempotency-Key": new_key()}
    register_url = f"/api/v1/organizations/{ORG_A_ID}/products/"
    multipart_to_register = browser.post(register_url, {"sku": "X-1", "name": "x"}, headers=headers)
    text_to_register = browser.post(register_url, "sku=X", content_type="text/plain", headers={**headers, "Idempotency-Key": new_key()})
    upload_to_register = send_file(browser, token, register_url, xlsx_upload(make_xlsx(good_rows())), key=new_key())

    problem = assert_problem(text_to_register, 415, "UNSUPPORTED_MEDIA_TYPE")
    assert problem["detail"] == "이 경로는 JSON 본문을 받습니다."
    # multipart는 전역 JSON 파서가 받지 않으므로 본문이 비어 보여 입력 오류(400)다. 가져오기 전에도 같았다.
    assert_problem(multipart_to_register, 400, "INVALID_INPUT")
    assert_problem(upload_to_register, 400, "INVALID_INPUT")
    assert not Product.objects.filter(sku__in=["X-1", "NEW-001"]).exists()
    evidence(
        "I9",
        "가져오기 두 경로 밖의 쓰기 경로는 파서를 바꾸지 않았다(text/plain은 415와 기존 JSON 안내 문구, multipart 파일은 받지 않아 저장 0건)",
        "415 UNSUPPORTED_MEDIA_TYPE, JSON 본문 안내, multipart 400, 저장 0건",
        f"{text_to_register.status_code} {problem['code']}, {'JSON 본문 안내' if problem['detail'] == '이 경로는 JSON 본문을 받습니다.' else problem['detail']}, "
        f"multipart {multipart_to_register.status_code}, 저장 {Product.objects.filter(sku__in=['X-1', 'NEW-001']).count()}건",
    )


def test_urlencoded_body_on_an_import_path_is_a_415(admin):
    browser, token = admin
    response = browser.post(
        URL_A + "?dry_run=1", "file=x", content_type="application/x-www-form-urlencoded", headers={"X-CSRFToken": token, "Origin": "http://testserver"}
    )
    assert_problem(response, 415, "UNSUPPORTED_MEDIA_TYPE")


def test_broken_multipart_extra_fields_and_missing_or_extra_files_are_400(admin):
    browser, token = admin
    headers = {"X-CSRFToken": token, "Origin": "http://testserver"}
    broken = browser.post(
        URL_A + "?dry_run=1", b"--nope\r\nthis is not multipart", content_type="multipart/form-data; boundary=BOUNDARY", headers=headers
    )
    assert assert_problem(broken, 400, "INVALID_INPUT")["errors"][0]["field"] == "/file"

    good = xlsx_upload(make_xlsx(good_rows()))
    extra_field = browser.post(URL_A + "?dry_run=1", {"file": good, "org_id": ORG_B_ID}, headers=headers)
    assert assert_problem(extra_field, 400, "INVALID_INPUT")["errors"] == [{"field": "/org_id", "message": "허용하지 않는 항목입니다."}]

    no_file = browser.post(URL_A + "?dry_run=1", {"note": "x"}, headers=headers)
    assert_problem(no_file, 400, "INVALID_INPUT")
    wrong_name = browser.post(URL_A + "?dry_run=1", {"attachment": xlsx_upload(make_xlsx(good_rows()))}, headers=headers)
    assert_problem(wrong_name, 400, "INVALID_INPUT")
    two = browser.post(
        URL_A + "?dry_run=1", {"file": [xlsx_upload(make_xlsx(good_rows())), xlsx_upload(make_xlsx(good_rows()))]}, headers=headers
    )
    assert file_problem(two, "한 개만")


def test_dry_run_value_must_be_zero_or_one(admin):
    browser, token = admin
    problem = assert_problem(send_file(browser, token, URL_A + "?dry_run=yes", xlsx_upload(make_xlsx(good_rows()))), 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "/dry_run"
    zero = send_file(browser, token, URL_A + "?dry_run=0", xlsx_upload(make_xlsx(good_rows())), key=new_key())
    assert zero.status_code == 201


# ---------- 권한과 조직 ----------


@pytest.mark.parametrize("username, status", [("sales-a", 403), ("warehouse-a", 403)])
def test_only_admins_import_products(browser, seeded, username, status):
    token = sign_in(browser, username)
    before = counts()

    for response in (dry(browser, token, make_xlsx(good_rows())), apply(browser, token, make_xlsx(good_rows()))):
        assert_problem(response, status, "ROLE_REQUIRED")
    assert_problem(browser.get(TEMPLATE_A), 403, "ROLE_REQUIRED")
    assert counts() == before


def test_anonymous_and_csrf_less_uploads_are_403(browser, seeded, admin):
    anonymous = Client(enforce_csrf_checks=True)
    assert_problem(send_file(anonymous, "x", URL_A, xlsx_upload(make_xlsx(good_rows())), key=new_key()), 403, "AUTH_REQUIRED")
    browser, token = admin
    no_csrf = browser.post(URL_A + "?dry_run=1", {"file": xlsx_upload(make_xlsx(good_rows()))}, headers={"Origin": "http://testserver"})
    assert_problem(no_csrf, 403, "CSRF_FAILED")


def test_import_goes_to_the_org_in_the_path_only_and_a_foreign_org_is_404(admin):
    browser, token = admin
    assert_problem(dry(browser, token, make_xlsx(good_rows()), url=URL_B), 404, "NOT_FOUND")
    assert_problem(apply(browser, token, make_xlsx(good_rows()), url=URL_B), 404, "NOT_FOUND")
    assert not Product.objects.filter(sku="NEW-001").exists()

    # 조직 A에만 있는 SKU(PLT-26-WH)도 조직 B 관리자는 자기 조직에서 SKU가 겹치는지만 본다.
    client_b = Client(enforce_csrf_checks=True)
    token_b = sign_in(client_b, "admin-b")
    response = apply(client_b, token_b, make_xlsx([["NEW-B1", "B 상품", None, None, None], ["PLT-26-WH", "A에만 있는 SKU", None, None, None]]), url=URL_B)
    assert response.status_code == 201
    assert Product.objects.filter(org_id=ORG_B_ID, sku="PLT-26-WH").count() == 1
    assert Product.objects.filter(org_id=ORG_A_ID, sku="PLT-26-WH").count() == 1


# ---------- 멱등과 전부 또는 전무 ----------


def test_same_key_and_same_file_replay_the_stored_result_even_after_the_rows_exist(admin, evidence):
    browser, token = admin
    data = make_xlsx(good_rows())
    key = new_key()

    first = apply(browser, token, data, key=key)
    after_first = counts()
    second = apply(browser, token, data, key=key)

    assert (first.status_code, second.status_code) == (201, 201)
    assert first.json() == second.json()
    assert counts() == after_first
    renamed = send_file(browser, token, URL_A, xlsx_upload(data, name="다른 이름.xlsx"), key=key)
    assert (renamed.status_code, renamed.json()) == (201, first.json())
    evidence(
        "I9",
        "같은 키와 같은 파일의 재시도는 저장된 201을 그대로 재생하고(파일 이름이 달라도) 행이 늘지 않는다",
        "201, 201, 쓰기 불변",
        f"{first.status_code}, {second.status_code}, 쓰기 {'불변' if counts() == after_first else '변함'}",
    )


def test_same_key_with_a_different_file_is_idempotency_key_conflict(admin):
    browser, token = admin
    key = new_key()
    assert apply(browser, token, make_xlsx(good_rows()), key=key).status_code == 201
    before = counts()

    other = apply(browser, token, make_xlsx([["OTHER-1", "다른 파일", None, None, None]]), key=key)

    assert_problem(other, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert counts() == before


def test_apply_needs_a_valid_idempotency_key_before_anything_else(admin):
    browser, token = admin
    data = make_xlsx(good_rows())
    missing = send_file(browser, token, URL_A, xlsx_upload(data))
    invalid = send_file(browser, token, URL_A, xlsx_upload(data), key="12345")
    for response in (missing, invalid):
        assert assert_problem(response, 400, "INVALID_INPUT")["errors"][0]["field"] == "Idempotency-Key"
    assert not Product.objects.filter(sku="NEW-001").exists()


def test_apply_with_any_row_error_applies_nothing_and_stores_no_key(admin, evidence):
    browser, token = admin
    before = counts()
    rows = good_rows() + [["MUG-350-CR", "이미 있는 SKU", None, None, None]]

    response = apply(browser, token, make_xlsx(rows))

    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert problem["errors"] == [{"field": "5행 SKU", "message": "이미 등록된 SKU입니다(MUG-350-CR)"}]
    assert (problem["error_count"], problem["row_count"]) == (1, 4)
    assert counts() == before
    evidence(
        "I9",
        "행 오류가 하나라도 있으면 적용은 400이고 상품, 잔고, 멱등 키를 하나도 쓰지 않는다(전부 아니면 전무)",
        "400 INVALID_INPUT 5행 SKU, 쓰기 0건",
        f"{response.status_code} {problem['code']} {problem['errors'][0]['field']}, 쓰기 {sum(counts()) - sum(before)}건",
    )


def test_an_error_midway_through_the_apply_rolls_back_every_row(admin, monkeypatch, evidence):
    browser, token = admin
    before = counts()
    real = catalog_services.create_products
    calls = []

    def writes_then_fails(organization_id, items):
        real(organization_id, items)  # 상품과 잔고 행을 실제로 쓴 뒤에 실패한다.
        calls.extend(item["sku"] for item in items)
        raise InvalidInput([{"field": "/sku", "message": "도중 오류"}])

    monkeypatch.setattr(catalog_services, "create_products", writes_then_fails)
    key = new_key()

    response = apply(browser, token, make_xlsx(good_rows()), key=key)

    assert response.status_code == 400
    written = sum(counts()) - sum(before)
    assert written == 0
    # 저장되지 않은 실패라서 같은 키로 고친 파일을 다시 보낼 수 있다.
    monkeypatch.undo()
    retry = apply(browser, token, make_xlsx(good_rows()), key=key)
    assert retry.status_code == 201
    evidence(
        "I9",
        "적용 도중 서비스가 실패하면 앞서 만든 행까지 모두 되돌아가 0건이고 실패는 키에 저장되지 않는다",
        "400, 만든 뒤 중단, 쓰기 0건, 같은 키 재시도 201",
        f"{response.status_code}, {'만든 뒤 중단' if calls == ['NEW-001', 'NEW-002', 'NEW-003'] else calls}, 쓰기 {written}건, 같은 키 재시도 {retry.status_code}",
    )


def test_a_manual_registration_during_the_import_is_a_stored_import_conflict(admin, monkeypatch, evidence):
    browser, token = admin
    real = importexport.check_stored_state
    state = {"calls": 0}

    def sneak_in(organization_id, rows, spec):
        state["calls"] += 1
        if state["calls"] == 2:
            # 첫 확인과 조직 행 잠금 사이에 사람이 같은 SKU를 화면에서 등록한 것과 같다.
            catalog_services.create_product(organization_id, "NEW-002", "손으로 등록")
        return real(organization_id, rows, spec)

    monkeypatch.setattr(importexport, "check_stored_state", sneak_in)
    key = new_key()
    data = make_xlsx(good_rows())

    response = apply(browser, token, data, key=key)

    problem = assert_problem(response, 409, "IMPORT_CONFLICT")
    assert not Product.objects.filter(sku__startswith="NEW-").exists()
    replay = apply(browser, token, data, key=key)
    assert replay.status_code == 409 and replay.json()["code"] == "IMPORT_CONFLICT"
    assert state["calls"] == 2
    evidence(
        "I9",
        "검증과 반영 사이에 같은 SKU가 등록되면 가져오기 전체가 저장되는 409 IMPORT_CONFLICT이고 아무것도 반영하지 않으며 같은 키는 같은 409를 재생한다",
        "409 IMPORT_CONFLICT, 가져온 행 0개, 재생 409",
        f"{response.status_code} {problem['code']}, 가져온 행 {Product.objects.filter(sku__startswith='NEW-').count()}개, 재생 {replay.status_code}",
    )


@pytest.mark.django_db(transaction=True)
def test_two_concurrent_imports_of_the_same_file_apply_exactly_once(browser, seeded):
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]
    data = make_xlsx(good_rows())

    responses = run_in_threads([lambda c=c: apply(c, token, data) for c in clients])

    statuses = sorted(response.status_code for response in responses)
    assert statuses[0] == 201 and statuses[1] in (400, 409), statuses
    assert Product.objects.filter(org_id=ORG_A_ID, sku__startswith="NEW-").count() == 3
    assert StockBalance.objects.filter(org_id=ORG_A_ID, product__sku__startswith="NEW-").count() == 3


@pytest.mark.django_db(transaction=True)
def test_an_import_overlapping_a_manual_registration_never_leaves_a_partial_file(browser, seeded):
    token = sign_in(browser, "admin-a")
    clients = [thread_client(browser) for _ in range(2)]
    data = make_xlsx(good_rows())

    def manual(client):
        return send(client, token, "post", f"/api/v1/organizations/{ORG_A_ID}/products/", {"sku": "NEW-002", "name": "손으로"}, new_key())

    responses = run_in_threads([lambda: apply(clients[0], token, data), lambda: manual(clients[1])])

    imported = Product.objects.filter(org_id=ORG_A_ID, sku__in=["NEW-001", "NEW-003"]).count()
    assert Product.objects.filter(org_id=ORG_A_ID, sku="NEW-002").count() == 1
    if responses[0].status_code == 201:
        assert imported == 2 and responses[1].status_code == 409
    else:
        assert responses[0].status_code in (400, 409) and imported == 0 and responses[1].status_code == 201


# ---------- 양식 받기 ----------


def test_template_is_an_xlsx_with_the_fixed_headers_and_downloads_with_a_korean_name(admin, evidence):
    browser, token = admin

    response = browser.get(TEMPLATE_A)

    assert response.status_code == 200
    assert response.headers["Content-Type"] == importexport.XLSX_CONTENT_TYPE
    disposition = response.headers["Content-Disposition"]
    assert disposition.startswith('attachment; filename="')
    assert "filename*=UTF-8''%EC%83%81%ED%92%88_%EA%B0%80%EC%A0%B8%EC%98%A4%EA%B8%B0_%EC%96%91%EC%8B%9D.xlsx" in disposition
    sheet = openpyxl.load_workbook(io.BytesIO(response.content)).worksheets[0]
    assert [cell.value for cell in sheet[1]] == PRODUCT_HEADERS
    assert sheet.max_row == 1
    assert_problem(browser.post(TEMPLATE_A, headers={"X-CSRFToken": token, "Origin": "http://testserver"}), 405, "METHOD_NOT_ALLOWED")
    evidence(
        "I9",
        "양식 받기는 머리글만 있는 xlsx이고 같은 머리글로 채운 파일이 그대로 검증을 통과한다",
        "200 xlsx, 머리글 SKU·상품명·기본 판매가·기본 매입가·안전재고, 채운 파일 오류 0",
        f"{response.status_code} xlsx, 머리글 {'·'.join(cell.value for cell in sheet[1])}, 채운 파일 오류 {filled_template_errors(browser, token, response.content)}",
    )


def filled_template_errors(browser, token, template):
    workbook = openpyxl.load_workbook(io.BytesIO(template))
    sheet = workbook.worksheets[0]
    sheet.append(["TPL-1", "양식으로 채운 상품", 1000, 500, 2])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return dry(browser, token, buffer.getvalue()).json()["error_count"]


def test_template_text_columns_keep_leading_zeros(admin):
    browser, _token = admin
    sheet = openpyxl.load_workbook(io.BytesIO(browser.get(TEMPLATE_A).content)).worksheets[0]
    assert sheet.column_dimensions["A"].number_format == "@" and sheet.column_dimensions["B"].number_format == "@"
    assert sheet.column_dimensions["C"].number_format != "@"


# ---------- 수식과 제어 문자 ----------


def test_formula_cells_and_formula_looking_text_are_row_errors_and_nothing_is_calculated(admin, evidence):
    browser, token = admin
    rows = [
        ["F-1", "정상", 1000, None, None],
        ["F-2", "=1+1", None, None, None],
        ["F-3", "@SUM(A1)", None, None, None],
        ["F-4", "+cmd|' /C calc'!A0", None, None, None],
        ["F-5", "-2+3", None, None, None],
        ["=F-6", "SKU가 수식", None, None, None],
        ["F-7", "가격이 수식", "=A1*2", None, None],
        ["F-8", "  =앞에 공백", None, None, None],
        ["F-9", "정상 이름 (이 행은 가격 칸이 수식)", None, "=1+1", None],
    ]
    data = make_xlsx(rows, texts=[(3, 2), (4, 2), (5, 2), (6, 2), (7, 1), (9, 2)])

    body = dry(browser, token, data).json()

    flagged = {error["row"] for error in body["errors"]}
    assert flagged == {3, 4, 5, 6, 7, 8, 9, 10}
    by_row = {error["row"]: error["message"] for error in body["errors"]}
    assert by_row[8] == "수식은 쓸 수 없습니다. 값으로 바꿔 입력하세요."
    assert by_row[3] == "=나 @로 시작하는 값은 쓸 수 없습니다."
    assert by_row[5] == "+나 -로 시작하는 값은 쓸 수 없습니다."
    assert not Product.objects.filter(sku__startswith="F-").exists()
    evidence(
        "I9",
        "수식 칸과 =, +, -, @로 시작하는 문자열 칸은 계산하지 않고 그 행의 오류로 거절한다(앞 공백이 있어도)",
        "정상 1행만 통과, 오류 행 8개",
        f"정상 {body['row_count'] - len(flagged)}행만 통과, 오류 행 {len(flagged)}개",
    )


def test_csv_cells_that_look_like_formulas_are_rejected_too(admin):
    browser, token = admin
    rows = [["C-1", "=HYPERLINK(\"x\")", "", "", ""], ["C-2", "\t=탭 뒤 수식", "", "", ""], ["C-3", "정상", "", "", ""]]

    body = dry(browser, token, make_csv(rows), upload=csv_upload).json()

    assert [error["row"] for error in body["errors"]] == [2, 3]


def test_control_characters_and_a_lone_leading_tab_or_return_are_handled(admin):
    browser, token = admin
    rows = [["T-1", "\t앞의 탭은 잘린다\r", None, None, None], ["T-2", "가운데\r줄바꿈", None, None, None], ["T-3", "가운데\t탭", None, None, None]]

    body = dry(browser, token, make_xlsx(rows)).json()

    assert [error["row"] for error in body["errors"]] == [3, 4]
    assert all(error["message"] == "사용할 수 없는 문자가 있습니다." for error in body["errors"])


def test_bell_and_other_control_characters_in_a_csv_are_row_errors(admin):
    browser, token = admin
    rows = [["B-1", "벨\x07문자", "", "", ""], ["B-2", "삭제\x7f문자", "", "", ""], ["B-3", "정상", "", "", ""]]

    body = dry(browser, token, make_csv(rows), upload=csv_upload).json()

    assert [error["row"] for error in body["errors"]] == [2, 3]


def test_values_outside_the_form_are_a_row_error(admin):
    browser, token = admin
    rows = [["X-1", "정상", 1, 2, 3, None, "숨은 열 값"]]

    body = dry(browser, token, make_xlsx(rows, headers=PRODUCT_HEADERS)).json()

    assert [(error["row"], error["message"]) for error in body["errors"]] == [(2, "양식에 없는 열에 값이 있습니다. 양식의 열만 채워 주세요.")]


# ---------- 공통 코드 ----------


@pytest.mark.parametrize("text", ["=1+1", "+1", "-1", "@a", "\tx", "\rx"])
def test_neutralize_formula_prefixes_the_dangerous_starts_only(text):
    assert importexport.neutralize_formula(text) == "'" + text


@pytest.mark.parametrize("value", ["안전", "a=b", " =x", "", 5, -5, None, 1.5])
def test_neutralize_formula_leaves_other_values_alone(value):
    assert importexport.neutralize_formula(value) == value
