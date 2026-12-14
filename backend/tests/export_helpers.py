"""내보내기 테스트 공용 도구(2.0 I-10). 파일은 응답 바이트에서 코드로 읽는다."""

import csv
import io
import re
import zipfile

import openpyxl

from config.importexport import AS_OF_LABEL


def read_xlsx(content):
    """(기준 시각 줄, 머리글, 데이터 행들)을 돌려준다. 값은 셀의 파이썬 값이다."""
    sheet = openpyxl.load_workbook(io.BytesIO(content)).worksheets[0]
    rows = [[cell.value for cell in row] for row in sheet.iter_rows()]
    return rows[0], rows[1], rows[2:]


def read_csv(content):
    text = content.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text, newline="")))
    return rows[0], rows[1], rows[2:]


def parse_file(response, file_format="xlsx"):
    return (read_csv if file_format == "csv" else read_xlsx)(response.content)


def xlsx_sheet_xml(content):
    archive = zipfile.ZipFile(io.BytesIO(content))
    name = next(name for name in archive.namelist() if name.startswith("xl/worksheets/sheet"))
    return archive.read(name).decode("utf-8")


def all_xlsx_text(content):
    """xlsx의 모든 XML 항목을 이은 글. 값이 파일 어디에도 없는지 볼 때 쓴다."""
    archive = zipfile.ZipFile(io.BytesIO(content))
    return "\n".join(archive.read(name).decode("utf-8", "replace") for name in archive.namelist() if name.endswith(".xml"))


def as_of_text(first_row):
    assert first_row[0] == AS_OF_LABEL
    return first_row[1]


AS_OF_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \+09:00$")


def list_all(client, url, params=""):
    """목록 API를 page_size=1로 끝까지 따라가 모든 행을 모은다(쪽을 넘나드는 필터 일치 확인용)."""
    results = []
    cursor = None
    while True:
        query = f"page_size=1{('&' + params) if params else ''}{('&cursor=' + cursor) if cursor else ''}"
        response = client.get(f"{url}?{query}")
        assert response.status_code == 200, response.content
        body = response.json()
        results.extend(body["results"])
        cursor = body["next_cursor"]
        if not cursor:
            return results
