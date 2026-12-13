"""2.0 기능 4(I-9) 가져오기 보안 시험: 압축 폭탄, 외부 엔티티(XXE), 행 수 속임, 업로드 처리기.

악성 파일은 전부 이 시험이 코드로 만든다(저장소에 바이너리를 넣지 않는다). 방어는 config/importexport.py의 머리말 순서대로다.
각 시험은 400 INVALID_INPUT(/file)이고 상품이 하나도 생기지 않으며 응답에 파일 내용이 새지 않는지를 본다.
"""

import io
import os
import struct
import warnings
import zipfile

import pytest
from django.conf import settings
from django.core.files.uploadhandler import StopUpload

from catalog.models import Product
from config import importexport
from config.api_exceptions import InvalidInput
from catalog.views import PRODUCT_IMPORT_COLUMNS

from import_helpers import csv_upload, make_csv, make_xlsx, rewrite_zip, send_file, sheet_xml_name, xlsx_upload
from test_auth import (  # noqa: F401
    ORG_A_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    seeded,
)
from test_receipts import sign_in

pytestmark = pytest.mark.django_db

URL_A = f"/api/v1/organizations/{ORG_A_ID}/products/import/"
ROWS = [["SEC-1", "보안 시험", 1000, 500, 1]]


@pytest.fixture
def admin(browser, seeded):
    return browser, sign_in(browser, "admin-a")


def base():
    return make_xlsx(ROWS)


def read(data):
    return importexport.read_sheet_rows(data, PRODUCT_IMPORT_COLUMNS)


def rejected(data):
    """read_sheet_rows가 /file 오류(400)로 거절하는지 보고 문구를 돌려준다."""
    with pytest.raises(InvalidInput) as raised:
        read(data)
    (error,) = raised.value.errors
    assert error["field"] == "/file"
    return error["message"]


def over_http(admin, data, upload=xlsx_upload):
    browser, token = admin
    response = send_file(browser, token, URL_A + "?dry_run=1", upload(data))
    problem = assert_problem(response, 400, "INVALID_INPUT")
    assert problem["errors"][0]["field"] == "/file"
    assert not Product.objects.filter(sku="SEC-1").exists()
    return response, problem


def patch_central_directory(data, offset, packer, value):
    """zip 중앙 디렉터리 항목마다 시작에서 offset 바이트 뒤의 값을 바꾼다(선언을 속인 파일을 만든다)."""
    out = bytearray(data)
    position = 0
    while True:
        position = out.find(b"PK\x01\x02", position)
        if position < 0:
            return bytes(out)
        struct.pack_into(packer, out, position + offset, value)
        position += 4


# ---------- 압축 폭탄 ----------


def test_a_member_that_unpacks_past_the_per_entry_cap_is_refused_before_openpyxl(admin, evidence):
    data = rewrite_zip(base(), extra={"xl/worksheets/bomb.xml": b"\x00" * (15 * 1024 * 1024)})
    assert len(data) < settings.IMPORT_MAX_FILE_BYTES  # 압축 파일은 작아서 크기 한도를 지난다. 해제 크기를 따로 막아야 한다.

    response, problem = over_http(admin, data)

    assert "압축을 풀면 너무 큽니다" in problem["errors"][0]["message"]
    evidence(
        "I9",
        "압축하면 작지만 풀면 15MB인 xlsx(압축 폭탄)는 openpyxl에 넘기기 전에 400으로 거절한다",
        "400 INVALID_INPUT /file, 상품 0개",
        f"{response.status_code} {problem['code']} {problem['errors'][0]['field']}, 상품 {Product.objects.filter(sku='SEC-1').count()}개",
    )


def test_a_member_with_an_absurd_compression_ratio_is_refused_even_under_the_cap():
    data = rewrite_zip(base(), extra={"xl/worksheets/padding.xml": b"\x00" * (5 * 1024 * 1024)})

    assert "압축률" in rejected(data)


def test_total_unpacked_size_is_capped_across_members():
    members = {f"xl/worksheets/part{index}.xml": os.urandom(7 * 1024 * 1024) for index in range(3)}
    output = io.BytesIO()
    source = zipfile.ZipFile(io.BytesIO(base()))
    with zipfile.ZipFile(output, "w", zipfile.ZIP_STORED) as archive:
        for info in source.infolist():
            archive.writestr(info.filename, source.read(info))
        for name, body in members.items():
            archive.writestr(name, body)

    assert "압축을 풀면 너무 큽니다" in rejected(output.getvalue())


def test_too_many_entries_are_refused():
    extra = {f"xl/extra/{index}.xml": b"<a/>" for index in range(importexport.ZIP_MAX_ENTRIES)}

    assert "구조가 너무 복잡" in rejected(rewrite_zip(base(), extra=extra))


