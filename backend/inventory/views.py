from django.db.models import F
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView

from catalog.models import Product
from config.api_exceptions import InvalidInput
from config.pagination import ListPagination
from config.query_params import read_sku_prefix, read_uuid_filters
from inventory.models import Receipt, StockBalance, StockMovement
from inventory.serializers import StockBalanceSerializer, StockMovementSerializer
from organizations.access import ANY_ROLE, OrganizationScopedMixin

STOCK_STATES = ("AVAILABLE", "OUT_OF_STOCK")


class StockBalanceList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    serializer_class = StockBalanceSerializer
    pagination_class = ListPagination

    def get_queryset(self):
        params = self.request.query_params
        stock_state = params.get("stock_state")
        if stock_state is not None and stock_state not in STOCK_STATES:
            raise InvalidInput(
                [{"field": "/stock_state", "message": "AVAILABLE 또는 OUT_OF_STOCK 중 하나를 입력하세요."}]
            )

        queryset = StockBalance.objects.filter(org_id=self.organization_id).select_related("product")
        prefix = read_sku_prefix(params)
        if prefix:
            queryset = queryset.filter(product__sku__startswith=prefix)
        if stock_state is not None:
            queryset = queryset.annotate(available=F("on_hand") - F("reserved"))
            queryset = queryset.filter(available__gte=1) if stock_state == "AVAILABLE" else queryset.filter(available=0)
        return queryset.order_by("product__sku", "product_id")


class StockMovementList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    serializer_class = StockMovementSerializer
    pagination_class = ListPagination

    def get_queryset(self):
        params = self.request.query_params
        if "order_id" in params:
            # R10: 주문 출처 필터는 T3에서 더한다.
            raise InvalidInput([{"field": "/order_id", "message": "아직 지원하지 않는 필터입니다."}])
        filters = read_uuid_filters(params, ("product_id", "receipt_id"))

        queryset = StockMovement.objects.filter(org_id=self.organization_id).select_related(
            "product", "actor_user"
        )
        # 형식이 맞아도 현재 조직에 없는 ID는 404다. 다른 조직의 것인지 없는 것인지 구분하지 않는다.
        if "product_id" in filters:
            if not Product.objects.filter(org_id=self.organization_id, id=filters["product_id"]).exists():
                raise NotFound()
            queryset = queryset.filter(product_id=filters["product_id"])
        if "receipt_id" in filters:
            if not Receipt.objects.filter(org_id=self.organization_id, id=filters["receipt_id"]).exists():
                raise NotFound()
            queryset = queryset.filter(receipt_id=filters["receipt_id"])
        return queryset.order_by("-occurred_at", "-id")
