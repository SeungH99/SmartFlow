import unicodedata

from django.db.models import Q
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView
from rest_framework.views import APIView

from catalog import services
from catalog.models import Product, normalize_sku
from catalog.serializers import ProductRowSerializer
from config.api_exceptions import InvalidInput
from config.importexport import Column, ImportSpec, ImportView, build_template, xlsx_response
from config.money import check_unit_amount
from config.pagination import DATETIME, STR, UUID, Keyset, KeysetPagination
from config.query_params import is_storable_text, parse_uuid, read_search_text, read_sku_prefix
from idempotency.service import read_idempotency_key, run_idempotent
from inventory.models import STOCK_LIMIT
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Role

# 상품 쓰기는 ADMIN만 한다(1.0 계획 2절). 읽기는 모든 역할이다.
PRODUCT_WRITE_ROLES = (Role.ADMIN,)
MAX_SKU_LENGTH = 64
MAX_NAME_LENGTH = 200

# 정렬: 기본은 SKU 오름차순이다. ordering=newest는 등록 시각 내림차순이고 상품 화면이 쓴다(등록한 상품이 맨 위에 보인다).
KEYSET_BY_SKU = Keyset("products", (("sku", STR), ("id", UUID)))
KEYSET_NEWEST = Keyset("products-newest", (("created_at", DATETIME), ("id", UUID)), descending=True)
ORDERINGS = ("sku", "newest")
STATUSES = ("ACTIVE", "INACTIVE")


def pointer(name):
    return "/" + name


def read_sku(value, errors):
    """SKU를 정규화(모든 공백 제거, 대문자)해 돌려준다. 문제가 있으면 errors에 더하고 None을 돌려준다."""
    if not isinstance(value, str):
        errors.append({"field": "/sku", "message": "SKU는 문자열로 입력하세요."})
        return None
    sku = normalize_sku(value)
    if not sku:
        errors.append({"field": "/sku", "message": "SKU를 입력하세요."})
    elif len(sku) > MAX_SKU_LENGTH:
        errors.append({"field": "/sku", "message": f"SKU는 {MAX_SKU_LENGTH}자 이하로 입력하세요."})
    elif not is_storable_text(sku) or not sku.isprintable():
        errors.append({"field": "/sku", "message": services.SKU_CHARACTER_MESSAGE})
    else:
        return sku
    return None


def read_name(value, errors):
    """상품명을 앞뒤 공백을 자른 한 줄 문자열로 돌려준다. 문제가 있으면 errors에 더하고 None을 돌려준다."""
    if not isinstance(value, str):
        errors.append({"field": "/name", "message": "상품명은 문자열로 입력하세요."})
        return None
    name = value.strip()
    if not name:
        errors.append({"field": "/name", "message": "상품명을 입력하세요."})
    elif len(name) > MAX_NAME_LENGTH:
        errors.append({"field": "/name", "message": f"상품명은 {MAX_NAME_LENGTH}자 이하로 입력하세요."})
    elif not is_storable_text(name) or any(unicodedata.category(char) == "Cc" for char in name):
        errors.append({"field": "/name", "message": "사용할 수 없는 문자가 있습니다."})
    else:
        return name
    return None


