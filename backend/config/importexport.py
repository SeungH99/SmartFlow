"""엑셀(xlsx)·CSV 가져오기 공통 코드(2.0 기능 4, 계획 E2-15~E2-21). 모델이 없는 변환 코드라 앱이 아니라 config 모듈이다.

가져오기는 신뢰할 수 없는 파일을 읽는다. 방어는 읽는 순서대로 이렇다.

1. 크기: 업로드 처리기가 스트림에서 한도(IMPORT_MAX_FILE_BYTES)를 넘으면 멈추고, Content-Length와 실제 크기로 한 번씩 더 거른다.
2. 압축 폭탄: xlsx는 zip이다. openpyxl에 넘기기 전에 zipfile로 항목 수, 항목별·합계 압축 해제 크기, 압축률, 중복 이름,
   암호화, 매크로·외부 연결 항목을 본다. 해제는 선언한 크기를 넘지 못하므로(zipfile이 막는다) 선언 크기를 믿어도 된다.
3. 외부 엔티티(XXE): defusedxml이 설치돼 있어야 import가 된다(openpyxl이 있으면 XML을 그것으로 읽는다). 그 위에 XML 항목의
   DOCTYPE과 ENTITY 선언을 읽기 전에 직접 찾아 거절한다.
4. 행 수: 시트의 dimension 값을 믿지 않고 행을 읽다가 한도를 넘으면 바로 멈춘다.
5. 수식: 수식 칸은 계산하지 않고 그 행의 오류로 처리한다. =나 @로 시작하는 문자열 칸도 오류다(+와 -는 전화번호 때문에 연락처 메모에만
   전화번호 모양일 때 받는다). 파일을 쓰는 쪽(양식, 2.0 내보내기)은 neutralize_formula로 같은 글자를 막는다.
"""

import csv
import hashlib
import io
import math
import re
import unicodedata
import zipfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

import defusedxml
import openpyxl
import openpyxl.xml
from django.conf import settings
from django.core.files.uploadhandler import FileUploadHandler, StopUpload
from django.core.files.uploadedfile import InMemoryUploadedFile
from django.http import HttpResponse, JsonResponse
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from rest_framework.exceptions import UnsupportedMediaType
from rest_framework.parsers import MultiPartParser
from rest_framework.views import APIView

from config.api_exceptions import InvalidInput
from config.pagination import _consistent_read
from idempotency.service import DeterministicConflict, read_idempotency_key, run_idempotent
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Organization

# openpyxl은 defusedxml이 있을 때만 XML을 안전하게 읽는다. 환경 변수로 꺼져 있거나 설치가 빠졌으면 앱이 뜨지 않게 한다.
if not openpyxl.xml.DEFUSEDXML:  # pragma: no cover - 환경 설정 오류를 시작할 때 드러낸다.
    raise RuntimeError("openpyxl의 defusedxml 사용이 꺼져 있습니다(OPENPYXL_DEFUSEDXML).")
assert defusedxml  # noqa: S101 - import가 되면 설치된 것이다.

XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FILE_FIELD = "/file"
# multipart 경계와 머리글이 파일 크기에 더하는 여유. Content-Length는 파일보다 이만큼 클 수 있다.
MULTIPART_SLACK_BYTES = 64 * 1024

# xlsx(zip) 선검사 한도(계획 E2-17).
ZIP_MAX_ENTRIES = 50
ZIP_MAX_ENTRY_BYTES = 10 * 1024 * 1024
ZIP_MAX_TOTAL_BYTES = 20 * 1024 * 1024
ZIP_MAX_RATIO = 100
# 압축률은 이보다 큰 항목에만 건다(작은 XML은 단조로워 비율이 커도 문제가 없다).
ZIP_RATIO_MIN_BYTES = 64 * 1024
ZIP_FORBIDDEN_PARTS = ("vbaproject", "externallinks/", "connections.xml", "embeddings/", "activex/", "customui")
# 행을 읽는 물리적 한도. 빈 행이 이만큼 이어지면(dimension을 속인 파일) 읽기를 멈춘다.
MAX_SCAN_ROWS = 20_000
# 머리글 오른쪽으로 더 읽는 칸 수. 양식 밖에 값이 있으면 오류로 알린다.
EXTRA_COLUMNS = 3

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
PHONE_SIGN = re.compile(r"^[+-]\d[\d\s().-]*$")
WHOLE_NUMBER = re.compile(r"^(\d{1,3}(,\d{3})+|\d+)(\.0+)?$")


