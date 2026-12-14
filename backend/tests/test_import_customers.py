"""2.0 기능 4(I-9) 거래처 가져오기 API 검증: POST customers/import/(?dry_run=1)와 GET customers/import/template/.

상품 가져오기(test_import_products.py)와 같은 틀이고 다른 점만 확인한다: 쓰기는 ADMIN과 SALES이고, 이름은 대소문자를 구별해 유일하며,
연락처 메모는 전화번호 모양의 +, -로 시작하는 값을 받는다.
"""

import io
import time

import openpyxl
import pytest

from customers import services as customer_services
from customers.models import Customer
from idempotency.models import IdempotencyRecord

from import_helpers import CUSTOMER_HEADERS, csv_upload, make_csv, make_xlsx, new_key, send_file, xlsx_upload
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

URL_A = f"/api/v1/organizations/{ORG_A_ID}/customers/import/"
URL_B = f"/api/v1/organizations/{ORG_B_ID}/customers/import/"
TEMPLATE_A = f"{URL_A}template/"


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


def counts():
    return Customer.objects.count(), IdempotencyRecord.objects.count()


def good_rows():
    return [
        ["새봄상사", "김담당", "평일 오전 전화"],
        ["가을유통", None, "+82-10-1234-5678"],
        ["겨울마트", "이담당", None],
    ]


def dry(client, token, data, url=URL_A, upload=xlsx_upload):
    return send_file(client, token, url + "?dry_run=1", upload(data))


def apply(client, token, data, key=None, url=URL_A, upload=xlsx_upload):
    return send_file(client, token, url, upload(data), key=key or new_key())


def test_dry_run_reports_counts_and_writes_nothing(admin):
    browser, token = admin
    before = counts()

    response = dry(browser, token, make_xlsx(good_rows(), headers=CUSTOMER_HEADERS))

    assert response.json() == {"kind": "customers", "dry_run": True, "row_count": 3, "create_count": 3, "error_count": 0, "errors": []}
    assert counts() == before


def test_apply_creates_customers_with_empty_strings_for_blank_optionals(admin, evidence):
    browser, token = admin
    before = counts()

    response = apply(browser, token, make_xlsx(good_rows(), headers=CUSTOMER_HEADERS))

    assert response.status_code == 201
    assert response.json() == {"kind": "customers", "created_count": 3}
    rows = {c.name: c for c in Customer.objects.filter(name__in=["새봄상사", "가을유통", "겨울마트"])}
    assert (rows["새봄상사"].contact_name, rows["새봄상사"].contact_memo, rows["새봄상사"].is_active) == ("김담당", "평일 오전 전화", True)
    assert (rows["가을유통"].contact_name, rows["가을유통"].contact_memo) == ("", "+82-10-1234-5678")
    assert (rows["겨울마트"].contact_name, rows["겨울마트"].contact_memo) == ("이담당", "")
    assert counts() == (before[0] + 3, before[1] + 1)
    evidence(
        "I9",
        "거래처 가져오기 적용은 거래처를 만들고 비운 담당자와 메모는 빈 문자열로 두며 전화번호 모양의 +로 시작하는 메모를 받는다",
        "201 3개, 거래처 +3, 메모 +82-10-1234-5678",
        f"{response.status_code} {response.json()['created_count']}개, 거래처 +{counts()[0] - before[0]}, 메모 {rows['가을유통'].contact_memo}",
    )


def test_names_are_case_sensitive_so_abc_and_abc_lowercase_both_import(admin):
    browser, token = admin
    rows = [["ABC상사", None, None], ["abc상사", None, None]]

    assert apply(browser, token, make_xlsx(rows, headers=CUSTOMER_HEADERS)).status_code == 201
    again = dry(browser, token, make_xlsx([["ABC상사", None, None]], headers=CUSTOMER_HEADERS)).json()
    assert [(e["field"], e["message"]) for e in again["errors"]] == [("2행 이름", "이미 등록된 거래처입니다(ABC상사)")]


