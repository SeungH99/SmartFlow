import unicodedata

from django.conf import settings
from django.db.models import Exists, OuterRef, Q
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView, RetrieveAPIView
from rest_framework.views import APIView

from catalog.models import normalize_sku
from config.api_exceptions import InvalidInput
from config.importexport import ExportColumn, ExportSource, ExportView
from config.money import check_unit_amount, line_amount
from config.pagination import DATETIME, UUID, Keyset, KeysetPagination
from config.query_params import is_storable_text, parse_uuid, read_search_text
from idempotency.service import read_idempotency_key, run_idempotent
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Role
from sales import services
from sales.models import (
    MAX_CANCEL_NOTE,
    MAX_CLOSE_NOTE,
    MAX_EXTERNAL_ORDER_NO,
    MAX_LINE_QUANTITY,
    MAX_LINES,
    MAX_RETURN_NOTE,
    OrderLine,
    OrderStatus,
    ReturnReason,
    SalesOrder,
)
from sales.serializers import (
    OrderDetailSerializer,
    OrderListSerializer,
    annotate_order_summary,
    order_detail_body,
    order_detail_queryset,
)

# R26: 같은 경로의 읽기는 모든 역할, 쓰기는 ADMIN과 SALES만 한다.
ORDER_WRITE_ROLES = (Role.ADMIN, Role.SALES)
# 출고는 창고 업무다(SALES 제외).
SHIP_ROLES = (Role.ADMIN, Role.WAREHOUSE)
MAX_VERSION = 2147483647
# API 명세서 4절: 일괄 출고는 1~20건.
MAX_SHIP_BATCH = 20


def pointer(*parts):
    """JSON Pointer(RFC 6901)를 만든다. 조각 안의 ~와 /는 이스케이프한다. 조각이 없으면 빈 문자열(본문 전체)이다."""
    return "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in parts)


def read_customer_id(data, errors):
    """본문의 선택 항목 customer_id를 읽는다(1.0 기능 4). 없으면 services.UNCHANGED, null이면 None(거래처 없음), 있으면 UUID다.

    UUID 형식이 아니면 errors에 더하고 UNCHANGED를 돌려준다. 생성은 UNCHANGED를 거래처 없음으로 본다.
    """
    if "customer_id" not in data:
        return services.UNCHANGED
    raw = data["customer_id"]
    if raw is None:
        return None
    customer_id = parse_uuid(raw) if isinstance(raw, str) else None
    if customer_id is None:
        errors.append({"field": "/customer_id", "message": "UUID 형식으로 입력하세요."})
        return services.UNCHANGED
    return customer_id


def read_external_order_no(data, errors):
    """본문의 선택 항목 external_order_no를 읽는다(2.0 기능 5). 없으면 services.UNCHANGED, null이거나 공백뿐이면 None(없음), 있으면 앞뒤 공백을 지운 문자열이다.

    문자열이 아니거나, NUL이나 짝 없는 서로게이트가 있거나(PostgreSQL이 저장하지 못한다), 줄바꿈이나 탭 같은 제어 문자(Cc)가 있거나(상품 SKU, 거래처 이름과 같다), 지운 뒤 MAX_EXTERNAL_ORDER_NO자를 넘으면
    errors에 더하고 UNCHANGED를 돌려준다. 생성은 UNCHANGED를 없음으로 본다.
    """
    if "external_order_no" not in data:
        return services.UNCHANGED
    raw = data["external_order_no"]
    if raw is None:
        return None
    if not isinstance(raw, str):
        errors.append({"field": "/external_order_no", "message": "원본 주문번호는 문자열로 입력하세요."})
        return services.UNCHANGED
    value = raw.strip()
    if not is_storable_text(value) or any(unicodedata.category(char) == "Cc" for char in value):
        errors.append({"field": "/external_order_no", "message": "사용할 수 없는 문자가 있습니다."})
        return services.UNCHANGED
    if len(value) > MAX_EXTERNAL_ORDER_NO:
        errors.append(
            {"field": "/external_order_no", "message": f"원본 주문번호는 {MAX_EXTERNAL_ORDER_NO}자 이하로 입력하세요."}
        )
        return services.UNCHANGED
    return value or None