# 파일 오류의 code. 화면이 문구가 아니라 값으로 알림 제목을 고른다(FieldError.code).
FILE_TOO_LARGE = "FILE_TOO_LARGE"  # 크기, 행 수, 압축을 풀었을 때의 크기
FILE_HEADER = "FILE_HEADER"  # 머리글이 양식과 다름
FILE_ENCODING = "FILE_ENCODING"  # CSV 글자 인코딩을 알 수 없음
FILE_EMPTY = "FILE_EMPTY"  # 빈 파일, 데이터 행 없음
FILE_UNREADABLE = "FILE_UNREADABLE"  # 그 밖에 읽을 수 없거나 안전하지 않은 파일


def file_error(message, code=FILE_UNREADABLE):
    return InvalidInput([{"field": FILE_FIELD, "message": message, "code": code}])


@dataclass(frozen=True)
class Column:
    header: str  # 양식의 한국어 머리글(정확히 같아야 한다)
    field: str  # 본문 키(read_*_body가 받는 이름)
    kind: str  # "text" 또는 "count"(원 단위나 개수 정수)
    allow_phone_sign: bool = False  # +나 -로 시작하는 전화번호 모양을 받는다(연락처 메모)


class Formula(str):
    """수식 칸의 값. 계산하지 않고 이 표시만 남겨 행 오류로 처리한다."""


@dataclass(frozen=True)
class SheetRow:
    number: int  # 파일의 행 번호(머리글이 1행)
    values: tuple  # 머리글 칸 수 + EXTRA_COLUMNS개의 파이썬 값


def neutralize_formula(value):
    """파일에 쓸 문자열이 엑셀에서 수식으로 읽히지 않게 앞에 '를 붙인다(CSV와 xlsx 문자열 칸 공통, 계획 E2-21).

    =, +, -, @, 탭, 캐리지 리턴으로 시작할 때만이다. 숫자 칸은 문자열이 아니므로 호출하지 않는다(-5가 문자열이 되지 않게).
    """
    if isinstance(value, str) and value.startswith(FORMULA_PREFIXES):
        return "'" + value
    return value


# ---------- 업로드 받기 ----------


class BoundedUploadHandler(FileUploadHandler):
    """파일을 메모리에 모으되 한도를 넘으면 바로 멈추는 업로드 처리기.

    Django 기본 처리기는 2.5MB를 넘으면 임시 파일로 흘려 쓴다. 청크 전송이면 Content-Length로 미리 거를 수도 없으므로,
    스트림을 읽는 중에 세어 한도를 넘는 순간 연결을 끊는다(CSRF 확인이 request.POST를 읽는 때에도 같다).
    """

    def __init__(self, request=None):
        super().__init__(request)
        self.limit = settings.IMPORT_MAX_FILE_BYTES
        self.total = 0
        self.exceeded = False
        self.buffer = None

    def new_file(self, *args, **kwargs):
        super().new_file(*args, **kwargs)
        self.buffer = io.BytesIO()

    def receive_data_chunk(self, raw_data, start):
        self.total += len(raw_data)
        if self.total > self.limit:
            self.exceeded = True
            raise StopUpload(connection_reset=True)
        self.buffer.write(raw_data)
        return None

    def file_complete(self, file_size):
        self.buffer.seek(0)
        return InMemoryUploadedFile(
            self.buffer, self.field_name, self.file_name, self.content_type, file_size, self.charset, self.content_type_extra
        )


def read_dry_run(request):
    """쿼리 dry_run을 읽는다. 없으면 False, 1이면 True, 0도 False이고 그 밖의 값은 400이다."""
    raw = request.query_params.get("dry_run")
    if raw is None or raw == "0":
        return False
    if raw == "1":
        return True
    raise InvalidInput([{"field": "/dry_run", "message": "dry_run은 1 또는 0으로 입력하세요."}])