def test_existing_and_repeated_names_are_row_errors_and_other_orgs_do_not_count(admin):
    browser, token = admin
    rows = [
        ["미소유통(가상)", None, None],  # 조직 B에만 있는 이름
        ["해든유통(가상)", None, None],  # 조직 A에 있음
        ["반복상사", None, None],
        ["반복상사", None, None],
    ]

    body = dry(browser, token, make_xlsx(rows, headers=CUSTOMER_HEADERS)).json()

    assert [(error["row"], error["message"]) for error in body["errors"]] == [
        (3, "이미 등록된 거래처입니다(해든유통(가상))"),
        (5, "파일 안에서 겹칩니다(4행과 같음)"),
    ]


def test_row_rules_come_from_the_registration_rules(admin):
    browser, token = admin
    rows = [
        ["", "이름 없음", None],
        ["너무 긴 담당자", "가" * 101, None],
        ["너무 긴 메모", None, "나" * 501],
        ["제어\t문자", None, None],
        ["=수식", None, None],
        ["메모 수식", None, "=1+1"],
        ["메모 빼기", None, "-5 할인"],
    ]

    body = dry(browser, token, make_xlsx(rows, headers=CUSTOMER_HEADERS)).json()

    assert [(e["field"]) for e in body["errors"]] == ["2행 이름", "3행 담당자", "4행 연락처 메모", "5행 이름", "6행 이름", "7행 연락처 메모", "8행 연락처 메모"]
    assert body["errors"][1]["message"] == "담당자은(는) 100자 이하로 입력하세요."


def test_phone_looking_memos_with_a_sign_pass(admin):
    browser, token = admin
    ok = [["전화1", None, "+82 10-1234-5678"], ["전화2", None, "-1234 (02)"]]
    assert dry(browser, token, make_xlsx(ok, headers=CUSTOMER_HEADERS)).json()["error_count"] == 0


def test_csv_works_for_customers_in_both_encodings(admin):
    browser, token = admin
    assert apply(browser, token, make_csv([["한글상사", "담당", "메모"]], headers=CUSTOMER_HEADERS), upload=csv_upload).status_code == 201
    cp949 = make_csv([["엑셀상사", "담당", "메모"]], headers=CUSTOMER_HEADERS, encoding="cp949")
    assert apply(browser, token, cp949, upload=csv_upload).status_code == 201
    assert Customer.objects.filter(org_id=ORG_A_ID, name__in=["한글상사", "엑셀상사"]).count() == 2


@pytest.mark.parametrize("username, status", [("admin-a", 201), ("sales-a", 201), ("warehouse-a", 403)])
def test_admins_and_sales_import_customers_but_warehouse_cannot(browser, seeded, username, status):
    token = sign_in(browser, username)
    before = counts()

    response = apply(browser, token, make_xlsx(good_rows(), headers=CUSTOMER_HEADERS))

    if status == 403:
        assert_problem(response, 403, "ROLE_REQUIRED")
        assert_problem(dry(browser, token, make_xlsx(good_rows(), headers=CUSTOMER_HEADERS)), 403, "ROLE_REQUIRED")
        assert_problem(browser.get(TEMPLATE_A), 403, "ROLE_REQUIRED")
        assert counts() == before
    else:
        assert response.status_code == status
        assert browser.get(TEMPLATE_A).status_code == 200


def test_a_foreign_org_path_is_404_and_each_org_keeps_its_own_names(admin):
    browser, token = admin
    assert_problem(apply(browser, token, make_xlsx(good_rows(), headers=CUSTOMER_HEADERS), url=URL_B), 404, "NOT_FOUND")
    assert not Customer.objects.filter(name="새봄상사").exists()


