from django.db.models import F, Q
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView
from rest_framework.views import APIView

from catalog.models import Product, normalize_sku
from config.api_exceptions import InvalidInput
from config.pagination import DATETIME, STR, UUID, Keyset, KeysetPagination
from config.query_params import parse_uuid, read_search_text, read_sku_prefix, read_uuid_filters
from idempotency.service import read_idempotency_key, run_idempotent
from inventory import services
from inventory.models import Receipt, StockBalance, StockMovement
from inventory.serializers import ReceiptSerializer, StockBalanceSerializer, StockMovementSerializer
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Role
from sales.models import SalesOrder

STOCK_STATES = ("AVAILABLE", "OUT_OF_STOCK")


class StockBalanceList(OrganizationScopedMixin, ListAPIView):
    """재고 잔고 목록. SKU 선택 모달(Decisions 147)도 이 목록을 읽는다.

    쿼리: include_inactive(1 또는 true면 사용 안 함 상품도 담는다. 주문 상세의 참고 수량 읽기만 쓴다), sku(SKU 접두), q(SKU 접두 또는 상품 이름 부분 일치, 대소문자 무시), stock_state(AVAILABLE 판매 가능 1 이상,
    OUT_OF_STOCK 0, 없으면 전체), cursor, page_size. 응답에 as_of(이 쪽을 읽은 서버 시각)가 더해진다.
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
        params = self.request.query_params
        stock_state = params.get("stock_state")
        if stock_state is not None and stock_state not in STOCK_STATES:
            raise InvalidInput(
                [{"field": "/stock_state", "message": "AVAILABLE 또는 OUT_OF_STOCK 중 하나를 입력하세요."}]
            )

        # 사용 안 함 상품(1.0 기능 2)은 기본 목록과 SKU 선택 모달에서 빠진다. 상품 화면이 따로 보여 준다.
        include_inactive = params.get("include_inactive")
        if include_inactive is not None and include_inactive not in ("1", "true"):
            raise InvalidInput([{"field": "/include_inactive", "message": "1 또는 true를 입력하세요."}])
        queryset = StockBalance.objects.filter(org_id=self.organization_id)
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
        if stock_state is not None:
            # alias는 SELECT에 싣지 않아 count와 키 조회에 열이 더해지지 않는다.
            queryset = queryset.alias(available=F("on_hand") - F("reserved"))
            queryset = queryset.filter(available__gte=1) if stock_state == "AVAILABLE" else queryset.filter(available=0)
        return queryset


class StockMovementList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    serializer_class = StockMovementSerializer
    pagination_class = KeysetPagination
    # occurred_at DESC, id DESC.
    keyset = Keyset("stock-movements", (("occurred_at", DATETIME), ("id", UUID)), descending=True)

    def prepare_page(self, queryset):
        # 조인(상품, 행위자, 주문, 입고)은 돌려주는 행에만 건다.
        return queryset.select_related("product", "actor_user", "order_line__order", "receipt")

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
    """입고 본문의 형식을 검증하고 정규화한다(저장 상태와 무관). (product_id: UUID, quantity: int)를 돌려준다.

    수량은 JSON 정수만 받는다. 불리언, 소수(5.0 포함), 문자열은 모두 거절한다.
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

    if errors:
        raise InvalidInput(errors)
    return product_id, quantity


class ReceiptCreate(OrganizationScopedMixin, APIView):
    allowed_roles = (Role.ADMIN, Role.WAREHOUSE)

    def post(self, request, org_id):
        key = read_idempotency_key(request)
        product_id, quantity = read_receipt_body(request.data)

        def work():
            result = services.receive(self.organization_id, self.membership, product_id, quantity)
            return 201, ReceiptSerializer(result).data

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="receipts.create",
            target_key="collection",
            canonical={"product_id": str(product_id), "quantity": quantity},
            work=work,
        )