def read_upload(request):
    """multipart 본문에서 파일 한 개의 바이트를 꺼낸다. 알려진 필드(file)만 받고 그 밖의 부분은 400이다.

    파일 크기는 Content-Length로 한 번(파싱 전 값), 업로드 처리기가 스트림에서 한 번, 실제 크기로 한 번 거른다.
    """
    if not (request.content_type or "").startswith("multipart/form-data"):
        raise UnsupportedMediaType(request.content_type or "")
    limit = settings.IMPORT_MAX_FILE_BYTES
    too_large = file_error(f"파일은 {limit // (1024 * 1024)}MB 이하로 올려 주세요.", FILE_TOO_LARGE)
    try:
        declared = int(request.META.get("CONTENT_LENGTH") or 0)
    except ValueError:
        raise file_error("요청 크기를 확인할 수 없습니다.") from None
    if declared > limit + MULTIPART_SLACK_BYTES:
        raise too_large
    request.data  # 본문을 읽는다(형식 오류는 ParseError, JSON이면 UnsupportedMediaType).
    handler = getattr(request._request, "import_upload_handler", None)
    if handler is not None and handler.exceeded:
        raise too_large
    unknown = sorted(set(request.POST.keys()) | (set(request.FILES.keys()) - {"file"}))
    if unknown:
        raise InvalidInput(
            [{"field": "/" + name.replace("~", "~0").replace("/", "~1"), "message": "허용하지 않는 항목입니다."} for name in unknown[:20]]
        )
    uploads = request.FILES.getlist("file")
    if len(uploads) != 1:
        raise file_error("파일을 한 개 선택하세요." if not uploads else "파일은 한 개만 올릴 수 있습니다.")
    upload = uploads[0]
    if upload.size > limit:
        raise too_large
    data = upload.read()
    if not data:
        raise file_error("빈 파일입니다. 양식에 내용을 채워 다시 올려 주세요.", FILE_EMPTY)
    return data


# ---------- 파일 읽기 ----------


def read_sheet_rows(data, columns):
    """업로드 바이트를 읽어 머리글을 확인하고 (비어 있지 않은) 데이터 행을 SheetRow 목록으로 돌려준다.

    형식(xlsx, CSV), 머리글, 행 수의 문제는 400 INVALID_INPUT(/file)이다. 값의 문제는 여기서 판단하지 않는다.
    """
    headers = tuple(column.header for column in columns)
    if data[:4] in (b"PK\x03\x04", b"PK\x05\x06"):
        physical = _xlsx_rows(data, len(headers) + EXTRA_COLUMNS)
    elif data[:4] == b"\xd0\xcf\x11\xe0":
        raise file_error("구형 엑셀(xls) 파일은 읽을 수 없습니다. 양식을 받아 xlsx나 CSV로 저장해 올려 주세요.")
    else:
        physical = _csv_rows(data, len(headers) + EXTRA_COLUMNS)

    rows = []
    header_seen = False
    for number, values in physical:
        if not header_seen:
            header_seen = True
            _check_headers(values, headers)
            continue
        if all(_is_blank(value) for value in values):
            continue
        rows.append(SheetRow(number, values))
        if len(rows) > settings.IMPORT_MAX_ROWS:
            raise file_error(f"데이터 행이 {settings.IMPORT_MAX_ROWS:,}행을 넘습니다. 나누어 올려 주세요.", FILE_TOO_LARGE)
    if not header_seen:
        raise file_error("머리글이 없습니다. 양식을 받아 다시 작성해 주세요.", FILE_EMPTY)
    if not rows:
        raise file_error("데이터 행이 없습니다. 머리글 아래에 내용을 채워 주세요.", FILE_EMPTY)
    return rows


def _is_blank(value):
    return value is None or (isinstance(value, str) and not value.strip())


def _check_headers(values, headers):
    found = [_normalize_header(value) for value in values[: len(headers)]]
    extra_filled = any(not _is_blank(value) for value in values[len(headers) :])
    if found != list(headers) or extra_filled:
        raise file_error("머리글이 양식과 다릅니다. 첫 줄은 정확히 다음 순서여야 합니다: " + ", ".join(headers), FILE_HEADER)


def _normalize_header(value):
    if not isinstance(value, str) or isinstance(value, Formula):
        return None
    return unicodedata.normalize("NFC", value).strip()


