from django.conf import settings
from django.db.models import F, Q
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView
from rest_framework.views import APIView

from catalog.models import Product, normalize_sku
from config.api_exceptions import InvalidInput
from config.importexport import ExportColumn, ExportSource, ExportView
from config.money import check_unit_amount
from config.pagination import DATETIME, STR, UUID, Keyset, KeysetPagination
from config.query_params import is_storable_text, parse_uuid, read_search_text, read_sku_prefix, read_uuid_filters
from idempotency.service import read_idempotency_key, run_idempotent
from inventory import services
from inventory.models import MAX_ADJUST_NOTE, STOCK_LIMIT, AdjustReason, Receipt, StockBalance, StockMovement
from inventory.serializers import (
    ReceiptSerializer,
    StockAdjustSerializer,
    StockBalanceSerializer,
    StockMovementSerializer,
)
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Role
from sales.models import SalesOrder

STOCK_STATES = ("AVAILABLE", "OUT_OF_STOCK")


class StockBalanceList(OrganizationScopedMixin, ListAPIView):
    """재고 잔고 목록. SKU 선택 모달(Decisions 147)도 이 목록을 읽는다.

    쿼리: include_inactive(1 또는 true면 사용 안 함 상품도 담는다. 주문 상세의 참고 수량 읽기만 쓴다), sku(SKU 접두), q(SKU 접두 또는 상품 이름 부분 일치, 대소문자 무시), stock_state(AVAILABLE 판매 가능 1 이상,
    OUT_OF_STOCK 0, 없으면 전체), low_stock(1이면 판매 가능이 안전재고보다 작은 사용 중 상품만, stock_state와 AND, 2.0 기능 3), cursor, page_size. 응답에 as_of(이 쪽을 읽은 서버 시각)가 더해진다.
    모든 상품은 잔고 행을 가진다(없으면 입고가 STORAGE_INTEGRITY_ERROR). 그래서 이 목록이 사용 중인 상품 전체다(사용 안 함 상품은 빠진다).
    """

    allowed_roles = ANY_ROLE
    include_as_of = True
    serializer_class = StockBalanceSerializer
    pagination_class = KeysetPagination
    # product.sku ASC, product.id ASC. 상품 조인은 키 조건과 정렬에만 쓰고, 응답용 select_related는 쪽의 행에만 건다.
    keyset = Keyset("stock-balances", (("product__sku", STR), ("product_id", UUID)))

    def prepare_page(self, queryset):
        return queryset.select_related("product")

    def get_queryset(self):
        return stock_balance_queryset(self.request.query_params, self.organization_id)


def stock_balance_queryset(params, organization_id):
    """재고 목록과 재고 내보내기가 함께 쓰는 필터 해석(2.0 I-10: 파일과 목록이 같은 행을 고른다). 형식 오류는 400이다."""
    stock_state = params.get("stock_state")
    if stock_state is not None and stock_state not in STOCK_STATES:
        raise InvalidInput(
            [{"field": "/stock_state", "message": "AVAILABLE 또는 OUT_OF_STOCK 중 하나를 입력하세요."}]
        )

    low_stock = params.get("low_stock")
    if low_stock is not None and low_stock != "1":
        raise InvalidInput([{"field": "/low_stock", "message": "1을 입력하세요."}])
    low_stock = low_stock is not None

    # 사용 안 함 상품(1.0 기능 2)은 기본 목록과 SKU 선택 모달에서 빠진다. 상품 화면이 따로 보여 준다.
    include_inactive = params.get("include_inactive")
    if include_inactive is not None and include_inactive not in ("1", "true"):
        raise InvalidInput([{"field": "/include_inactive", "message": "1 또는 true를 입력하세요."}])
    queryset = StockBalance.objects.filter(org_id=organization_id)
    if include_inactive is None:
        queryset = queryset.filter(product__is_active=True)
    prefix = read_sku_prefix(params)
    if prefix:
        queryset = queryset.filter(product__sku__startswith=prefix)
    text = read_search_text(params)
    if text:
        # SKU는 저장 때 대문자로 정규화되므로 접두 검색은 대문자 값으로 하고(SKU 인덱스를 쓴다), 이름은 대소문자 무시
        # 부분 일치다. 두 lookup 모두 LIKE 와일드카드(% _)를 이스케이프한다.
        queryset = queryset.filter(
            Q(product__sku__startswith=normalize_sku(text)) | Q(product__name__icontains=text)
        )
    # alias는 SELECT에 싣지 않아 count와 키 조회에 열이 더해지지 않는다.
    if stock_state is not None or low_stock:
        queryset = queryset.alias(available=F("on_hand") - F("reserved"))
    if stock_state is not None:
        queryset = queryset.filter(available__gte=1) if stock_state == "AVAILABLE" else queryset.filter(available=0)
    if low_stock:
        # 2.0 기능 3: 판매 가능이 안전재고보다 작은 사용 중 상품(3-A, 판매 가능 0 포함). 안전재고 0은 판매 가능이 0 이상이라 자연히 빠진다.
        # stock_state와 AND다(E2-28). 사용 안 함 상품은 include_inactive가 있어도 뺀다.
        queryset = queryset.filter(product__is_active=True, product__safety_stock__gt=0, available__lt=F("product__safety_stock"))
    return queryset