def read_order_body(data, *, with_version):
    """주문 본문(생성은 lines와 선택 customer_id, external_order_no, 수정은 lines, version과 선택 customer_id, external_order_no)의 형식을 검증하고 정규화한다(저장 상태와 무관, R15).

    오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다. 정수는 JSON 정수만 받는다(불리언, 소수, 문자열 거절).
    돌려주는 값은 (lines, version, customer_id, external_order_no)이다. lines는 요청 배열 순서의 [(UUID, 수량, 단가)]이고 생성에는 version이 None이다.
    단가(unit_price, 1.0 기능 7)는 선택이다. null은 None(단가 없음)이고, 키가 없으면 생성은 None, 수정은 services.UNCHANGED다(그 상품의 품목에 저장된
    단가를 그대로 둔다: 단가 기능 전의 번들이 연 화면이 초안을 저장해도 단가가 지워지지 않는다. 지우려면 null을 명시한다).
    customer_id는 본문에 없으면 services.UNCHANGED, null이면 None, 있으면 UUID다.
    external_order_no(2.0 기능 5)는 본문에 없으면 services.UNCHANGED, null이나 공백뿐이면 None, 있으면 앞뒤 공백을 지운 문자열이다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    errors = []
    allowed = {"lines", "version", "customer_id", "external_order_no"} if with_version else {"lines", "customer_id", "external_order_no"}
    for key in data:
        if key not in allowed:
            errors.append({"field": pointer(key), "message": "허용하지 않는 항목입니다."})
    customer_id = read_customer_id(data, errors)
    external_order_no = read_external_order_no(data, errors)

    lines = []
    raw_lines = data.get("lines")
    if "lines" not in data:
        errors.append({"field": "/lines", "message": "품목 목록을 입력하세요."})
    elif not isinstance(raw_lines, list):
        errors.append({"field": "/lines", "message": "품목은 배열로 입력하세요."})
    elif not 1 <= len(raw_lines) <= MAX_LINES:
        errors.append({"field": "/lines", "message": f"품목은 1개 이상 {MAX_LINES}개 이하로 입력하세요."})
    else:
        seen = set()
        for index, item in enumerate(raw_lines):
            if not isinstance(item, dict):
                errors.append({"field": pointer("lines", index), "message": "품목은 객체로 입력하세요."})
                continue
            for key in item:
                if key not in ("product_id", "quantity", "unit_price"):
                    errors.append(
                        {"field": pointer("lines", index, key), "message": "허용하지 않는 항목입니다."}
                    )

            raw_product = item.get("product_id")
            product_id = parse_uuid(raw_product) if isinstance(raw_product, str) else None
            if product_id is None:
                message = "상품 ID를 입력하세요." if raw_product is None else "UUID 형식으로 입력하세요."
                errors.append({"field": pointer("lines", index, "product_id"), "message": message})
            elif product_id in seen:
                errors.append(
                    {"field": pointer("lines", index, "product_id"), "message": "같은 상품을 두 번 넣을 수 없습니다."}
                )
            else:
                seen.add(product_id)

            quantity = item.get("quantity")
            if quantity is None:
                errors.append({"field": pointer("lines", index, "quantity"), "message": "수량을 입력하세요."})
            elif type(quantity) is not int:
                errors.append({"field": pointer("lines", index, "quantity"), "message": "수량은 정수로 입력하세요."})
            elif not 1 <= quantity <= MAX_LINE_QUANTITY:
                errors.append(
                    {"field": pointer("lines", index, "quantity"), "message": "수량은 1 이상 1,000,000 이하로 입력하세요."}
                )

            unit_price = item.get("unit_price", services.UNCHANGED if with_version else None)
            if unit_price is not None and unit_price is not services.UNCHANGED:
                unit_price = check_unit_amount(unit_price, "단가", pointer("lines", index, "unit_price"), errors)
            lines.append((product_id, quantity, unit_price))

    version = None
    if with_version:
        version = check_version(data, errors)

    if errors:
        raise InvalidInput(errors)
    return lines, version, customer_id, external_order_no


def check_version(data, errors, field="/version"):
    """본문의 version을 JSON 정수 1~MAX_VERSION으로 검사한다. 오류는 errors에 더하고 값을 돌려준다.

    field는 오류의 JSON Pointer다. 일괄 출고는 항목마다 /orders/N/version을 넘긴다.
    """
    version = data.get("version")
    if version is None:
        errors.append({"field": field, "message": "버전을 입력하세요."})
    elif type(version) is not int:
        errors.append({"field": field, "message": "버전은 정수로 입력하세요."})
    elif not 1 <= version <= MAX_VERSION:
        errors.append({"field": field, "message": f"버전은 1 이상 {MAX_VERSION:,} 이하로 입력하세요."})
    return version


def read_ship_batch_body(data):
    """일괄 출고 본문 {"orders": [{"id", "version"}, ...]}의 형식을 검증하고 정규화한다(저장 상태와 무관, R30).

    오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다. 길이가 상한을 넘으면 항목은 더 검사하지 않는다.
    돌려주는 값은 요청 배열 순서의 [(UUID, version)]이다. 같은 id(대소문자만 달라도 같다)는 두 번째 항목부터 오류다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    errors = [{"field": pointer(key), "message": "허용하지 않는 항목입니다."} for key in data if key != "orders"]
    items = []
    raw_orders = data.get("orders")
    if "orders" not in data:
        errors.append({"field": "/orders", "message": "출고할 주문 목록을 입력하세요."})
    elif not isinstance(raw_orders, list):
        errors.append({"field": "/orders", "message": "주문은 배열로 입력하세요."})
    elif not 1 <= len(raw_orders) <= MAX_SHIP_BATCH:
        errors.append({"field": "/orders", "message": f"주문은 1건 이상 {MAX_SHIP_BATCH}건 이하로 입력하세요."})
    else:
        seen = set()
        for index, item in enumerate(raw_orders):
            if not isinstance(item, dict):
                errors.append({"field": pointer("orders", index), "message": "주문은 객체로 입력하세요."})
                continue
            for key in item:
                if key not in ("id", "version"):
                    errors.append({"field": pointer("orders", index, key), "message": "허용하지 않는 항목입니다."})

            raw_id = item.get("id")
            order_id = parse_uuid(raw_id) if isinstance(raw_id, str) else None
            if order_id is None:
                message = "주문 ID를 입력하세요." if raw_id is None else "UUID 형식으로 입력하세요."
                errors.append({"field": pointer("orders", index, "id"), "message": message})
            elif order_id in seen:
                errors.append(
                    {"field": pointer("orders", index, "id"), "message": "같은 주문을 두 번 넣을 수 없습니다."}
                )
            else:
                seen.add(order_id)

            version = check_version(item, errors, field=pointer("orders", index, "version"))
            items.append((order_id, version))

    if errors:
        raise InvalidInput(errors)
    return items