def _csv_rows(data, width):
    """CSV를 (행 번호, 값 튜플)로 읽는다. utf-8-sig(BOM 있는 UTF-8도 포함)를 엄격하게 시도하고 안 되면 cp949다(계획 E2-21)."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            text = data.decode("cp949")
        except UnicodeDecodeError:
            raise file_error("글자 인코딩을 알 수 없습니다. UTF-8 또는 한글 엑셀의 CSV로 저장해 올려 주세요.", FILE_ENCODING) from None
    reader = csv.reader(io.StringIO(text, newline=""))
    number = 0
    try:
        for record in reader:
            number += 1
            if number > MAX_SCAN_ROWS:
                raise file_error("행이 너무 많습니다. 나누어 올려 주세요.", FILE_TOO_LARGE)
            yield number, tuple(record[:width]) + (None,) * (width - len(record))
    except csv.Error:
        raise file_error("CSV를 읽을 수 없습니다. 쉼표로 구분한 파일인지 확인하세요.") from None


def _xlsx_rows(data, width):
    _inspect_zip(data)
    try:
        workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    except Exception:  # noqa: BLE001 - 어떤 파서 오류든(엔티티 거절 포함) 읽을 수 없는 파일이다.
        raise file_error("엑셀 파일을 읽을 수 없습니다. 안전하지 않거나 손상된 파일일 수 있습니다.") from None
    try:
        if not workbook.worksheets:
            raise file_error("시트가 없습니다.")
        sheet = workbook.worksheets[0]
        number = 0
        try:
            for row in sheet.iter_rows(min_row=1, max_row=MAX_SCAN_ROWS + 1, min_col=1, max_col=width):
                number += 1
                if number > MAX_SCAN_ROWS:
                    raise file_error("행이 너무 많습니다. 나누어 올려 주세요.", FILE_TOO_LARGE)
                yield number, tuple(_cell_value(cell) for cell in row)
        except InvalidInput:
            raise
        except Exception:  # noqa: BLE001 - 읽는 중 파서 오류(엔티티, 손상된 XML, 잘린 압축)도 같은 응답이다.
            raise file_error("엑셀 파일을 읽을 수 없습니다. 안전하지 않거나 손상된 파일일 수 있습니다.") from None
    finally:
        workbook.close()


def _cell_value(cell):
    kind = getattr(cell, "data_type", "n")
    value = getattr(cell, "value", None)
    if kind == "f":
        return Formula(str(value))
    if kind == "e":
        return Formula(str(value))
    return value


def _inspect_zip(data):
    """openpyxl에 넘기기 전에 zip 구조를 본다(압축 폭탄, 매크로, 외부 연결, XML 엔티티)."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except (zipfile.BadZipFile, OSError, ValueError, NotImplementedError, EOFError):
        raise file_error("엑셀 파일을 읽을 수 없습니다. 손상된 파일일 수 있습니다.") from None
    with archive:
        infos = archive.infolist()
        if len(infos) > ZIP_MAX_ENTRIES:
            raise file_error("엑셀 파일의 구조가 너무 복잡합니다.")
        names = [info.filename for info in infos]
        if len(set(name.lower() for name in names)) != len(names):
            raise file_error("엑셀 파일의 구조가 올바르지 않습니다.")
        total = 0
        for info in infos:
            lowered = info.filename.lower()
            if info.flag_bits & 0x1:
                raise file_error("암호가 걸린 파일은 읽을 수 없습니다.")
            if any(part in lowered for part in ZIP_FORBIDDEN_PARTS):
                raise file_error("매크로나 외부 연결이 들어 있는 파일은 읽을 수 없습니다. 값만 담은 xlsx로 저장해 올려 주세요.")
            if info.file_size > ZIP_MAX_ENTRY_BYTES:
                raise file_error("엑셀 파일의 압축을 풀면 너무 큽니다.", FILE_TOO_LARGE)
            if info.file_size > ZIP_RATIO_MIN_BYTES and info.file_size > ZIP_MAX_RATIO * max(info.compress_size, 1):
                raise file_error("압축률이 비정상적인 파일은 읽을 수 없습니다.", FILE_TOO_LARGE)
            total += info.file_size
            if total > ZIP_MAX_TOTAL_BYTES:
                raise file_error("엑셀 파일의 압축을 풀면 너무 큽니다.", FILE_TOO_LARGE)
        required = {"[content_types].xml", "xl/workbook.xml"}
        if not required <= {name.lower() for name in names}:
            raise file_error("엑셀(xlsx) 형식의 파일이 아닙니다.")
        for info in infos:
            if not info.filename.lower().endswith((".xml", ".rels", ".vml")):
                continue
            try:
                body = archive.read(info)
            except Exception:  # noqa: BLE001 - 깨진 압축 스트림(zlib.error), 지원하지 않는 압축 방식, CRC 불일치는 모두 읽을 수 없는 파일이다.
                raise file_error("엑셀 파일을 읽을 수 없습니다. 손상된 파일일 수 있습니다.") from None
            if body[:2] in (b"\xff\xfe", b"\xfe\xff") or body[:4] in (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff") or b"\x00" in body[:4]:
                raise file_error("지원하지 않는 XML 인코딩이 들어 있는 파일입니다.")
            lowered = body.lower()
            if b"<!doctype" in lowered or b"<!entity" in lowered:
                raise file_error("안전하지 않은 XML 선언이 들어 있는 파일은 읽을 수 없습니다.")


# ---------- 값 읽기 ----------


def read_text_cell(raw, column):
    """칸 값을 본문에 넣을 문자열로 바꾼다. (값, 오류 문구)를 돌려준다. 값이 None이면 비어 있다."""
    if raw is None:
        return None, None
    if isinstance(raw, Formula):
        return None, "수식은 쓸 수 없습니다. 값으로 바꿔 입력하세요."
    if isinstance(raw, bool):
        return None, "문자나 숫자로 입력하세요."
    if isinstance(raw, int):
        text = str(raw)
    elif isinstance(raw, float):
        if not math.isfinite(raw):
            return None, "문자나 숫자로 입력하세요."
        text = str(int(raw)) if raw.is_integer() and abs(raw) < 1e15 else repr(raw)
    elif isinstance(raw, str):
        text = raw
    else:
        return None, "문자나 숫자로 입력하세요."
    probe = text.strip()
    if probe.startswith(("=", "@")):
        return None, "=나 @로 시작하는 값은 쓸 수 없습니다."
    if probe.startswith(("+", "-")) and not (column.allow_phone_sign and PHONE_SIGN.match(probe)):
        return None, "+나 -로 시작하는 값은 쓸 수 없습니다."
    return text, None


def read_count_cell(raw, column):
    """원 단위 금액이나 개수 칸. 정수로 읽히는 숫자만 받는다(8900.0은 8900, 소수는 오류). 빈 칸은 (None, None)이다."""
    if raw is None or (isinstance(raw, str) and not raw.strip() and not isinstance(raw, Formula)):
        return None, None
    if isinstance(raw, Formula):
        return None, "수식은 쓸 수 없습니다. 값으로 바꿔 입력하세요."
    message = f"{column.header}은(는) 정수로 입력하세요."
    if isinstance(raw, bool):
        return None, message
    if isinstance(raw, int):
        return raw, None
    if isinstance(raw, float):
        if math.isfinite(raw) and raw.is_integer():
            return int(raw), None
        return None, message
    if isinstance(raw, str):
        probe = raw.strip()
        if WHOLE_NUMBER.match(probe):
            return int(probe.replace(",", "").split(".")[0]), None
    return None, message


def read_row_values(sheet_row, columns):
    """한 행의 칸을 {field: 값}으로 바꾼다. 형식 오류는 (열 머리글, 문구) 목록으로 함께 돌려준다."""
    values = {}
    errors = []
    for index, column in enumerate(columns):
        raw = sheet_row.values[index]
        reader = read_count_cell if column.kind == "count" else read_text_cell
        value, message = reader(raw, column)
        if message:
            errors.append((column.header, message))
        elif value is not None:
            values[column.field] = value
    if any(not _is_blank(value) for value in sheet_row.values[len(columns) :]):
        errors.append(("", "양식에 없는 열에 값이 있습니다. 양식의 열만 채워 주세요."))
    return values, errors


# ---------- 가져오기 실행 ----------


@dataclass(frozen=True)
class ImportSpec:
    """상품이나 거래처 가져오기 하나의 규칙. 행 규칙은 기존 등록 규칙(read_*_body, 서비스)을 그대로 부른다."""

    kind: str  # "products" 또는 "customers"
    operation: str  # 멱등 작업 이름(products.import)
    columns: tuple
    key_field: str  # 파일 안 중복과 기존 데이터 겹침을 보는 본문 키
    key_header: str  # 그 오류를 붙일 열 머리글
    taken_label: str  # 이미 있는 값의 오류 문구에 쓰는 낱말(SKU, 거래처)
    read_body: object  # (dict) -> 검증을 마친 값 dict. 문제가 있으면 InvalidInput(JSON Pointer)
    existing_keys: object  # (org_id, keys) -> 이미 있는 키의 집합
    create_all: object  # (org_id, [values]) -> 한 번에 만든다(기존 쓰기 서비스의 묶음 버전). 이미 있으면 DeterministicConflict
    sort_key: object  # (values) -> 처리 순서 키


def _row_error(row, column, message):
    return {"row": row, "column": column, "field": f"{row}행 {column}".strip(), "message": message}


def validate_format(sheet_rows, spec):
    """저장 상태와 무관한 행 검증(형식, 길이, 문자, 범위). (행 [(번호, 값)], 오류 목록)을 돌려준다."""
    headers_by_field = {column.field: column.header for column in spec.columns}
    rows, errors = [], []
    for sheet_row in sheet_rows:
        raw, found = read_row_values(sheet_row, spec.columns)
        errors.extend(_row_error(sheet_row.number, column, message) for column, message in found)
        if found:
            continue
        try:
            values = spec.read_body(raw)
        except InvalidInput as invalid:
            for item in invalid.errors:
                column = headers_by_field.get(item["field"].lstrip("/"), "")
                errors.append(_row_error(sheet_row.number, column, item["message"]))
            continue
        rows.append((sheet_row.number, values))
    return rows, errors


def check_stored_state(organization_id, rows, spec):
    """파일 안 중복과 이미 있는 키를 한 번에 모아 행 오류로 돌려준다(예외로 첫 오류에서 멈추지 않는다, 계획 E2-20)."""
    errors = []
    first_seen = {}
    for number, values in rows:
        key = values[spec.key_field]
        if key in first_seen:
            errors.append(_row_error(number, spec.key_header, f"파일 안에서 겹칩니다({first_seen[key]}행과 같음)"))
        else:
            first_seen[key] = number
    if first_seen:
        taken = spec.existing_keys(organization_id, list(first_seen))
        for key in sorted(taken, key=first_seen.__getitem__):
            errors.append(_row_error(first_seen[key], spec.key_header, f"이미 등록된 {spec.taken_label}입니다({key})"))
    return sorted(errors, key=lambda error: (error["row"], error["column"]))


def _limited(errors):
    return errors[: settings.IMPORT_MAX_ERRORS_SHOWN]


def _row_invalid(errors, row_count):
    """적용 단계의 행 오류 400. errors는 보이는 만큼만 싣고 전체 개수는 error_count로 알린다."""
    shown = [{"field": error["field"], "message": error["message"]} for error in _limited(errors)]
    return InvalidInput(shown, extra={"error_count": len(errors), "row_count": row_count})


class ImportView(OrganizationScopedMixin):
    """가져오기 뷰의 공통 몸통. APIView와 함께 쓴다(class X(ImportView, APIView)).

    multipart만 받는다(전역 JSON 파서는 그대로이고 이 뷰만 예외, 계획 E2-15). JSON 본문은 415, 올바르지 않은 multipart는 400이다.
    """

    parser_classes = [MultiPartParser]
    multipart_only = True  # api_exceptions가 이 뷰의 415와 파싱 오류에만 다른 문구를 쓰게 하는 표시

    import_spec = None

    def initial(self, request, *args, **kwargs):
        # 인증이 CSRF를 확인하며 request.POST를 읽으므로(업로드가 그때 파싱된다) 처리기를 그보다 먼저 바꾼다.
        handler = BoundedUploadHandler(request._request)
        request._request.import_upload_handler = handler
        request._request.upload_handlers = [handler]
        super().initial(request, *args, **kwargs)

    def post(self, request, org_id):
        spec = self.import_spec
        dry_run = read_dry_run(request)
        key = None if dry_run else read_idempotency_key(request)
        data = read_upload(request)
        sheet_rows = read_sheet_rows(data, spec.columns)
        rows, errors = validate_format(sheet_rows, spec)

        if dry_run:
            if not errors:
                errors = check_stored_state(self.organization_id, rows, spec)
            return _dry_run_response(spec, len(sheet_rows), errors)
        if errors:
            raise _row_invalid(errors, len(sheet_rows))

        organization_id = self.organization_id

        def work():
            stored = check_stored_state(organization_id, rows, spec)
            if stored:
                raise _row_invalid(stored, len(rows))
            Organization.objects.select_for_update(no_key=True).get(id=organization_id)
            if check_stored_state(organization_id, rows, spec):
                # 첫 확인과 잠금 사이에 다른 요청이 같은 키를 등록했다. 아무것도 반영하지 않고 저장되는 409다.
                raise DeterministicConflict("IMPORT_CONFLICT")
            try:
                spec.create_all(organization_id, [values for _number, values in sorted(rows, key=lambda row: spec.sort_key(row[1]))])
            except DeterministicConflict:
                raise DeterministicConflict("IMPORT_CONFLICT") from None
            return 201, {"kind": spec.kind, "created_count": len(rows)}

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation=spec.operation,
            target_key="collection",
            canonical={"kind": spec.kind, "file_sha256": _sha256(data)},
            work=work,
        )


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


