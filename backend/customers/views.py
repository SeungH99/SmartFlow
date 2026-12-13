import unicodedata

from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView
from rest_framework.views import APIView

from config.api_exceptions import InvalidInput
from config.importexport import Column, ImportSpec, ImportView, build_template, xlsx_response
from config.pagination import DATETIME, UUID, Keyset, KeysetPagination
from config.query_params import is_storable_text, parse_uuid, read_search_text
from customers import services
from customers.models import MAX_CONTACT_MEMO_LENGTH, MAX_CONTACT_NAME_LENGTH, MAX_NAME_LENGTH, Customer
from customers.serializers import CustomerRowSerializer
from idempotency.service import read_idempotency_key, run_idempotent
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Role

# 거래처 쓰기는 ADMIN과 SALES가 한다(1.0 계획 4절). 읽기는 주문을 볼 수 있는 모든 역할이다(주문 화면이 거래처 이름을 보인다).
CUSTOMER_WRITE_ROLES = (Role.ADMIN, Role.SALES)

# 최신 등록순(created_at 내림차순)이다. 이름은 공백을 담을 수 있어 키셋 정렬 키로 쓰지 않는다.
KEYSET_NEWEST = Keyset("customers", (("created_at", DATETIME), ("id", UUID)), descending=True)
STATUSES = ("ACTIVE", "INACTIVE")
TEXT_FIELDS = (
    ("name", "거래처 이름", MAX_NAME_LENGTH),
    ("contact_name", "담당자", MAX_CONTACT_NAME_LENGTH),
    ("contact_memo", "연락처 메모", MAX_CONTACT_MEMO_LENGTH),
)


def read_text(field, label, limit, value, errors, *, required):
    """앞뒤 공백을 자른 한 줄 문자열을 돌려준다. 문제가 있으면 errors에 더하고 None을 돌려준다.

    선택 칸(required가 False)은 null이나 공백뿐인 값을 빈 문자열로 본다.
    """
    pointer = "/" + field
    if value is None:
        if not required:
            return ""
        errors.append({"field": pointer, "message": f"{label}을(를) 입력하세요."})
        return None
    if not isinstance(value, str):
        errors.append({"field": pointer, "message": f"{label}은(는) 문자열로 입력하세요."})
        return None
    text = value.strip()
    if not text and required:
        errors.append({"field": pointer, "message": f"{label}을(를) 입력하세요."})
    elif len(text) > limit:
        errors.append({"field": pointer, "message": f"{label}은(는) {limit}자 이하로 입력하세요."})
    elif not is_storable_text(text) or any(unicodedata.category(char) == "Cc" for char in text):
        errors.append({"field": pointer, "message": "사용할 수 없는 문자가 있습니다."})
    else:
        return text
    return None


