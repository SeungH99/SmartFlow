from rest_framework.generics import ListAPIView

from catalog.models import Product
from catalog.serializers import ProductSerializer
from config.pagination import STR, UUID, Keyset, KeysetPagination
from config.query_params import read_sku_prefix
from organizations.access import ANY_ROLE, OrganizationScopedMixin


class ProductList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    serializer_class = ProductSerializer
    pagination_class = KeysetPagination
    # 정렬은 keyset이 정한다: sku ASC, id ASC.
    keyset = Keyset("products", (("sku", STR), ("id", UUID)))

    def get_queryset(self):
        queryset = Product.objects.filter(org_id=self.organization_id)
        prefix = read_sku_prefix(self.request.query_params)
        if prefix:
            queryset = queryset.filter(sku__startswith=prefix)
        return queryset