def _dry_run_response(spec, row_count, errors):
    return JsonResponse(
        {
            "kind": spec.kind,
            "dry_run": True,
            "row_count": row_count,
            "create_count": 0 if errors else row_count,
            "error_count": len(errors),
            "errors": _limited(errors),
        },
        status=200,
    )


# ---------- 파일 쓰기(양식) ----------


def build_template(columns, widths, sheet_title):
    """머리글만 있는 빈 양식 xlsx 바이트. 문자 열(SKU, 이름)은 서식을 텍스트로 둬 앞자리 0이 사라지지 않게 한다."""
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = sheet_title
    for index, column in enumerate(columns, start=1):
        cell = sheet.cell(row=1, column=index, value=column.header)
        cell.data_type = "s"
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="E7E8EA")
        cell.alignment = Alignment(vertical="center")
        letter = openpyxl.utils.get_column_letter(index)
        sheet.column_dimensions[letter].width = widths[index - 1]
        if column.kind == "text":
            sheet.column_dimensions[letter].number_format = "@"
    sheet.freeze_panes = "A2"
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def download_response(content, content_type, filename, ascii_name=None):
    """첨부 응답. 한글 파일 이름은 RFC 5987의 filename*에 담고 filename에는 ASCII 대체 이름을 둔다(ascii_name이 없으면 filename의 ASCII 글자만 남긴다)."""
    response = HttpResponse(content, content_type=content_type)
    fallback = ascii_name or filename.encode("ascii", "ignore").decode()
    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "_", fallback) or "download"
    response["Content-Disposition"] = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename, safe='')}"
    return response