def read_product_body(data, *, creating):
    """상품 본문의 형식을 검증하고 정규화한다(저장 상태와 무관). 오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다.

    등록은 sku와 name이 모두 필요하다. 수정은 sku, name, is_active, default_price, default_cost, safety_stock 중 하나 이상을 받고 보낸 것만 돌려준다.
    is_active는 JSON 불리언만 받는다. default_price(1.0 기능 7, 선택)는 정수 원이거나 null(기본 판매가 없음)이다.
    default_cost(기본 매입가, 선택)도 같다: 정수 원이거나 null(없음)이다.
    등록은 default_price, default_cost가 없거나 null이면 값에 넣지 않는다(없음). 수정은 null도 값에 넣는다(지움). 키를 보내지 않으면 그대로다.
    safety_stock(2.0 기능 3, 선택)은 0 이상 STOCK_LIMIT 이하의 JSON 정수다(0이 사용 안 함). null은 받지 않는다(지움이 아니라 0이 사용 안 함이다).
    보낸 때만 값에 넣는다: 이 값이 있는 요청만 해시가 달라지므로 안전재고 기능 전에 저장된 키(수정은 {name} 같은 본문)의 재시도가 그대로 재생된다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    allowed = (
        ("sku", "name", "default_price", "default_cost", "safety_stock")
        if creating
        else ("sku", "name", "is_active", "default_price", "default_cost", "safety_stock")
    )
    errors = [
        {"field": pointer(str(key).replace("~", "~0").replace("/", "~1")), "message": "허용하지 않는 항목입니다."}
        for key in data
        if key not in allowed
    ]
    values = {}
    if creating or "sku" in data:
        if "sku" not in data or data["sku"] is None:
            errors.append({"field": "/sku", "message": "SKU를 입력하세요."})
        else:
            sku = read_sku(data["sku"], errors)
            if sku is not None:
                values["sku"] = sku
    if creating or "name" in data:
        if "name" not in data or data["name"] is None:
            errors.append({"field": "/name", "message": "상품명을 입력하세요."})
        else:
            name = read_name(data["name"], errors)
            if name is not None:
                values["name"] = name
    if "default_price" in data and (data["default_price"] is not None or not creating):
        if data["default_price"] is None:
            values["default_price"] = None
        else:
            default_price = check_unit_amount(data["default_price"], "기본 판매가", "/default_price", errors)
            if default_price is not None:
                values["default_price"] = default_price
    if "default_cost" in data and (data["default_cost"] is not None or not creating):
        if data["default_cost"] is None:
            values["default_cost"] = None
        else:
            default_cost = check_unit_amount(data["default_cost"], "기본 매입가", "/default_cost", errors)
            if default_cost is not None:
                values["default_cost"] = default_cost
    if "safety_stock" in data:
        safety_stock = data["safety_stock"]
        if type(safety_stock) is not int:
            errors.append({"field": "/safety_stock", "message": "안전재고는 개수(정수)로 입력하세요."})
        elif not 0 <= safety_stock <= STOCK_LIMIT:
            errors.append({"field": "/safety_stock", "message": "안전재고는 0 이상 2,147,483,647 이하로 입력하세요."})
        else:
            values["safety_stock"] = safety_stock
    if "is_active" in data and not creating:
        if type(data["is_active"]) is not bool:
            errors.append({"field": "/is_active", "message": "사용 여부는 true 또는 false로 입력하세요."})
        else:
            values["is_active"] = data["is_active"]
    if not creating and not any(key in data for key in allowed) and not errors:
        errors.append({"field": "", "message": "바꿀 항목을 하나 이상 입력하세요."})

    if errors:
        raise InvalidInput(errors)
    return values


def row_body(organization_id, product_id):
    return ProductRowSerializer(services.product_row(organization_id, product_id)).data


class ProductList(OrganizationScopedMixin, ListAPIView):
    """상품 목록(GET)과 등록(POST).

    쿼리: sku(SKU 접두), q(SKU 접두 또는 상품명 부분 일치, 대소문자 무시), status(ACTIVE 사용, INACTIVE 사용 안 함, 없으면 전체),
    ordering(sku 기본, newest 등록 시각 내림차순), cursor, page_size. 사용 안 함 상품도 이 목록에는 나온다(상품 관리 화면이 읽는다).
    """

    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "POST": PRODUCT_WRITE_ROLES}
    serializer_class = ProductRowSerializer
    pagination_class = KeysetPagination

    @property
    def keyset(self):
        return KEYSET_NEWEST if self.request.query_params.get("ordering") == "newest" else KEYSET_BY_SKU

    def prepare_page(self, queryset):
        # has_history 서브쿼리는 돌려주는 행에만 건다.
        return services.annotate_has_history(queryset)

    def get_queryset(self):
        params = self.request.query_params
        status = params.get("status")
        ordering = params.get("ordering")
        errors = []
        if status is not None and status not in STATUSES:
            errors.append({"field": "/status", "message": "ACTIVE 또는 INACTIVE 중 하나를 입력하세요."})
        if ordering is not None and ordering not in ORDERINGS:
            errors.append({"field": "/ordering", "message": "sku 또는 newest 중 하나를 입력하세요."})
        if errors:
            raise InvalidInput(errors)

        queryset = Product.objects.filter(org_id=self.organization_id)
        prefix = read_sku_prefix(params)
        if prefix:
            queryset = queryset.filter(sku__startswith=prefix)
        text = read_search_text(params)
        if text:
            queryset = queryset.filter(Q(sku__startswith=normalize_sku(text)) | Q(name__icontains=text))
        if status is not None:
            queryset = queryset.filter(is_active=(status == "ACTIVE"))
        return queryset

    def post(self, request, org_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> run_idempotent. 같은 SKU는 work 안에서 저장되는 409다.
        key = read_idempotency_key(request)
        values = read_product_body(request.data, creating=True)

        def work():
            product = services.create_product(
                self.organization_id,
                values["sku"],
                values["name"],
                values.get("default_price"),
                values.get("default_cost"),
                values.get("safety_stock", 0),
            )
            return 201, row_body(self.organization_id, product.id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="products.create",
            target_key="collection",
            canonical=values,
            work=work,
        )


# ---------- 엑셀 가져오기(2.0 기능 4) ----------

PRODUCT_IMPORT_COLUMNS = (
    Column("SKU", "sku", "text"),
    Column("상품명", "name", "text"),
    Column("기본 판매가", "default_price", "count"),
    Column("기본 매입가", "default_cost", "count"),
    Column("안전재고", "safety_stock", "count"),
)


def _existing_skus(organization_id, skus):
    return set(Product.objects.filter(org_id=organization_id, sku__in=skus).values_list("sku", flat=True))


# 행 규칙은 상품 등록과 같은 read_product_body와 services.create_products다(SKU 정규화·유일, 단가·안전재고 범위, 제어 문자).
PRODUCT_IMPORT = ImportSpec(
    kind="products",
    operation="products.import",
    columns=PRODUCT_IMPORT_COLUMNS,
    key_field="sku",
    key_header="SKU",
    taken_label="SKU",
    read_body=lambda data: read_product_body(data, creating=True),
    existing_keys=_existing_skus,
    create_all=lambda organization_id, items: services.create_products(organization_id, items),
    sort_key=lambda values: values["sku"],
)


class ProductImport(ImportView, APIView):
    """상품 가져오기(POST products/import/). multipart 파일 한 개(file). ?dry_run=1은 아무것도 쓰지 않고 검증 결과만 돌려준다.

    적용은 Idempotency-Key가 필요하고 한 트랜잭션이다(오류가 하나라도 있으면 0건). 쓰기 권한은 상품 등록과 같다(ADMIN).
    """

    allowed_roles = PRODUCT_WRITE_ROLES
    import_spec = PRODUCT_IMPORT


class ProductImportTemplate(OrganizationScopedMixin, APIView):
    """빈 양식 xlsx(GET products/import/template/). 가져오기와 같은 역할이 받는다."""

    allowed_roles = PRODUCT_WRITE_ROLES

    def get(self, request, org_id):
        return xlsx_response(build_template(PRODUCT_IMPORT_COLUMNS, (20, 36, 14, 14, 12), "상품"), "상품_가져오기_양식.xlsx")


class ProductDetail(OrganizationScopedMixin, APIView):
    """상품 수정(PATCH)과 삭제(DELETE). 둘 다 ADMIN만이다."""

    allowed_roles = PRODUCT_WRITE_ROLES

    def get_product_id(self):
        product_id = parse_uuid(self.kwargs["product_id"])
        if product_id is None:
            raise NotFound()
        return product_id

    def patch(self, request, org_id, product_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> 경로 상품이 현재 조직에 있는지(404, 키 저장 안 함) -> run_idempotent.
        key = read_idempotency_key(request)
        changes = read_product_body(request.data, creating=False)
        product_id = self.get_product_id()
        if not Product.objects.filter(org_id=self.organization_id, id=product_id).exists():
            raise NotFound()

        def work():
            services.update_product(self.organization_id, product_id, changes)
            return 200, row_body(self.organization_id, product_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="products.update",
            target_key=str(product_id),
            canonical=changes,
            work=work,
        )

    def delete(self, request, org_id, product_id):
        """이력 없는 상품 삭제. 주문 삭제처럼 존재 확인(404)을 work 안에 둔다: 지운 뒤의 같은 키 재시도가 저장된 200을 재생해야 한다."""
        key = read_idempotency_key(request)
        product_id = self.get_product_id()

        def work():
            deleted_id, sku = services.delete_product(self.organization_id, product_id)
            return 200, {"id": str(deleted_id), "sku": sku}

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="products.delete",
            target_key=str(product_id),
            canonical={},
            work=work,
        )