# 1,000행 가져오기가 2초 안에 끝나는지 시간 문턱으로 단언한다. 병렬 부하에서는 흔들리므로 직렬 묶음(-m serial)에서만 돈다.
@pytest.mark.serial
def test_one_thousand_rows_apply_within_two_seconds(admin):
    browser, token = admin
    rows = [[f"대량 거래처 {index}", "담당", "메모"] for index in range(1000)]
    data = make_xlsx(rows, headers=CUSTOMER_HEADERS)
    started = time.perf_counter()

    response = apply(browser, token, data)

    elapsed = time.perf_counter() - started
    assert response.status_code == 201 and Customer.objects.filter(name__startswith="대량 거래처").count() == 1000
    assert elapsed < 2.0, f"1,000행 가져오기가 {elapsed:.2f}초 걸렸습니다(문턱 2초)"


def test_replay_conflict_key_and_all_or_nothing(admin, monkeypatch):
    browser, token = admin
    data = make_xlsx(good_rows(), headers=CUSTOMER_HEADERS)
    key = new_key()
    first = apply(browser, token, data, key=key)
    after = counts()
    second = apply(browser, token, data, key=key)
    assert (first.status_code, second.status_code, first.json() == second.json(), counts() == after) == (201, 201, True, True)
    assert_problem(apply(browser, token, make_xlsx([["다른상사", None, None]], headers=CUSTOMER_HEADERS), key=key), 409, "IDEMPOTENCY_KEY_CONFLICT")

    before = counts()
    bad = apply(browser, token, make_xlsx([["좋은상사", None, None], ["해든유통(가상)", None, None]], headers=CUSTOMER_HEADERS))
    assert bad.status_code == 400 and counts() == before


def test_a_manual_registration_during_the_import_is_a_stored_import_conflict(admin, monkeypatch):
    from config import importexport

    browser, token = admin
    real = importexport.check_stored_state
    state = {"calls": 0}

    def sneak_in(organization_id, rows, spec):
        state["calls"] += 1
        if state["calls"] == 2:
            customer_services.create_customer(organization_id, "가을유통", "", "")
        return real(organization_id, rows, spec)

    monkeypatch.setattr(importexport, "check_stored_state", sneak_in)
    key = new_key()
    data = make_xlsx(good_rows(), headers=CUSTOMER_HEADERS)

    assert_problem(apply(browser, token, data, key=key), 409, "IMPORT_CONFLICT")
    assert not Customer.objects.filter(name__in=["새봄상사", "겨울마트"]).exists()
    assert apply(browser, token, data, key=key).json()["code"] == "IMPORT_CONFLICT"


def test_a_service_level_name_conflict_during_the_write_is_also_import_conflict(admin, monkeypatch):
    browser, token = admin
    real = customer_services.create_customers

    def conflicts_after_writing(organization_id, items):
        real(organization_id, items)
        raise customer_services.DeterministicConflict("CUSTOMER_NAME_ALREADY_EXISTS")

    monkeypatch.setattr(customer_services, "create_customers", conflicts_after_writing)
    before = counts()

    response = apply(browser, token, make_xlsx(good_rows(), headers=CUSTOMER_HEADERS))

    assert_problem(response, 409, "IMPORT_CONFLICT")
    assert counts()[0] == before[0]


def test_template_has_the_customer_headers(admin):
    browser, _token = admin

    response = browser.get(TEMPLATE_A)

    assert response.status_code == 200
    assert "filename*=UTF-8''%EA%B1%B0%EB%9E%98%EC%B2%98_" in response.headers["Content-Disposition"]
    sheet = openpyxl.load_workbook(io.BytesIO(response.content)).worksheets[0]
    assert [cell.value for cell in sheet[1]] == CUSTOMER_HEADERS
    assert sheet.max_row == 1


def test_json_body_is_a_415_with_the_multipart_message(admin):
    from test_order_write import send

    browser, token = admin
    problem = assert_problem(send(browser, token, "post", URL_A, {"name": "x"}, new_key()), 415, "UNSUPPORTED_MEDIA_TYPE")
    assert problem["detail"] == "이 경로는 multipart/form-data 파일을 받습니다."