EXPORT_STOCK_COLUMNS = (
    ExportColumn("SKU", "text", 20),
    ExportColumn("상품명", "text", 36),
    ExportColumn("실재고", "count"),
    ExportColumn("예약", "count"),
    ExportColumn("판매 가능", "count"),
    ExportColumn("안전재고", "count"),
)


class StockBalanceExport(ExportView):
    """재고 내보내기(GET stock-balances/export/, 2.0 I-10). 목록과 같은 필터(sku, q, stock_state, low_stock, include_inactive)로 고른 상품마다 한 행이다.

    모든 역할이 받는다(4-G a: 재고에는 금액 열이 없다). 쿼리 file_format(xlsx 기본, csv)이 형식이고 cursor와 page_size는 받지 않는다(전체를 한 파일로 준다).
    SKU 오름차순이고 한 스냅숏이며 첫 줄이 기준 시각이다. 행이 EXPORT_MAX_ROWS를 넘으면 400이다.
    """

    sheet_title = "재고"
    file_stem = "재고"
    ascii_stem = "stock-balances"

    def export_source(self):
        queryset = stock_balance_queryset(self.request.query_params, self.organization_id)
        count = queryset.count()
        if count > settings.EXPORT_MAX_ROWS:
            return ExportSource(EXPORT_STOCK_COLUMNS, count, ())
        rows = (
            (
                balance.product.sku,
                balance.product.name,
                balance.on_hand,
                balance.reserved,
                balance.on_hand - balance.reserved,
                balance.product.safety_stock,
            )
            for balance in queryset.select_related("product").order_by("product__sku", "product_id").iterator(chunk_size=2000)
        )
        return ExportSource(EXPORT_STOCK_COLUMNS, count, rows)


class StockMovementList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    serializer_class = StockMovementSerializer
    pagination_class = KeysetPagination
    # occurred_at DESC, id DESC.
    keyset = Keyset("stock-movements", (("occurred_at", DATETIME), ("id", UUID)), descending=True)

    def prepare_page(self, queryset):
        # 조인(상품, 행위자, 주문, 입고)은 돌려주는 행에만 건다.
        return queryset.select_related("product", "actor_user", "order_line__order", "receipt", "return_record")

    def get_queryset(self):
        params = self.request.query_params
        # R24 검사 순서: 형식 400 -> 두 출처 동시 400 -> 현재 조직에 없는 ID 404.
        filters = read_uuid_filters(params, ("product_id", "receipt_id", "order_id"))
        if "order_id" in filters and "receipt_id" in filters:
            message = "order_id와 receipt_id는 함께 보낼 수 없습니다."
            raise InvalidInput(
                [{"field": "/order_id", "message": message}, {"field": "/receipt_id", "message": message}]
            )

        queryset = StockMovement.objects.filter(org_id=self.organization_id)
        # 형식이 맞아도 현재 조직에 없는 ID는 404다. 다른 조직의 것인지 없는 것인지 구분하지 않는다.
        if "product_id" in filters:
            if not Product.objects.filter(org_id=self.organization_id, id=filters["product_id"]).exists():
                raise NotFound()
            queryset = queryset.filter(product_id=filters["product_id"])
        if "receipt_id" in filters:
            if not Receipt.objects.filter(org_id=self.organization_id, id=filters["receipt_id"]).exists():
                raise NotFound()
            queryset = queryset.filter(receipt_id=filters["receipt_id"])
        if "order_id" in filters:
            if not SalesOrder.objects.filter(org_id=self.organization_id, id=filters["order_id"]).exists():
                raise NotFound()
            queryset = queryset.filter(order_line__order_id=filters["order_id"])
        return queryset


