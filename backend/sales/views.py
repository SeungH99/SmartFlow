from django.db.models import Exists, OuterRef, Q
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView, RetrieveAPIView

from catalog.models import normalize_sku
from config.api_exceptions import InvalidInput
from config.pagination import ListPagination
from config.query_params import parse_uuid
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from sales.models import OrderLine, OrderStatus, SalesOrder
from sales.serializers import (
    OrderDetailSerializer,
    OrderListSerializer,
    annotate_order_summary,
    order_detail_queryset,
)


class OrderList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    serializer_class = OrderListSerializer
    pagination_class = ListPagination

    def get_queryset(self):
        params = self.request.query_params
        status = params.get("status")
        if status == "":
            status = None
        if status is not None and status not in OrderStatus.values:
            raise InvalidInput(
                [{"field": "/status", "message": "DRAFT, CONFIRMED, SHIPPED 중 하나를 입력하세요."}]
            )

        # 현재 조직으로 먼저 좁힌다.
        queryset = SalesOrder.objects.filter(org_id=self.organization_id)
        if status is not None:
            queryset = queryset.filter(status=status)

        q = params.get("q", "").strip()
        if q:
            # 주문 번호 접두(대소문자 무시) 또는 품목 SKU 접두. startswith 계열은 LIKE 와일드카드를 이스케이프한다.
            # 품목은 EXISTS로 찾으므로 여러 품목이 맞아도 주문은 한 번만 나온다.
            sku_match = Exists(
                OrderLine.objects.filter(
                    org_id=self.organization_id,
                    order=OuterRef("pk"),
                    product__sku__startswith=normalize_sku(q),
                )
            )
            queryset = queryset.filter(Q(order_no__istartswith=q) | Q(sku_match))
        return annotate_order_summary(queryset).order_by("-updated_at", "-id")


class OrderDetail(OrganizationScopedMixin, RetrieveAPIView):
    allowed_roles = ANY_ROLE
    serializer_class = OrderDetailSerializer

    def get_object(self):
        # R25: UUID가 아니거나 현재 조직에 없으면(다른 조직 포함) 같은 404다.
        order_id = parse_uuid(self.kwargs["order_id"])
        if order_id is None:
            raise NotFound()
        queryset = order_detail_queryset(SalesOrder.objects.filter(org_id=self.organization_id))
        try:
            return queryset.get(id=order_id)
        except SalesOrder.DoesNotExist:
            raise NotFound() from None