def xlsx_response(content, filename):
    """xlsx 첨부 응답(양식 받기)."""
    return download_response(content, XLSX_CONTENT_TYPE, filename)


# ---------- 파일 쓰기(내보내기, 2.0 I-10, 계획 E2-21·E2-22) ----------
#
# 내보내기는 목록과 같은 필터 코드로 고른 행을 한 스냅숏(_consistent_read: REPEATABLE READ, 읽기 전용)에서 읽어 한 파일로 만든다.
# 파일의 첫 줄은 "기준 시각"이고 그 아래가 머리글이다(0행이어도 두 줄은 있다). 수식 방어는 neutralize_formula와 같은 글자를 쓴다.
# CSV는 위험한 글자로 시작하는 문자열 칸 앞에 '를 붙이고(숫자 칸은 그대로), xlsx는 문자열 칸의 data_type을 s로 고정해 수식이 되지 못하게 한다.

CSV_CONTENT_TYPE = "text/csv; charset=utf-8"
EXPORT_FORMATS = ("xlsx", "csv")
AS_OF_LABEL = "기준 시각"
# 한국 시간(DST 없음). 파일 이름과 기준 시각에 쓴다.
KOREA_TIME = timezone(timedelta(hours=9))
EXPORT_HEADER_FILL = "E7E8EA"