RECEIPT_QUANTITY_MIN = 1
RECEIPT_QUANTITY_MAX = 1_000_000


def read_receipt_body(data):
    """입고 본문의 형식을 검증하고 정규화한다(저장 상태와 무관). (product_id: UUID, quantity: int, unit_cost: int 또는 None, purchase_order_line_id: UUID 또는 None)를 돌려준다.

    수량과 매입 단가(unit_cost, 1.0 기능 7, 정수 원)는 JSON 정수만 받는다. 불리언, 소수(5.0 포함), 문자열은 모두 거절한다.
    unit_cost가 없거나 null이면 여기서는 None으로 돌려주고 거절하지 않는다: 새 입고는 상품의 기본 매입가로 채우고 그것도 없으면 400이지만
    (ReceiptCreate의 work가 정한다), 단가 기능 전에 저장된 키의 재시도(옛 화면이 보낸 {product_id, quantity})는 work 앞에서 저장된 결과를 재생해야 한다.
    purchase_order_line_id(2.0 I-7, 발주 품목 ID)도 선택이다. 없거나 null이면 발주 없는 입고이고(1-B) None으로 돌려준다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    errors = []
    product_id = None
    raw_product = data.get("product_id")
    if raw_product is None:
        errors.append({"field": "/product_id", "message": "상품 ID를 입력하세요."})
    else:
        product_id = parse_uuid(raw_product) if isinstance(raw_product, str) else None
        if product_id is None:
            errors.append({"field": "/product_id", "message": "UUID 형식으로 입력하세요."})

    quantity = data.get("quantity")
    if quantity is None:
        errors.append({"field": "/quantity", "message": "수량을 입력하세요."})
    elif type(quantity) is not int:
        errors.append({"field": "/quantity", "message": "수량은 정수로 입력하세요."})
    elif not RECEIPT_QUANTITY_MIN <= quantity <= RECEIPT_QUANTITY_MAX:
        errors.append({"field": "/quantity", "message": "수량은 1 이상 1,000,000 이하로 입력하세요."})

    unit_cost = data.get("unit_cost")
    if unit_cost is not None:
        unit_cost = check_unit_amount(unit_cost, "매입 단가", "/unit_cost", errors)

    purchase_order_line_id = None
    raw_line = data.get("purchase_order_line_id")
    if raw_line is not None:
        purchase_order_line_id = parse_uuid(raw_line) if isinstance(raw_line, str) else None
        if purchase_order_line_id is None:
            errors.append({"field": "/purchase_order_line_id", "message": "UUID 형식으로 입력하세요."})

    if errors:
        raise InvalidInput(errors)
    return product_id, quantity, unit_cost, purchase_order_line_id


class ReceiptCreate(OrganizationScopedMixin, APIView):
    allowed_roles = (Role.ADMIN, Role.WAREHOUSE)

    def post(self, request, org_id):
        key = read_idempotency_key(request)
        product_id, quantity, unit_cost, purchase_order_line_id = read_receipt_body(request.data)

        def work():
            # 매입 단가를 생략하면(없음과 null이 같다) 상품의 기본 매입가를 쓰고(services.receive가 상품 행을 잠근 뒤 읽는다), 그것도 없으면 400이다.
            # 해석한 값은 입고 행과 저장되는 응답(unit_cost, amount)에 담긴다: 같은 키의 재시도는 work 앞에서 저장된 응답을 재생하므로
            # 그 사이에 기본 매입가가 바뀌어도 같은 결과다. 요청 본문의 해시는 보낸 그대로(단가 없음)라 단가 기능 전의 키 재시도도 재생된다.
            # 새 요청의 400은 저장되지 않는다.
            result = services.receive(
                self.organization_id, self.membership, product_id, quantity, unit_cost, purchase_order_line_id
            )
            return 201, ReceiptSerializer(result).data

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="receipts.create",
            target_key="collection",
            # 단가와 발주 품목은 있을 때만 해시에 담는다(주문 canonical_lines와 같다): 단가 기능 전, 발주 연결 전에 저장된 키의 본문과 같은 해시다.
            canonical={
                "product_id": str(product_id),
                "quantity": quantity,
                **({"unit_cost": unit_cost} if unit_cost is not None else {}),
                **({"purchase_order_line_id": str(purchase_order_line_id)} if purchase_order_line_id is not None else {}),
            },
            work=work,
        )


ADJUST_FIELDS = ("counted_quantity", "expected_on_hand", "reason", "note")


# 칸 이름과 받침에 맞는 조사(목적격, 주제). 「실사 수량」은 받침이 있어 을/은, 「화면이 본 실재고」는 없어서 를/는이다.
COUNT_LABELS = {
    "counted_quantity": ("실사 수량", "을", "은"),
    "expected_on_hand": ("화면이 본 실재고", "를", "는"),
}


def read_stock_count(data, name, errors):
    """0 이상 저장 상한 이하의 JSON 정수를 돌려준다. 문제가 있으면 errors에 더하고 None을 돌려준다(불리언, 소수, 문자열은 거절)."""
    value = data.get(name)
    label, object_particle, topic_particle = COUNT_LABELS[name]
    if value is None:
        errors.append({"field": "/" + name, "message": f"{label}{object_particle} 입력하세요."})
    elif type(value) is not int:
        errors.append({"field": "/" + name, "message": f"{label}{topic_particle} 정수로 입력하세요."})
    elif not 0 <= value <= STOCK_LIMIT:
        errors.append(
            {"field": "/" + name, "message": f"{label}{topic_particle} 0 이상 2,147,483,647 이하로 입력하세요."}
        )
    else:
        return value
    return None


def read_adjust_body(data):
    """재고 조정 본문 {counted_quantity, expected_on_hand, reason, note?}의 형식을 검증하고 정규화한다(저장 상태와 무관).

    (counted_quantity, expected_on_hand, reason, note)를 돌려준다. 오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다.
    note는 앞뒤 공백을 자르고 비면 None이다. 사유가 OTHER이면 note가 꼭 있어야 한다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    errors = [
        {"field": "/" + str(key).replace("~", "~0").replace("/", "~1"), "message": "허용하지 않는 항목입니다."}
        for key in data
        if key not in ADJUST_FIELDS
    ]
    counted = read_stock_count(data, "counted_quantity", errors)
    expected = read_stock_count(data, "expected_on_hand", errors)

    reason = data.get("reason")
    if reason is None:
        errors.append({"field": "/reason", "message": "사유를 고르세요."})
        reason = None
    elif not isinstance(reason, str) or reason not in AdjustReason.values:
        errors.append({"field": "/reason", "message": "기초재고, 실사 차이, 파손·분실, 기타 중 하나를 고르세요."})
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
            elif len(note) > MAX_ADJUST_NOTE:
                errors.append({"field": "/note", "message": f"메모는 {MAX_ADJUST_NOTE}자 이하로 입력하세요."})
                note_ok = False
            note = note or None
    if note_ok and reason == AdjustReason.OTHER and note is None:
        errors.append({"field": "/note", "message": "사유가 기타이면 메모를 입력하세요."})

    if errors:
        raise InvalidInput(errors)
    return counted, expected, reason, note


class StockAdjust(OrganizationScopedMixin, APIView):
    """POST stock-balances/{product_id}/adjust/: 실사 수량(조정 뒤 실재고)으로 실재고를 맞춘다(1.0 재고 조정, ADMIN과 WAREHOUSE)."""

    allowed_roles = (Role.ADMIN, Role.WAREHOUSE)

    def post(self, request, org_id, product_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 상품이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        counted, expected, reason, note = read_adjust_body(request.data)
        product_uuid = parse_uuid(product_id)
        if product_uuid is None or not Product.objects.filter(org_id=self.organization_id, id=product_uuid).exists():
            raise NotFound()

        def work():
            result = services.adjust_stock(
                self.organization_id, self.membership, product_uuid, counted, expected, reason, note
            )
            return 200, StockAdjustSerializer(result).data

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="stock.adjust",
            target_key=str(product_uuid),
            canonical={
                "counted_quantity": counted,
                "expected_on_hand": expected,
                "reason": reason,
                "note": note,
            },
            work=work,
        )