def test_a_member_whose_declared_size_lies_cannot_unpack_more_than_declared():
    data = rewrite_zip(base(), extra={"xl/worksheets/liar.xml": b"A" * 100_000})
    # 중앙 디렉터리의 압축 해제 크기(오프셋 24)를 100바이트로 속인다. zipfile은 선언한 만큼만 풀고 CRC가 틀려 거절한다.
    forged = patch_central_directory(data, 24, "<I", 100)

    assert "읽을 수 없습니다" in rejected(forged)


def test_a_corrupt_compressed_stream_is_a_400_not_a_500(admin):
    data = base()
    archive = zipfile.ZipFile(io.BytesIO(data))
    info = archive.getinfo(sheet_xml_name(data))
    start = info.header_offset + 30 + len(info.filename.encode("utf-8")) + len(info.extra)
    corrupt = bytearray(data)
    for index in range(start, start + 12):
        corrupt[index] ^= 0xFF

    over_http(admin, bytes(corrupt))


def test_encrypted_members_are_refused():
    forged = patch_central_directory(base(), 8, "<H", 0x1)

    assert "암호" in rejected(forged)


@pytest.mark.parametrize(
    "name",
    ["xl/vbaProject.bin", "xl/externalLinks/externalLink1.xml", "xl/connections.xml", "xl/embeddings/oleObject1.bin", "xl/activeX/activeX1.xml"],
)
def test_macros_external_links_and_embedded_objects_are_refused(name):
    assert "매크로나 외부 연결" in rejected(rewrite_zip(base(), extra={name: b"x"}))


def test_duplicate_member_names_and_missing_core_parts_are_refused():
    output = io.BytesIO()
    with warnings.catch_warnings(), zipfile.ZipFile(output, "w") as archive:
        warnings.simplefilter("ignore")
        for name in ("[Content_Types].xml", "xl/workbook.xml", "xl/workbook.xml"):
            archive.writestr(name, b"<a/>")
    assert "구조가 올바르지 않습니다" in rejected(output.getvalue())

    assert "형식의 파일이 아닙니다" in rejected(rewrite_zip(base(), drop=("xl/workbook.xml",)))


# ---------- 외부 엔티티(XXE) ----------


def with_doctype(data, entity_block, payload):
    """시트 XML에 DOCTYPE과 엔티티 선언을 넣고 보안 시험 칸의 값을 엔티티 참조로 바꾼다(openpyxl은 문자열을 시트에 인라인으로 쓴다)."""
    sheet = sheet_xml_name(data)
    xml = zipfile.ZipFile(io.BytesIO(data)).read(sheet).decode("utf-8")
    assert "보안 시험" in xml
    body = xml.replace("보안 시험", payload)
    if body.startswith("<?xml"):
        head, _, rest = body.partition("?>")
        body = head + "?>" + entity_block + rest
    else:
        body = '<?xml version="1.0" encoding="UTF-8"?>' + entity_block + body
    return rewrite_zip(data, replace={sheet: body.encode("utf-8")})


XXE_BLOCK = '<!DOCTYPE sst [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
LAUGHS_BLOCK = (
    '<!DOCTYPE sst [<!ENTITY a "AAAAAAAAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">'
    '<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">]>'
)


def test_an_external_entity_in_a_workbook_part_is_refused_and_its_target_never_leaks(admin, evidence):
    data = with_doctype(base(), XXE_BLOCK, "&xxe;")

    response, problem = over_http(admin, data)

    assert "root:" not in response.content.decode("utf-8")
    assert "안전하지 않은 XML 선언" in problem["errors"][0]["message"]
    evidence(
        "I9",
        "외부 엔티티(file:///etc/passwd)를 선언한 xlsx는 400으로 거절하고 응답에 파일 내용이 없다",
        "400 INVALID_INPUT /file, root: 없음, 상품 0개",
        f"{response.status_code} {problem['code']} {problem['errors'][0]['field']}, {'root: 없음' if 'root:' not in response.content.decode('utf-8') else 'root: 있음'}, 상품 {Product.objects.filter(sku='SEC-1').count()}개",
    )


def test_an_entity_expansion_bomb_is_refused():
    data = with_doctype(base(), LAUGHS_BLOCK, "&d;")

    assert "안전하지 않은 XML 선언" in rejected(data)


def test_doctype_in_a_utf16_part_is_refused_by_the_encoding_check():
    sheet = sheet_xml_name(base())
    utf16 = ('<?xml version="1.0" encoding="UTF-16"?>' + XXE_BLOCK + "<worksheet/>").encode("utf-16")

    assert "XML 인코딩" in rejected(rewrite_zip(base(), replace={sheet: utf16}))