@dataclass(frozen=True)
class ExportColumn:
    header: str
    kind: str  # "text", "count"(개수), "money"(원)
    width: int = 14


@dataclass(frozen=True)
class ExportSource:
    columns: tuple
    count: int  # 파일에 들어갈 데이터 행 수(상한 검사에 쓴다)
    rows: object  # 행(값 튜플)을 내는 반복자. 스냅숏 안에서 다 읽는다.


def read_export_format(request):
    """쿼리 file_format을 읽는다. 없으면 xlsx, xlsx와 csv만 받고 그 밖은 400이다(DRF의 format 쿼리와 겹치지 않게 다른 이름을 쓴다)."""
    raw = request.query_params.get("file_format", "xlsx")
    if raw not in EXPORT_FORMATS:
        raise InvalidInput([{"field": "/file_format", "message": "xlsx 또는 csv를 입력하세요."}])
    return raw


def export_too_many_rows(count):
    limit = settings.EXPORT_MAX_ROWS
    return InvalidInput(
        [
            {
                "field": "/rows",
                "message": f"내보낼 행이 {limit:,}행을 넘습니다({count:,}행). 필터를 좁혀 다시 내보내세요.",
                "code": "EXPORT_TOO_MANY_ROWS",
            }
        ],
        extra={"row_count": count, "row_limit": limit},
    )


