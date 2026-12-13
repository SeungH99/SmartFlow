"""가져오기 테스트 공용 도구. 악성 파일은 모두 여기서 코드로 만든다(저장소에 바이너리를 넣지 않는다)."""

import csv
import io
import uuid
import zipfile

import openpyxl
from django.core.files.uploadedfile import SimpleUploadedFile

from config.importexport import XLSX_CONTENT_TYPE

PRODUCT_HEADERS = ["SKU", "상품명", "기본 판매가", "기본 매입가", "안전재고"]
CUSTOMER_HEADERS = ["이름", "담당자", "연락처 메모"]


def make_xlsx(rows, headers=PRODUCT_HEADERS, *, formulas=(), texts=()):
    """xlsx 바이트. rows는 값 목록의 목록이다. formulas는 수식으로 쓸 (행, 열) 쌍(1부터, 머리글이 1행), texts는 =로 시작해도 문자열로 고정할 쌍."""
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    if headers is not None:
        sheet.append(headers)
    for row in rows:
        sheet.append(row)
    for row, column in texts:
        sheet.cell(row=row, column=column).data_type = "s"
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def make_csv(rows, headers=PRODUCT_HEADERS, *, encoding="utf-8-sig"):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    if headers is not None:
        writer.writerow(headers)
    writer.writerows(rows)
    return buffer.getvalue().encode(encoding)


def rewrite_zip(data, replace=None, extra=None, drop=()):
    """xlsx(zip)의 항목을 바꾼 새 zip을 만든다. replace는 {이름: 바이트}, extra는 더할 {이름: 바이트}다."""
    replace = replace or {}
    source = zipfile.ZipFile(io.BytesIO(data))
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as target:
        for info in source.infolist():
            if info.filename in drop:
                continue
            target.writestr(info.filename, replace.get(info.filename, source.read(info)))
        for name, body in (extra or {}).items():
            target.writestr(name, body)
    return output.getvalue()


def sheet_xml_name(data):
    names = [name for name in zipfile.ZipFile(io.BytesIO(data)).namelist() if name.startswith("xl/worksheets/")]
    return names[0]


def xlsx_upload(data, name="목록.xlsx"):
    return SimpleUploadedFile(name, data, content_type=XLSX_CONTENT_TYPE)


def csv_upload(data, name="목록.csv"):
    return SimpleUploadedFile(name, data, content_type="text/csv")


def send_file(client, token, url, upload, key=None, **extra_headers):
    """multipart로 파일 한 개를 올린다(필드 이름 file). 키를 주면 Idempotency-Key 헤더를 붙인다."""
    headers = {"X-CSRFToken": token, "Origin": "http://testserver", **extra_headers}
    if key is not None:
        headers["Idempotency-Key"] = key
    return client.post(url, {"file": upload}, headers=headers)


def new_key():
    return str(uuid.uuid4())