def test_defusedxml_alone_stops_an_entity_when_the_prescan_is_bypassed(monkeypatch):
    """선검사가 놓쳐도(이 시험은 선검사를 끈다) openpyxl이 defusedxml로 읽으므로 엔티티를 풀지 않고 400이다."""
    monkeypatch.setattr(importexport, "_inspect_zip", lambda data: None)
    data = with_doctype(base(), XXE_BLOCK, "&xxe;")

    message = rejected(data)

    assert "읽을 수 없습니다" in message and "root:" not in message


def test_openpyxl_uses_defusedxml():
    import openpyxl.xml
    import openpyxl.xml.functions as functions

    assert openpyxl.xml.DEFUSEDXML is True
    assert functions.fromstring.__module__.startswith("defusedxml")


# ---------- 행 수 속임과 큰 값 ----------


def test_a_sheet_that_claims_to_be_small_but_holds_more_rows_is_still_limited(admin):
    rows = [[f"LIE-{index:04d}", "행", None, None, None] for index in range(1500)]
    data = make_xlsx(rows)
    sheet = sheet_xml_name(data)
    xml = zipfile.ZipFile(io.BytesIO(data)).read(sheet).decode("utf-8")
    assert "<dimension" in xml
    import re

    lying = re.sub(r'<dimension ref="[^"]*"', '<dimension ref="A1:E2"', xml)
    forged = rewrite_zip(data, replace={sheet: lying.encode("utf-8")})

    _response, problem = over_http(admin, forged)

    assert "1,000행을 넘습니다" in problem["errors"][0]["message"]


def test_endless_blank_rows_stop_at_the_scan_cap():
    data = base()
    sheet = sheet_xml_name(data)
    xml = zipfile.ZipFile(io.BytesIO(data)).read(sheet).decode("utf-8")
    blanks = "".join(f'<row r="{n}"/>' for n in range(3, importexport.MAX_SCAN_ROWS + 500))
    forged = rewrite_zip(data, replace={sheet: xml.replace("</sheetData>", blanks + "</sheetData>").encode("utf-8")})

    assert "행이 너무 많습니다" in rejected(forged)


def test_a_far_away_cell_does_not_make_the_reader_walk_a_million_rows():
    data = base()
    sheet = sheet_xml_name(data)
    xml = zipfile.ZipFile(io.BytesIO(data)).read(sheet).decode("utf-8")
    far = '<row r="1048576"><c r="A1048576" t="inlineStr"><is><t>끝</t></is></c></row>'
    forged = rewrite_zip(data, replace={sheet: xml.replace("</sheetData>", far + "</sheetData>").encode("utf-8")})

    assert "행이 너무 많습니다" in rejected(forged)


def test_csv_with_a_giant_field_nul_bytes_or_endless_blank_lines_is_a_400(admin):
    giant = make_csv([["G-1", "가" * 200_000, "", "", ""]], encoding="utf-8")
    over_http(admin, giant, upload=csv_upload)

    nul = b"SKU,\xec\x83\x81\xed\x92\x88\xeb\xaa\x85,\xea\xb8\xb0\xeb\xb3\xb8 \xed\x8c\x90\xeb\xa7\xa4\xea\xb0\x80,\xea\xb8\xb0\xeb\xb3\xb8 \xeb\xa7\xa4\xec\x9e\x85\xea\xb0\x80,\xec\x95\x88\xec\xa0\x84\xec\x9e\xac\xea\xb3\xa0\r\nA\x00B,x,,,\r\n"
    nul_body = send_file(*admin[:1], admin[1], URL_A + "?dry_run=1", csv_upload(nul)).json()
    assert nul_body["error_count"] == 1 and nul_body["errors"][0]["message"] == "사용할 수 없는 문자가 있습니다."

    blank_lines = make_csv([], encoding="utf-8") + b",,,,\r\n" * (importexport.MAX_SCAN_ROWS + 10)
    over_http(admin, blank_lines, upload=csv_upload)


# ---------- 업로드 처리기 ----------


def test_the_upload_handler_stops_a_stream_at_the_limit(settings):
    settings.IMPORT_MAX_FILE_BYTES = 1000
    handler = importexport.BoundedUploadHandler()
    handler.new_file("file", "a.xlsx", "application/octet-stream", 0)

    assert handler.receive_data_chunk(b"x" * 600, 0) is None
    with pytest.raises(StopUpload):
        handler.receive_data_chunk(b"x" * 600, 600)
    assert handler.exceeded is True


def test_the_filename_is_neither_trusted_nor_echoed(admin):
    browser, token = admin
    response = send_file(browser, token, URL_A + "?dry_run=1", xlsx_upload(make_xlsx(ROWS), name="../../etc/passwd<script>.xlsx"))

    assert response.status_code == 200
    assert "passwd" not in response.content.decode("utf-8")