def read_customer_body(data, *, creating):
    """거래처 본문의 형식을 검증하고 정규화한다(저장 상태와 무관). 오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다.

    등록은 name이 필요하고 contact_name, contact_memo는 선택이다. 수정은 name, contact_name, contact_memo, is_active 중 하나
    이상을 받고 보낸 것만 돌려준다. is_active는 JSON 불리언만 받는다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    allowed = ("name", "contact_name", "contact_memo") if creating else ("name", "contact_name", "contact_memo", "is_active")
    errors = [
        {"field": "/" + str(key).replace("~", "~0").replace("/", "~1"), "message": "허용하지 않는 항목입니다."}
        for key in data
        if key not in allowed
    ]
    values = {}
    for field, label, limit in TEXT_FIELDS:
        required = field == "name"
        if field not in data:
            if creating and required:
                errors.append({"field": "/name", "message": f"{label}을(를) 입력하세요."})
            elif creating:
                values[field] = ""
            continue
        text = read_text(field, label, limit, data[field], errors, required=required)
        if text is not None:
            values[field] = text
    if "is_active" in data and not creating:
        if type(data["is_active"]) is not bool:
            errors.append({"field": "/is_active", "message": "사용 여부는 true 또는 false로 입력하세요."})
        else:
            values["is_active"] = data["is_active"]
    if not creating and not errors and not any(key in data for key in allowed):
        errors.append({"field": "", "message": "바꿀 항목을 하나 이상 입력하세요."})

    if errors:
        raise InvalidInput(errors)
    return values


def row_body(organization_id, customer_id):
    return CustomerRowSerializer(services.customer_row(organization_id, customer_id)).data


class CustomerList(OrganizationScopedMixin, ListAPIView):
    """거래처 목록(GET)과 등록(POST).

    쿼리: q(이름 부분 일치, 대소문자 무시), status(ACTIVE 사용, INACTIVE 사용 안 함, 없으면 전체), cursor, page_size.
    정렬은 최신 등록순이다. 사용 안 함 거래처도 이 목록에는 나온다(거래처 화면이 읽는다. 주문의 선택 모달은 status=ACTIVE로 읽는다).
    """

    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "POST": CUSTOMER_WRITE_ROLES}
    serializer_class = CustomerRowSerializer
    pagination_class = KeysetPagination
    keyset = KEYSET_NEWEST

    def get_queryset(self):
        params = self.request.query_params
        status = params.get("status")
        if status is not None and status not in STATUSES:
            raise InvalidInput([{"field": "/status", "message": "ACTIVE 또는 INACTIVE 중 하나를 입력하세요."}])

        queryset = Customer.objects.filter(org_id=self.organization_id)
        text = read_search_text(params)
        if text:
            queryset = queryset.filter(name__icontains=text)
        if status is not None:
            queryset = queryset.filter(is_active=(status == "ACTIVE"))
        return queryset

    def post(self, request, org_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> run_idempotent. 같은 이름은 work 안에서 저장되는 409다.
        key = read_idempotency_key(request)
        values = read_customer_body(request.data, creating=True)

        def work():
            customer = services.create_customer(
                self.organization_id, values["name"], values["contact_name"], values["contact_memo"]
            )
            return 201, row_body(self.organization_id, customer.id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="customers.create",
            target_key="collection",
            canonical=values,
            work=work,
        )


# ---------- 엑셀 가져오기(2.0 기능 4) ----------

CUSTOMER_IMPORT_COLUMNS = (
    Column("이름", "name", "text"),
    Column("담당자", "contact_name", "text"),
    Column("연락처 메모", "contact_memo", "text", allow_phone_sign=True),
)


def _existing_names(organization_id, names):
    # 유일 제약(org, name)과 같은 식이다: 대소문자를 구별한다.
    return set(Customer.objects.filter(org_id=organization_id, name__in=names).values_list("name", flat=True))


# 행 규칙은 거래처 등록과 같은 read_customer_body와 services.create_customers다.
CUSTOMER_IMPORT = ImportSpec(
    kind="customers",
    operation="customers.import",
    columns=CUSTOMER_IMPORT_COLUMNS,
    key_field="name",
    key_header="이름",
    taken_label="거래처",
    read_body=lambda data: read_customer_body(data, creating=True),
    existing_keys=_existing_names,
    create_all=lambda organization_id, items: services.create_customers(organization_id, items),
    sort_key=lambda values: values["name"],
)


class CustomerImport(ImportView, APIView):
    """거래처 가져오기(POST customers/import/). 상품 가져오기와 같은 모양이고 쓰기 권한은 거래처 등록과 같다(ADMIN, SALES)."""

    allowed_roles = CUSTOMER_WRITE_ROLES
    import_spec = CUSTOMER_IMPORT


class CustomerImportTemplate(OrganizationScopedMixin, APIView):
    """빈 양식 xlsx(GET customers/import/template/)."""

    allowed_roles = CUSTOMER_WRITE_ROLES

    def get(self, request, org_id):
        return xlsx_response(build_template(CUSTOMER_IMPORT_COLUMNS, (30, 20, 40), "거래처"), "거래처_가져오기_양식.xlsx")


class CustomerDetail(OrganizationScopedMixin, APIView):
    """거래처 수정(PATCH). ADMIN과 SALES만이다. 삭제는 없다."""

    allowed_roles = CUSTOMER_WRITE_ROLES

    def patch(self, request, org_id, customer_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> 경로 거래처가 현재 조직에 있는지(404, 키 저장 안 함) -> run_idempotent.
        key = read_idempotency_key(request)
        changes = read_customer_body(request.data, creating=False)
        customer_id = parse_uuid(customer_id)
        if customer_id is None or not Customer.objects.filter(org_id=self.organization_id, id=customer_id).exists():
            raise NotFound()

        def work():
            services.update_customer(self.organization_id, customer_id, changes)
            return 200, row_body(self.organization_id, customer_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="customers.update",
            target_key=str(customer_id),
            canonical=changes,
            work=work,
        )