def format_as_of(as_of):
    return as_of.astimezone(KOREA_TIME).strftime("%Y-%m-%d %H:%M:%S +09:00")


def _clean_text(value):
    """XML(xlsx)에 쓸 수 없는 제어 문자를 뺀다. CSV도 같은 글자를 빼 두 형식의 값이 같게 한다."""
    return ILLEGAL_CHARACTERS_RE.sub("", str(value))


def _is_number(column, value):
    return column.kind != "text" and isinstance(value, int) and not isinstance(value, bool)


def render_csv(columns, rows, as_of):
    """BOM이 있는 UTF-8 CSV 바이트(한국어 엑셀이 한글을 바로 읽는다)."""
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow([AS_OF_LABEL, format_as_of(as_of)])
    writer.writerow([column.header for column in columns])
    for row in rows:
        cells = []
        for column, value in zip(columns, row):
            if value is None:
                cells.append("")
            elif _is_number(column, value):
                cells.append(str(value))
            else:
                cells.append(neutralize_formula(_clean_text(value)))
        writer.writerow(cells)
    return buffer.getvalue().encode("utf-8-sig")


def _text_cell(sheet, value, *, bold=False):
    cell = WriteOnlyCell(sheet, value=_clean_text(value))
    # =로 시작하는 값을 대입하면 openpyxl이 수식(f)으로 바꾼다. 문자열(s)로 되돌려 수식이 되지 못하게 한다.
    cell.data_type = "s"
    if bold:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor=EXPORT_HEADER_FILL)
    return cell


def render_xlsx(columns, rows, as_of, sheet_title):
    """write-only 모드로 쓴 xlsx 바이트(행을 메모리에 쌓지 않는다)."""
    workbook = openpyxl.Workbook(write_only=True)
    sheet = workbook.create_sheet(sheet_title)
    for index, column in enumerate(columns, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = column.width
    sheet.freeze_panes = "A3"
    sheet.append([_text_cell(sheet, AS_OF_LABEL, bold=True), _text_cell(sheet, format_as_of(as_of))])
    sheet.append([_text_cell(sheet, column.header, bold=True) for column in columns])
    for row in rows:
        cells = []
        for column, value in zip(columns, row):
            if value is None:
                cells.append(None)
            elif _is_number(column, value):
                cell = WriteOnlyCell(sheet, value=value)
                cell.number_format = "#,##0"
                cells.append(cell)
            else:
                cells.append(_text_cell(sheet, value))
        sheet.append(cells)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


class ExportView(OrganizationScopedMixin, APIView):
    """내보내기 뷰의 공통 몸통(GET). 하위 뷰는 export_source에서 목록과 같은 필터로 고른 행을 ExportSource로 준다.

    읽기라서 멱등 키가 없다. 행 수 확인과 행 읽기는 한 스냅숏 안이고 기준 시각은 그 바로 앞에서 잰다.
    """

    allowed_roles = ANY_ROLE
    sheet_title = ""
    file_stem = ""  # 한글 파일 이름 앞부분(예: 재고 -> 재고_20261213-1405.xlsx)
    ascii_stem = ""  # filename 대체 이름 앞부분

    def export_source(self):
        raise NotImplementedError

    def get(self, request, org_id):
        file_format = read_export_format(request)
        as_of = datetime.now(timezone.utc)
        with _consistent_read():
            source = self.export_source()
            if source.count > settings.EXPORT_MAX_ROWS:
                raise export_too_many_rows(source.count)
            if file_format == "csv":
                content = render_csv(source.columns, source.rows, as_of)
            else:
                content = render_xlsx(source.columns, source.rows, as_of, self.sheet_title)
        stamp = as_of.astimezone(KOREA_TIME).strftime("%Y%m%d-%H%M")
        content_type = CSV_CONTENT_TYPE if file_format == "csv" else XLSX_CONTENT_TYPE
        return download_response(
            content, content_type, f"{self.file_stem}_{stamp}.{file_format}", f"{self.ascii_stem}_{stamp}.{file_format}"
        )