def read_version_body(data):
    """확정과 출고의 본문 {"version": n}의 형식을 검증한다(R15). version만 받고 다른 키는 400이다."""
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])
    errors = [
        {"field": pointer(key), "message": "허용하지 않는 항목입니다."} for key in data if key != "version"
    ]
    version = check_version(data, errors)
    if errors:
        raise InvalidInput(errors)
    return version


def read_ship_body(data):
    """출고의 본문 {"version": n, "lines": [{"line_id", "quantity"}, ...]}의 형식을 검증한다(R15, 2.0 계획 E2-7). lines는 선택이다.

    lines가 없으면 잔량 전부를 출고한다. 있으면 1~MAX_LINES개이고(빈 배열은 400) 각 항목은 line_id(UUID)와 quantity(JSON 정수 1~MAX_LINE_QUANTITY, 0은 400)만
    가지며 같은 line_id(대소문자만 달라도 같다)는 두 번째 항목부터 400이다. 그 line_id가 이 주문의 품목인지는 저장된 주문이 필요해 서비스가 본다(400 /lines/n/line_id).
    돌려주는 값은 (version, lines)이고 lines는 요청 배열 순서의 [(UUID, 수량)]이거나 None이다. 오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])
    errors = [
        {"field": pointer(key), "message": "허용하지 않는 항목입니다."} for key in data if key not in ("version", "lines")
    ]
    version = check_version(data, errors)

    lines = None
    if "lines" in data:
        raw_lines = data["lines"]
        if not isinstance(raw_lines, list):
            errors.append({"field": "/lines", "message": "출고 품목은 배열로 입력하세요."})
        elif not 1 <= len(raw_lines) <= MAX_LINES:
            errors.append({"field": "/lines", "message": f"출고 품목은 1개 이상 {MAX_LINES}개 이하로 입력하세요."})
        else:
            lines = []
            seen = set()
            for index, item in enumerate(raw_lines):
                if not isinstance(item, dict):
                    errors.append({"field": pointer("lines", index), "message": "출고 품목은 객체로 입력하세요."})
                    continue
                for key in item:
                    if key not in ("line_id", "quantity"):
                        errors.append({"field": pointer("lines", index, key), "message": "허용하지 않는 항목입니다."})

                raw_id = item.get("line_id")
                line_id = parse_uuid(raw_id) if isinstance(raw_id, str) else None
                if line_id is None:
                    message = "품목 ID를 입력하세요." if raw_id is None else "UUID 형식으로 입력하세요."
                    errors.append({"field": pointer("lines", index, "line_id"), "message": message})
                elif line_id in seen:
                    errors.append(
                        {"field": pointer("lines", index, "line_id"), "message": "같은 품목을 두 번 넣을 수 없습니다."}
                    )
                else:
                    seen.add(line_id)

                quantity = item.get("quantity")
                if quantity is None:
                    errors.append({"field": pointer("lines", index, "quantity"), "message": "수량을 입력하세요."})
                elif type(quantity) is not int:
                    errors.append({"field": pointer("lines", index, "quantity"), "message": "수량은 정수로 입력하세요."})
                elif not 1 <= quantity <= MAX_LINE_QUANTITY:
                    errors.append(
                        {
                            "field": pointer("lines", index, "quantity"),
                            "message": "수량은 1 이상 1,000,000 이하로 입력하세요.",
                        }
                    )
                lines.append((line_id, quantity))
    if errors:
        raise InvalidInput(errors)
    return version, lines


def read_return_body(data):
    """반품의 본문 {"version": n, "reason": "...", "note": "...", "lines": [{"line_id", "quantity"}, ...]}의 형식을 검증한다(R15, 2.0 계획 7절). note는 선택이다.

    reason은 ReturnReason 값 중 하나여야 하고 OTHER(기타)이면 note가 꼭 있어야 한다. note는 문자열만 받고(null은 없는 것과 같다) 앞뒤 공백을 뺀 글자 수가
    MAX_RETURN_NOTE 이하여야 하며 NUL이나 짝 없는 서로게이트는 400이다. lines는 필수이고 1~MAX_LINES개, 각 항목은 line_id(UUID)와 quantity(JSON 정수
    1~MAX_LINE_QUANTITY)만 가지며 같은 line_id(대소문자만 달라도 같다)는 두 번째 항목부터 400이다. 그 line_id가 이 주문의 품목인지는 저장된 주문이 필요해 서비스가 본다.
    돌려주는 값은 (version, reason, note, lines)이고 lines는 요청 배열 순서의 [(UUID, 수량)]이다. 오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])
    errors = [
        {"field": pointer(key), "message": "허용하지 않는 항목입니다."}
        for key in data
        if key not in ("version", "reason", "note", "lines")
    ]
    version = check_version(data, errors)

    reason = data.get("reason")
    if reason is None:
        errors.append({"field": "/reason", "message": "사유를 고르세요."})
        reason = None
    elif not isinstance(reason, str) or reason not in ReturnReason.values:
        errors.append({"field": "/reason", "message": "고객 변심, 불량·파손, 오배송, 기타 중 하나를 고르세요."})
        reason = None

    note = data.get("note")
    note_ok = True
    if note is not None:
        if not isinstance(note, str):
            errors.append({"field": "/note", "message": "메모는 문자열로 입력하세요."})
            note_ok = False
            note = None
        else:
            note = note.strip()
            if not is_storable_text(note):
                errors.append({"field": "/note", "message": "사용할 수 없는 문자가 있습니다."})
                note_ok = False
            elif len(note) > MAX_RETURN_NOTE:
                errors.append({"field": "/note", "message": f"메모는 {MAX_RETURN_NOTE}자 이하로 입력하세요."})
                note_ok = False
            note = note or None
    if note_ok and reason == ReturnReason.OTHER and note is None:
        errors.append({"field": "/note", "message": "사유가 기타이면 메모를 입력하세요."})

    lines = []
    if "lines" not in data:
        errors.append({"field": "/lines", "message": "반품 품목을 입력하세요."})
    else:
        raw_lines = data["lines"]
        if not isinstance(raw_lines, list):
            errors.append({"field": "/lines", "message": "반품 품목은 배열로 입력하세요."})
        elif not 1 <= len(raw_lines) <= MAX_LINES:
            errors.append({"field": "/lines", "message": f"반품 품목은 1개 이상 {MAX_LINES}개 이하로 입력하세요."})
        else:
            seen = set()
            for index, item in enumerate(raw_lines):
                if not isinstance(item, dict):
                    errors.append({"field": pointer("lines", index), "message": "반품 품목은 객체로 입력하세요."})
                    continue
                for key in item:
                    if key not in ("line_id", "quantity"):
                        errors.append({"field": pointer("lines", index, key), "message": "허용하지 않는 항목입니다."})

                raw_id = item.get("line_id")
                line_id = parse_uuid(raw_id) if isinstance(raw_id, str) else None
                if line_id is None:
                    message = "품목 ID를 입력하세요." if raw_id is None else "UUID 형식으로 입력하세요."
                    errors.append({"field": pointer("lines", index, "line_id"), "message": message})
                elif line_id in seen:
                    errors.append(
                        {"field": pointer("lines", index, "line_id"), "message": "같은 품목을 두 번 넣을 수 없습니다."}
                    )
                else:
                    seen.add(line_id)

                quantity = item.get("quantity")
                if quantity is None:
                    errors.append({"field": pointer("lines", index, "quantity"), "message": "수량을 입력하세요."})
                elif type(quantity) is not int:
                    errors.append({"field": pointer("lines", index, "quantity"), "message": "수량은 정수로 입력하세요."})
                elif not 1 <= quantity <= MAX_LINE_QUANTITY:
                    errors.append(
                        {
                            "field": pointer("lines", index, "quantity"),
                            "message": "수량은 1 이상 1,000,000 이하로 입력하세요.",
                        }
                    )
                lines.append((line_id, quantity))
    if errors:
        raise InvalidInput(errors)
    return version, reason, note, lines


