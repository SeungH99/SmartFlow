from django.db.models import Exists, OuterRef, Q
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView, RetrieveAPIView
from rest_framework.views import APIView

from catalog.models import normalize_sku
from config.api_exceptions import InvalidInput
from config.pagination import ListPagination
from config.query_params import parse_uuid
from idempotency.service import read_idempotency_key, run_idempotent
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Role
from sales import services
from sales.models import MAX_LINE_QUANTITY, MAX_LINES, OrderLine, OrderStatus, SalesOrder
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


def pointer(*parts):
    """JSON Pointer(RFC 6901)를 만든다. 조각 안의 ~와 /는 이스케이프한다. 조각이 없으면 빈 문자열(본문 전체)이다."""
    return "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in parts)


def read_order_body(data, *, with_version):
    """주문 본문(생성은 lines, 수정은 lines와 version)의 형식을 검증하고 정규화한다(저장 상태와 무관, R15).

    오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다. 정수는 JSON 정수만 받는다(불리언, 소수, 문자열 거절).
    돌려주는 값은 (lines, version)이다. lines는 요청 배열 순서의 [(UUID, 수량)]이고 생성에는 version이 None이다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    errors = []
    allowed = {"lines", "version"} if with_version else {"lines"}
    for key in data:
        if key not in allowed:
            errors.append({"field": pointer(key), "message": "허용하지 않는 항목입니다."})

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
                if key not in ("product_id", "quantity"):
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
            lines.append((product_id, quantity))

    version = None
    if with_version:
        version = check_version(data, errors)

    if errors:
        raise InvalidInput(errors)
    return lines, version


def check_version(data, errors):
    """본문의 version을 JSON 정수 1~MAX_VERSION으로 검사한다. 오류는 errors에 더하고 값을 돌려준다."""
    version = data.get("version")
    if version is None:
        errors.append({"field": "/version", "message": "버전을 입력하세요."})
    elif type(version) is not int:
        errors.append({"field": "/version", "message": "버전은 정수로 입력하세요."})
    elif not 1 <= version <= MAX_VERSION:
        errors.append({"field": "/version", "message": f"버전은 1 이상 {MAX_VERSION:,} 이하로 입력하세요."})
    return version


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


def read_order_id(raw):
    """경로의 주문 ID를 UUID로 바꾼다. 형식이 틀리면 404다(R25, 조직 ID와 같은 처리)."""
    order_id = parse_uuid(raw)
    if order_id is None:
        raise NotFound()
    return order_id


def canonical_lines(lines):
    """멱등 해시용 정규 품목 목록. 요청 순서를 그대로 둔다(API 명세서 5절).

    품목 순서가 표시 순서(position)이므로 같은 키로 순서만 바꾼 요청은 다른 요청이고 409 IDEMPOTENCY_KEY_CONFLICT다.
    """
    return [{"product_id": str(product_id), "quantity": quantity} for product_id, quantity in lines]


class OrderList(OrganizationScopedMixin, ListAPIView):
    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "POST": ORDER_WRITE_ROLES}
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

    def post(self, request, org_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> run_idempotent.
        key = read_idempotency_key(request)
        lines, _ = read_order_body(request.data, with_version=False)

        def work():
            order = services.create_order(self.organization_id, lines)
            return 201, order_detail_body(self.organization_id, order.id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.create",
            target_key="collection",
            canonical={"lines": canonical_lines(lines)},
            work=work,
        )


class OrderDetail(OrganizationScopedMixin, RetrieveAPIView):
    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "PATCH": ORDER_WRITE_ROLES}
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
        lines, version = read_order_body(request.data, with_version=True)
        order_id = self.get_order_id()
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.update_order(self.organization_id, order_id, version, lines)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.update",
            target_key=str(order_id),
            canonical={"lines": canonical_lines(lines), "version": version},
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


class OrderShip(OrganizationScopedMixin, APIView):
    """POST orders/{id}/ship/: CONFIRMED 주문 전체를 출고한다. 본문은 version만 받는다(전송 수량 필드는 없다)."""

    allowed_roles = SHIP_ROLES

    def post(self, request, org_id, order_id):
        # R16 순서: 헤더(400) -> 본문 형식(400) -> 경로 주문이 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        version = read_version_body(request.data)
        order_id = read_order_id(order_id)
        if not SalesOrder.objects.filter(org_id=self.organization_id, id=order_id).exists():
            raise NotFound()

        def work():
            services.ship_order(self.organization_id, self.membership, order_id, version)
            return 200, order_detail_body(self.organization_id, order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="orders.ship",
            target_key=str(order_id),
            canonical={"version": version},
            work=work,
        )