def read_cancel_body(data, max_note=MAX_CANCEL_NOTE):
    """확정 취소와 잔량 취소(2.0 기능 6, 같은 모양)의 본문 {"version": n, "note": "..."}의 형식을 검증한다(R15). note는 선택이다.

    note는 문자열만 받고(null은 없는 것과 같다) 앞뒤 공백을 뺀 글자 수가 max_note(MAX_CANCEL_NOTE, 잔량 취소는 MAX_CLOSE_NOTE) 이하여야 한다.
    NUL이나 짝 없는 서로게이트가 있으면 400(/note)이다. 돌려주는 값은 (version, note)이고 note가 없거나 공백뿐이면 None이다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])
    errors = [
        {"field": pointer(key), "message": "허용하지 않는 항목입니다."} for key in data if key not in ("version", "note")
    ]
    version = check_version(data, errors)
    note = data.get("note")
    if note is not None:
        if not isinstance(note, str):
            errors.append({"field": "/note", "message": "사유 메모는 문자열로 입력하세요."})
            note = None
        else:
            note = note.strip()
            if not is_storable_text(note):
                # NUL은 PostgreSQL이 문자열로 받지 못하고, 짝 없는 서로게이트(U+D800)는 UTF-8로 쓸 수 없다. 둘 다 UPDATE에서 500이 된다.
                errors.append({"field": "/note", "message": "사용할 수 없는 문자가 있습니다."})
            elif len(note) > max_note:
                errors.append({"field": "/note", "message": f"사유 메모는 {max_note}자 이하로 입력하세요."})
            note = note or None
    if errors:
        raise InvalidInput(errors)
    return version, note


def read_order_id(raw):
    """경로의 주문 ID를 UUID로 바꾼다. 형식이 틀리면 404다(R25, 조직 ID와 같은 처리)."""
    order_id = parse_uuid(raw)
    if order_id is None:
        raise NotFound()
    return order_id


def canonical_lines(lines, *, keep_null=False):
    """멱등 해시용 정규 품목 목록. 요청 순서를 그대로 둔다(API 명세서 5절).

    품목 순서가 표시 순서(position)이므로 같은 키로 순서만 바꾼 요청은 다른 요청이고 409 IDEMPOTENCY_KEY_CONFLICT다.
    unit_price는 값이 있을 때만 넣는다. 키가 없는 품목은 단가 기능 전과 같은 해시라, 배포 전에 저장된 키가 재생된다. 생성에서는 null도 생략과 같은 요청이라 넣지 않는다.
    keep_null은 수정이다: 수정에서는 단가를 생략한 요청(저장된 단가를 그대로 둔다)과 null인 요청(단가를 지운다)이 다른 요청이므로 null도 넣는다.
    """
    items = []
    for product_id, quantity, unit_price in lines:
        item = {"product_id": str(product_id), "quantity": quantity}
        if unit_price is services.UNCHANGED:
            pass
        elif unit_price is not None or keep_null:
            item["unit_price"] = unit_price
        items.append(item)
    return items


def canonical_order(lines, customer_id, external_order_no=services.UNCHANGED, *, keep_null=False, **extra):
    """멱등 해시용 정규 주문 본문. customer_id는 거래처가 있을 때만 넣어, 거래처 없는 요청은 거래처 기능 전과 같은 해시다(배포 전에 저장된 키가 재생된다).
    external_order_no(2.0 기능 5)도 값이 있을 때만 넣어, 원본 주문번호 없는 요청은 그 기능 전과 같은 해시다.

    keep_null은 수정이다: 수정에서는 customer_id, external_order_no를 생략한 요청(그대로)과 null인 요청(지움)이 다른 요청이므로 null도 넣는다.
    생성에서는 생략과 null이 같은 요청이라 넣지 않는다.
    """
    body = {"lines": canonical_lines(lines, keep_null=keep_null), **extra}
    for name, value in (("customer_id", customer_id), ("external_order_no", external_order_no)):
        if value is services.UNCHANGED:
            continue
        if value is not None:
            body[name] = str(value)
        elif keep_null:
            body[name] = None
    return body


def canonical_ship(version, lines):
    """출고의 멱등 해시용 정규 본문. lines는 있을 때만 넣어(없으면 {"version": v} 그대로) 부분 출고 기능 전에 저장된 키가 재생된다.

    lines는 line_id 오름차순으로 정렬한다. 항목의 순서는 뜻이 없으므로 순서만 다른 재전송은 같은 요청이다(일괄 출고 R32 선례).
    """
    body = {"version": version}
    if lines is not None:
        body["lines"] = [
            {"line_id": str(line_id), "quantity": quantity} for line_id, quantity in sorted(lines, key=lambda item: str(item[0]))
        ]
    return body


def canonical_return(version, reason, note, lines):
    """반품의 멱등 해시용 정규 본문. lines는 line_id 오름차순으로 정렬한다(항목의 순서는 뜻이 없으므로 순서만 다른 재전송은 같은 요청이다, 출고와 같다).

    note는 다듬은 값(없으면 null)을 항상 넣는다.
    """
    return {
        "version": version,
        "reason": reason,
        "note": note,
        "lines": [
            {"line_id": str(line_id), "quantity": quantity} for line_id, quantity in sorted(lines, key=lambda item: str(item[0]))
        ],
    }


def read_status_filter(raw):
    """목록 쿼리 status를 상태 목록으로 읽는다(2.0 계획 E2-10). 없거나 빈 문자열이면 None(전체).

    쉼표로 이은 여러 값을 받고 각 값은 OrderStatus.values여야 하며 중복은 뺀다(요청 순서 유지). 빈 항목(쉼표 두 개나 끝 쉼표)과 모르는 값은 400(/status)이다.
    """
    if raw is None or raw == "":
        return None
    statuses = []
    for part in raw.split(","):
        if part not in OrderStatus.values:
            raise InvalidInput(
                [
                    {
                        "field": "/status",
                        "message": "DRAFT, CONFIRMED, PARTIALLY_SHIPPED, SHIPPED, CLOSED, CANCELLED 중 하나 이상을 쉼표로 이어 입력하세요.",
                    }
                ]
            )
        if part not in statuses:
            statuses.append(part)
    return statuses


def order_list_queryset(params, organization_id):
    """주문 목록과 주문 내보내기가 함께 쓰는 필터 해석(2.0 I-10: 파일과 목록이 같은 주문을 고른다). 형식 오류는 400이다."""
    statuses = read_status_filter(params.get("status"))

    # 현재 조직으로 먼저 좁힌다.
    queryset = SalesOrder.objects.filter(org_id=organization_id)
    if statuses is not None:
        queryset = queryset.filter(status__in=statuses)

    q = read_search_text(params)
    if q:
        # 주문 번호 접두(대소문자 무시), 품목 SKU 접두, 거래처 이름 부분 일치(대소문자 무시, 1.0 기능 4) 또는 원본 주문번호 접두(대소문자 무시, 2.0 기능 5).
        # startswith, contains 계열은 LIKE 와일드카드를 이스케이프한다. 품목은 EXISTS로 찾으므로 여러 품목이 맞아도 주문은 한 번만 나온다.
        # 거래처는 주문마다 하나(nullable FK)라 조인해도 행이 늘지 않는다.
        sku_match = Exists(
            OrderLine.objects.filter(
                org_id=organization_id,
                order=OuterRef("pk"),
                product__sku__startswith=normalize_sku(q),
            )
        )
        queryset = queryset.filter(
            Q(order_no__istartswith=q)
            | Q(sku_match)
            | Q(customer__name__icontains=q)
            | Q(external_order_no__istartswith=q)
        )
    return queryset


class OrderList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "POST": ORDER_WRITE_ROLES}
    serializer_class = OrderListSerializer
    pagination_class = KeysetPagination
    # updated_at DESC, id DESC.
    keyset = Keyset("orders", (("updated_at", DATETIME), ("id", UUID)), descending=True)

    def prepare_page(self, queryset):
        # 요약 서브쿼리와 거래처 조인은 돌려주는 행에만 건다(쪽이 깊어도 비용이 같다).
        return annotate_order_summary(queryset.select_related("customer"))

    def get_queryset(self):
        return order_list_queryset(self.request.query_params, self.organization_id)

    def post(self, request, org_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> run_idempotent.
        key = read_idempotency_key(request)
        lines, _, customer_id, external_order_no = read_order_body(request.data, with_version=False)
        if customer_id is services.UNCHANGED:
            customer_id = None
        if external_order_no is services.UNCHANGED:
            external_order_no = None

        def work():
            order = services.create_order(self.organization_id, lines, customer_id, external_order_no)
            return 201, order_detail_body(self.organization_id, order.id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.create",
            target_key="collection",
            canonical=canonical_order(lines, customer_id, external_order_no),
            work=work,
        )


# 4-G a: 단가·금액 열은 ADMIN과 SALES에게만 있다(대시보드 금액 규칙의 연장). WAREHOUSE의 파일에는 열 자체가 없다.
ORDER_EXPORT_PRICE_ROLES = (Role.ADMIN, Role.SALES)
ORDER_EXPORT_COLUMNS = (
    ExportColumn("주문 번호", "text", 22),
    ExportColumn("원본 주문번호", "text", 22),
    ExportColumn("상태", "text", 12),
    ExportColumn("거래처", "text", 24),
    ExportColumn("SKU", "text", 20),
    ExportColumn("수량", "count", 10),
    ExportColumn("출고", "count", 10),
    ExportColumn("반품", "count", 10),
)
ORDER_EXPORT_PRICE_COLUMNS = (
    ExportColumn("단가", "money", 14),
    ExportColumn("금액", "money", 16),
)
# 화면의 상태 이름과 같다(frontend lib/orders.ts orderStatusLabels).
ORDER_STATUS_LABELS = {
    OrderStatus.DRAFT: "초안",
    OrderStatus.CONFIRMED: "확정",
    OrderStatus.PARTIALLY_SHIPPED: "일부 출고",
    OrderStatus.SHIPPED: "출고 완료",
    OrderStatus.CLOSED: "종결",
    OrderStatus.CANCELLED: "취소됨",
}


class OrderExport(ExportView):
    """주문 내보내기(GET orders/export/, 2.0 I-10). 목록과 같은 필터(status, q)로 고른 주문의 품목마다 한 행이다.

    열: 주문 번호, 원본 주문번호, 상태, 거래처, SKU, 수량, 출고, 반품, 그리고 ADMIN·SALES에게만 단가, 금액(4-G a). 행 순서는 목록과 같은 주문 순서(수정 시각 최신, id 내림차순) 안에서
    품목 순서(position)다. 상한 EXPORT_MAX_ROWS는 주문 수가 아니라 품목 행 수에 건다. 쿼리 file_format으로 xlsx(기본) 또는 csv를 고른다.
    """

    sheet_title = "주문"
    file_stem = "주문"
    ascii_stem = "orders"

    def export_source(self):
        with_price = self.membership.role in ORDER_EXPORT_PRICE_ROLES
        columns = ORDER_EXPORT_COLUMNS + (ORDER_EXPORT_PRICE_COLUMNS if with_price else ())
        orders = order_list_queryset(self.request.query_params, self.organization_id)
        lines = OrderLine.objects.filter(org_id=self.organization_id, order__in=orders.values("id"))
        count = lines.count()
        if count > settings.EXPORT_MAX_ROWS:
            return ExportSource(columns, count, ())

        def rows():
            ordered = lines.select_related("order", "order__customer", "product").order_by(
                "-order__updated_at", "-order__id", "position", "id"
            )
            for line in ordered.iterator(chunk_size=2000):
                order = line.order
                row = (
                    order.order_no,
                    order.external_order_no,
                    ORDER_STATUS_LABELS[order.status],
                    order.customer.name if order.customer else None,
                    line.product.sku,
                    line.quantity,
                    line.shipped_quantity,
                    line.returned_quantity,
                )
                if with_price:
                    row += (line.unit_price, line_amount(line.quantity, line.unit_price))
                yield row

        return ExportSource(columns, count, rows())


class OrderDetail(OrganizationScopedMixin, RetrieveAPIView):
    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "PATCH": ORDER_WRITE_ROLES, "DELETE": ORDER_WRITE_ROLES}
    serializer_class = OrderDetailSerializer

    def get_order_id(self):
        return read_order_id(self.kwargs["order_id"])

    def get_object(self):
        # 현재 조직에 없으면(다른 조직 포함) 같은 404다.
        queryset = order_detail_queryset(SalesOrder.objects.filter(org_id=self.organization_id))
        try:
            return queryset.get(id=self.get_order_id())
        except SalesOrder.DoesNotExist:
            raise NotFound() from None

    def patch(self, request, org_id, order_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 주문이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        lines, version, customer_id, external_order_no = read_order_body(request.data, with_version=True)
        order_id = self.get_order_id()
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.update_order(self.organization_id, order_id, version, lines, customer_id, external_order_no)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.update",
            target_key=str(order_id),
            canonical=canonical_order(lines, customer_id, external_order_no, keep_null=True, version=version),
            work=work,
        )


    def delete(self, request, org_id, order_id):
        """DELETE orders/{id}/: DRAFT 주문과 품목을 지운다. 본문은 version만 받는다(1.0 초안 삭제).

        R16 순서에서 주문 존재 확인(404)을 work 안으로 옮겼다. 지운 주문의 같은 키 재시도가 저장된 200을 재생해야
        하기 때문이다(결과를 모르는 재시도가 404가 되면 지운 사실을 알 수 없다). 없는 주문의 404는 키를 저장하지 않는다.
        """
        key = read_idempotency_key(request)
        version = read_version_body(request.data)
        order_id = self.get_order_id()

        def work():
            deleted_id, order_no = services.delete_order(self.organization_id, order_id, version)
            return 200, {"id": str(deleted_id), "order_no": order_no}

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.delete",
            target_key=str(order_id),
            canonical={"version": version},
            work=work,
        )


class OrderConfirm(OrganizationScopedMixin, APIView):
    """POST orders/{id}/confirm/: DRAFT 주문의 모든 품목을 예약하고 CONFIRMED로 바꾼다."""

    allowed_roles = ORDER_WRITE_ROLES

    def post(self, request, org_id, order_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 주문이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        version = read_version_body(request.data)
        order_id = read_order_id(order_id)
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.confirm_order(self.organization_id, self.membership, order_id, version)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.confirm",
            target_key=str(order_id),
            canonical={"version": version},
            work=work,
        )


class OrderCancel(OrganizationScopedMixin, APIView):
    """POST orders/{id}/cancel/: CONFIRMED 주문의 모든 품목 예약을 풀고 CANCELLED로 바꾼다(1.0 확정 취소). 출고와 경합하면 한쪽만 성공한다."""

    allowed_roles = ORDER_WRITE_ROLES

    def post(self, request, org_id, order_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 주문이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        version, note = read_cancel_body(request.data)
        order_id = read_order_id(order_id)
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.cancel_order(self.organization_id, self.membership, order_id, version, note)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.cancel",
            target_key=str(order_id),
            canonical={"version": version, "note": note},
            work=work,
        )


class OrderCloseRemaining(OrganizationScopedMixin, APIView):
    """POST orders/{id}/close-remaining/: PARTIALLY_SHIPPED 주문의 남은 예약을 풀고 CLOSED로 바꾼다(2.0 기능 6, 잔량 취소). 출고와 경합하면 한쪽만 성공한다."""

    allowed_roles = SHIP_ROLES

    def post(self, request, org_id, order_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 주문이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        version, note = read_cancel_body(request.data, MAX_CLOSE_NOTE)
        order_id = read_order_id(order_id)
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.close_remaining(self.organization_id, self.membership, order_id, version, note)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.close_remaining",
            target_key=str(order_id),
            canonical={"version": version, "note": note},
            work=work,
        )


class OrderShip(OrganizationScopedMixin, APIView):
    """POST orders/{id}/ship/: CONFIRMED나 PARTIALLY_SHIPPED 주문을 출고한다. 본문은 version과 선택 lines(품목별 수량)다.

    lines가 없으면 잔량 전부를 출고한다. 있으면 그 수량만 출고하고 나머지 예약은 유지한다(모든 품목이 나가면 SHIPPED, 아니면 PARTIALLY_SHIPPED).
    """

    allowed_roles = SHIP_ROLES

    def post(self, request, org_id, order_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 주문이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        version, lines = read_ship_body(request.data)
        order_id = read_order_id(order_id)
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.ship_order(self.organization_id, self.membership, order_id, version, lines)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.ship",
            target_key=str(order_id),
            canonical=canonical_ship(version, lines),
            work=work,
        )


class OrderShipBatch(OrganizationScopedMixin, APIView):
    """POST orders/ship-batch/: CONFIRMED 주문 1~20건을 한 트랜잭션에서 전부 출고하거나 아무것도 바꾸지 않는다."""

    allowed_roles = SHIP_ROLES

    def post(self, request, org_id):
        # R31 순서: 헤더(400) -> 본문 형식(400) -> 모든 주문이 현재 조직에 있는지(404, 키 저장 안 함) -> run_idempotent.
        key = read_idempotency_key(request)
        items = read_ship_batch_body(request.data)
        order_ids = {order_id for order_id, _ in items}
        if SalesOrder.objects.filter(org_id=self.organization_id, id__in=order_ids).count() != len(order_ids):
            raise NotFound()
        # R32: 주문 배열의 순서는 의미가 없으므로 id 오름차순으로 정렬해 해시한다(순서만 바꾼 재요청은 같은 요청이다).
        items = sorted(items)

        def work():
            orders = services.ship_orders(self.organization_id, self.membership, items)
            return 200, {"orders": [{"id": str(order.id), "version": order.version} for order in orders]}

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.ship_batch",
            target_key="collection",
            canonical={"orders": [{"id": str(order_id), "version": version} for order_id, version in items]},
            work=work,
        )


class OrderReturnCreate(OrganizationScopedMixin, APIView):
    """POST orders/{id}/return/: 출고된 주문(SHIPPED, PARTIALLY_SHIPPED, CLOSED)에서 출고한 만큼 반품해 실재고로 되돌린다(2.0 기능 7, ADMIN과 WAREHOUSE).

    본문은 version, reason, 선택 note, lines(품목별 수량)다. 주문 상태는 바뀌지 않고 version만 오른다. 반품과 출고, 반품과 반품이 경합하면 주문 행 잠금에서 직렬화된다.
    """

    allowed_roles = SHIP_ROLES

    def post(self, request, org_id, order_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 주문이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        version, reason, note, lines = read_return_body(request.data)
        order_id = read_order_id(order_id)
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.return_order(self.organization_id, self.membership, order_id, version, reason, note, lines)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.return",
            target_key=str(order_id),
            canonical=canonical_return(version, reason, note, lines),
            work=work,
        )
