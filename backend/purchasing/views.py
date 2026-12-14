import unicodedata

from django.db.models import Q
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView, RetrieveAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from config.api_exceptions import InvalidInput
from config.money import check_unit_amount
from config.pagination import DATETIME, UUID, Keyset, KeysetPagination
from config.query_params import is_storable_text, parse_uuid, read_search_text
from idempotency.service import read_idempotency_key, run_idempotent
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import MAX_PURCHASE_APPROVAL_THRESHOLD, Role
from purchasing import services
from purchasing.models import (
    MAX_CANCEL_NOTE,
    MAX_CLOSE_NOTE,
    MAX_CONTACT_MEMO_LENGTH,
    MAX_CONTACT_NAME_LENGTH,
    MAX_PO_NOTE,
    MAX_REJECT_NOTE,
    MAX_SUPPLIER_NAME_LENGTH,
    PurchaseOrder,
    PurchaseOrderStatus,
    Supplier,
)
from purchasing.serializers import (
    PurchaseOrderDetailSerializer,
    PurchaseOrderListSerializer,
    SupplierRowSerializer,
    annotate_po_summary,
    po_detail_body,
    po_detail_queryset,
)
from sales.models import MAX_LINE_QUANTITY, MAX_LINES
from sales.views import check_version, pointer, read_cancel_body, read_version_body

# 공급처와 발주의 쓰기는 입고 담당과 같은 ADMIN, WAREHOUSE다(2.0 계획 1-H). 읽기는 모든 역할이다(SALES는 읽기만).
PURCHASE_WRITE_ROLES = (Role.ADMIN, Role.WAREHOUSE)
# 승인, 반려, 승인 기준 금액을 바꾸는 쓰기는 ADMIN만이다(2.0 I-8). 승인 기준은 ADMIN과 WAREHOUSE가 읽는다(작성자가 승인 요청 여부를 미리 알 수 있게).
APPROVAL_ROLES = (Role.ADMIN,)
APPROVAL_SETTING_READ_ROLES = (Role.ADMIN, Role.WAREHOUSE)

SUPPLIER_KEYSET = Keyset("suppliers", (("created_at", DATETIME), ("id", UUID)), descending=True)
PURCHASE_ORDER_KEYSET = Keyset("purchase_orders", (("updated_at", DATETIME), ("id", UUID)), descending=True)
SUPPLIER_STATUSES = ("ACTIVE", "INACTIVE")
SUPPLIER_TEXT_FIELDS = (
    ("name", "공급처 이름", MAX_SUPPLIER_NAME_LENGTH),
    ("contact_name", "담당자", MAX_CONTACT_NAME_LENGTH),
    ("contact_memo", "연락처 메모", MAX_CONTACT_MEMO_LENGTH),
)


# ---------- 공급처 ----------


def read_supplier_text(field, label, limit, value, errors, *, required):
    """앞뒤 공백을 자른 한 줄 문자열을 돌려준다. 문제가 있으면 errors에 더하고 None을 돌려준다.

    선택 칸(required가 False)은 null이나 공백뿐인 값을 빈 문자열로 본다.
    """
    pointer_ = "/" + field
    if value is None:
        if not required:
            return ""
        errors.append({"field": pointer_, "message": f"{label}을(를) 입력하세요."})
        return None
    if not isinstance(value, str):
        errors.append({"field": pointer_, "message": f"{label}은(는) 문자열로 입력하세요."})
        return None
    text = value.strip()
    if not text and required:
        errors.append({"field": pointer_, "message": f"{label}을(를) 입력하세요."})
    elif len(text) > limit:
        errors.append({"field": pointer_, "message": f"{label}은(는) {limit}자 이하로 입력하세요."})
    elif not is_storable_text(text) or any(unicodedata.category(char) == "Cc" for char in text):
        errors.append({"field": pointer_, "message": "사용할 수 없는 문자가 있습니다."})
    else:
        return text
    return None


def read_supplier_body(data, *, creating):
    """공급처 본문의 형식을 검증하고 정규화한다(저장 상태와 무관). 오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다.

    등록은 name이 필요하고 contact_name, contact_memo는 선택이다. 수정은 name, contact_name, contact_memo, is_active 중 하나
    이상을 받고 보낸 것만 돌려준다. is_active는 JSON 불리언만 받는다.
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    allowed = ("name", "contact_name", "contact_memo") if creating else ("name", "contact_name", "contact_memo", "is_active")
    errors = [{"field": pointer(key), "message": "허용하지 않는 항목입니다."} for key in data if key not in allowed]
    values = {}
    for field, label, limit in SUPPLIER_TEXT_FIELDS:
        required = field == "name"
        if field not in data:
            if creating and required:
                errors.append({"field": "/name", "message": f"{label}을(를) 입력하세요."})
            elif creating:
                values[field] = ""
            continue
        text = read_supplier_text(field, label, limit, data[field], errors, required=required)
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


def supplier_body(organization_id, supplier_id):
    return SupplierRowSerializer(services.supplier_row(organization_id, supplier_id)).data


class SupplierList(OrganizationScopedMixin, ListAPIView):
    """공급처 목록(GET)과 등록(POST).

    쿼리: q(이름 부분 일치, 대소문자 무시), status(ACTIVE 사용, INACTIVE 사용 안 함, 없으면 전체), cursor, page_size.
    정렬은 최신 등록순이다. 사용 안 함 공급처도 이 목록에는 나온다(발주의 선택 칸은 status=ACTIVE로 읽는다).
    """

    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "POST": PURCHASE_WRITE_ROLES}
    serializer_class = SupplierRowSerializer
    pagination_class = KeysetPagination
    keyset = SUPPLIER_KEYSET

    def get_queryset(self):
        params = self.request.query_params
        status = params.get("status")
        if status is not None and status not in SUPPLIER_STATUSES:
            raise InvalidInput([{"field": "/status", "message": "ACTIVE 또는 INACTIVE 중 하나를 입력하세요."}])

        queryset = Supplier.objects.filter(org_id=self.organization_id)
        text = read_search_text(params)
        if text:
            queryset = queryset.filter(name__icontains=text)
        if status is not None:
            queryset = queryset.filter(is_active=(status == "ACTIVE"))
        return queryset

    def post(self, request, org_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> run_idempotent. 같은 이름은 work 안에서 저장되는 409다.
        key = read_idempotency_key(request)
        values = read_supplier_body(request.data, creating=True)

        def work():
            supplier = services.create_supplier(
                self.organization_id, values["name"], values["contact_name"], values["contact_memo"]
            )
            return 201, supplier_body(self.organization_id, supplier.id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="suppliers.create",
            target_key="collection",
            canonical=values,
            work=work,
        )


class SupplierDetail(OrganizationScopedMixin, APIView):
    """공급처 수정(PATCH). ADMIN과 WAREHOUSE만이다. 삭제는 없다."""

    allowed_roles = PURCHASE_WRITE_ROLES

    def patch(self, request, org_id, supplier_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> 경로 공급처가 현재 조직에 있는지(404, 키 저장 안 함) -> run_idempotent.
        key = read_idempotency_key(request)
        changes = read_supplier_body(request.data, creating=False)
        supplier_id = parse_uuid(supplier_id)
        if supplier_id is None or not Supplier.objects.filter(org_id=self.organization_id, id=supplier_id).exists():
            raise NotFound()

        def work():
            services.update_supplier(self.organization_id, supplier_id, changes)
            return 200, supplier_body(self.organization_id, supplier_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="suppliers.update",
            target_key=str(supplier_id),
            canonical=changes,
            work=work,
        )


# ---------- 발주 ----------


def read_po_note(data, errors):
    """본문의 선택 항목 note(발주 메모)를 읽는다. 없으면 services.UNCHANGED, null이거나 공백뿐이면 None, 있으면 앞뒤 공백을 지운 문자열이다."""
    if "note" not in data:
        return services.UNCHANGED
    raw = data["note"]
    if raw is None:
        return None
    if not isinstance(raw, str):
        errors.append({"field": "/note", "message": "메모는 문자열로 입력하세요."})
        return services.UNCHANGED
    value = raw.strip()
    if not is_storable_text(value):
        errors.append({"field": "/note", "message": "사용할 수 없는 문자가 있습니다."})
        return services.UNCHANGED
    if len(value) > MAX_PO_NOTE:
        errors.append({"field": "/note", "message": f"메모는 {MAX_PO_NOTE}자 이하로 입력하세요."})
        return services.UNCHANGED
    return value or None


def read_po_body(data, *, with_version):
    """발주 본문(생성은 supplier_id, lines와 선택 note, 수정은 거기에 version)의 형식을 검증하고 정규화한다(저장 상태와 무관).

    오류는 모아서 한 번에 InvalidInput(JSON Pointer)으로 낸다. 정수는 JSON 정수만 받는다(불리언, 소수, 문자열 거절).
    돌려주는 값은 (supplier_id, lines, version, note)이다. lines는 요청 배열 순서의 [(UUID, 수량, 단가)]이고 생성에는 version이 None이다.
    단가(unit_cost)는 필수다(1-E, 초안에서도 비울 수 없다).
    """
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])

    errors = []
    allowed = {"supplier_id", "lines", "note", "version"} if with_version else {"supplier_id", "lines", "note"}
    for key in data:
        if key not in allowed:
            errors.append({"field": pointer(key), "message": "허용하지 않는 항목입니다."})

    raw_supplier = data.get("supplier_id")
    supplier_id = parse_uuid(raw_supplier) if isinstance(raw_supplier, str) else None
    if supplier_id is None:
        message = "공급처 ID를 입력하세요." if raw_supplier is None else "UUID 형식으로 입력하세요."
        errors.append({"field": "/supplier_id", "message": message})

    note = read_po_note(data, errors)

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
                if key not in ("product_id", "quantity", "unit_cost"):
                    errors.append({"field": pointer("lines", index, key), "message": "허용하지 않는 항목입니다."})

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

            unit_cost = item.get("unit_cost")
            if unit_cost is None:
                errors.append({"field": pointer("lines", index, "unit_cost"), "message": "단가를 입력하세요."})
            else:
                unit_cost = check_unit_amount(unit_cost, "단가", pointer("lines", index, "unit_cost"), errors)
            lines.append((product_id, quantity, unit_cost))

    version = check_version(data, errors) if with_version else None

    if errors:
        raise InvalidInput(errors)
    return supplier_id, lines, version, note


def read_po_id(raw):
    """경로의 발주 ID를 UUID로 바꾼다. 형식이 틀리면 404다(조직 ID와 같은 처리)."""
    purchase_order_id = parse_uuid(raw)
    if purchase_order_id is None:
        raise NotFound()
    return purchase_order_id


def canonical_po(supplier_id, lines, note=services.UNCHANGED, *, keep_null=False, **extra):
    """멱등 해시용 정규 발주 본문. 품목은 요청 순서 그대로다(순서가 표시 순서라 순서만 바꾼 요청은 다른 요청이다).

    note는 값이 있을 때만 넣는다. keep_null은 수정이다: 수정에서는 note를 생략한 요청(그대로)과 null인 요청(지움)이 다르므로 null도 넣는다.
    """
    body = {
        "supplier_id": str(supplier_id),
        "lines": [
            {"product_id": str(product_id), "quantity": quantity, "unit_cost": unit_cost}
            for product_id, quantity, unit_cost in lines
        ],
        **extra,
    }
    if note is not services.UNCHANGED:
        if note is not None:
            body["note"] = note
        elif keep_null:
            body["note"] = None
    return body


def read_po_status_filter(raw):
    """목록 쿼리 status를 상태 목록으로 읽는다. 없거나 빈 문자열이면 None(전체).

    쉼표로 이은 여러 값을 받고 각 값은 PurchaseOrderStatus.values여야 하며 중복은 뺀다. 빈 항목과 모르는 값은 400(/status)이다.
    """
    if raw is None or raw == "":
        return None
    statuses = []
    for part in raw.split(","):
        if part not in PurchaseOrderStatus.values:
            raise InvalidInput(
                [
                    {
                        "field": "/status",
                        "message": "DRAFT, PENDING_APPROVAL, REJECTED, ORDERED, PARTIALLY_RECEIVED, RECEIVED, CLOSED, CANCELLED 중 하나 이상을 쉼표로 이어 입력하세요.",
                    }
                ]
            )
        if part not in statuses:
            statuses.append(part)
    return statuses


class PurchaseOrderList(OrganizationScopedMixin, ListAPIView):
    """발주 목록(GET)과 초안 생성(POST).

    쿼리: q(발주 번호 부분 일치 또는 공급처 이름 부분 일치, 대소문자 무시), status(쉼표로 이은 여러 값), cursor, page_size. 정렬은 최근 변경 순이다.
    """

    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "POST": PURCHASE_WRITE_ROLES}
    serializer_class = PurchaseOrderListSerializer
    pagination_class = KeysetPagination
    keyset = PURCHASE_ORDER_KEYSET

    def prepare_page(self, queryset):
        # 요약 서브쿼리와 공급처 조인은 돌려주는 행에만 건다(쪽이 깊어도 비용이 같다).
        return annotate_po_summary(queryset.select_related("supplier"))

    def get_queryset(self):
        params = self.request.query_params
        statuses = read_po_status_filter(params.get("status"))

        queryset = PurchaseOrder.objects.filter(org_id=self.organization_id)
        if statuses is not None:
            queryset = queryset.filter(status__in=statuses)

        q = read_search_text(params)
        if q:
            # 화면(390px)이 번호의 뒤 6자리만 보이므로 번호는 부분 일치로 찾는다. 공급처는 발주마다 하나(FK)라 조인해도 행이 늘지 않는다.
            queryset = queryset.filter(Q(po_no__icontains=q) | Q(supplier__name__icontains=q))
        return queryset

    def post(self, request, org_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> run_idempotent.
        key = read_idempotency_key(request)
        supplier_id, lines, _, note = read_po_body(request.data, with_version=False)

        def work():
            purchase_order = services.create_purchase_order(
                self.organization_id, self.membership, supplier_id, lines, None if note is services.UNCHANGED else note
            )
            return 201, po_detail_body(self.organization_id, purchase_order.id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.create",
            target_key="collection",
            canonical=canonical_po(supplier_id, lines, note),
            work=work,
        )


class PurchaseOrderDetail(OrganizationScopedMixin, RetrieveAPIView):
    """발주 상세(GET), 초안 수정(PATCH), 초안 삭제(DELETE)."""

    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "PATCH": PURCHASE_WRITE_ROLES, "DELETE": PURCHASE_WRITE_ROLES}
    serializer_class = PurchaseOrderDetailSerializer

    def get_po_id(self):
        return read_po_id(self.kwargs["po_id"])

    def get_object(self):
        # 현재 조직에 없으면(다른 조직 포함) 같은 404다.
        queryset = po_detail_queryset(PurchaseOrder.objects.filter(org_id=self.organization_id))
        try:
            return queryset.get(id=self.get_po_id())
        except PurchaseOrder.DoesNotExist:
            raise NotFound() from None

    def patch(self, request, org_id, po_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> 경로 발주가 현재 조직에 있는지(404) -> run_idempotent.
        key = read_idempotency_key(request)
        supplier_id, lines, version, note = read_po_body(request.data, with_version=True)
        purchase_order_id = self.get_po_id()
        if not PurchaseOrder.objects.filter(org_id=self.organization_id, id=purchase_order_id).exists():
            raise NotFound()

        def work():
            services.update_purchase_order(self.organization_id, purchase_order_id, version, supplier_id, lines, note)
            return 200, po_detail_body(self.organization_id, purchase_order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.update",
            target_key=str(purchase_order_id),
            canonical=canonical_po(supplier_id, lines, note, keep_null=True, version=version),
            work=work,
        )

    def delete(self, request, org_id, po_id):
        """DELETE purchase-orders/{id}/: DRAFT 발주와 품목을 지운다. 본문은 version만 받는다.

        주문 삭제와 같게 발주 존재 확인(404)을 work 안에 둔다. 지운 발주의 같은 키 재시도가 저장된 200을 재생해야 하기 때문이다.
        """
        key = read_idempotency_key(request)
        version = read_version_body(request.data)
        purchase_order_id = self.get_po_id()

        def work():
            deleted_id, po_no = services.delete_purchase_order(self.organization_id, purchase_order_id, version)
            return 200, {"id": str(deleted_id), "po_no": po_no}

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.delete",
            target_key=str(purchase_order_id),
            canonical={"version": version},
            work=work,
        )


class PurchaseOrderSubmit(OrganizationScopedMixin, APIView):
    """POST purchase-orders/{id}/submit/: DRAFT 발주를 확정하거나 승인을 요청한다. 서버가 합계를 승인 기준과 견줘 ORDERED 또는 PENDING_APPROVAL로 보낸다(I-8)."""

    allowed_roles = PURCHASE_WRITE_ROLES

    def post(self, request, org_id, po_id):
        key = read_idempotency_key(request)
        version = read_version_body(request.data)
        purchase_order_id = read_po_id(po_id)
        if not PurchaseOrder.objects.filter(org_id=self.organization_id, id=purchase_order_id).exists():
            raise NotFound()

        def work():
            services.submit_purchase_order(self.organization_id, self.membership, purchase_order_id, version)
            return 200, po_detail_body(self.organization_id, purchase_order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.submit",
            target_key=str(purchase_order_id),
            canonical={"version": version},
            work=work,
        )


class PurchaseOrderCancel(OrganizationScopedMixin, APIView):
    """POST purchase-orders/{id}/cancel/: 입고가 하나도 없는 ORDERED 발주를 CANCELLED로 바꾼다. 본문은 version과 선택 note다."""

    allowed_roles = PURCHASE_WRITE_ROLES

    def post(self, request, org_id, po_id):
        key = read_idempotency_key(request)
        version, note = read_cancel_body(request.data, MAX_CANCEL_NOTE)
        purchase_order_id = read_po_id(po_id)
        if not PurchaseOrder.objects.filter(org_id=self.organization_id, id=purchase_order_id).exists():
            raise NotFound()

        def work():
            services.cancel_purchase_order(self.organization_id, self.membership, purchase_order_id, version, note)
            return 200, po_detail_body(self.organization_id, purchase_order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.cancel",
            target_key=str(purchase_order_id),
            canonical={"version": version, "note": note},
            work=work,
        )


class PurchaseOrderClose(OrganizationScopedMixin, APIView):
    """POST purchase-orders/{id}/close/: PARTIALLY_RECEIVED 발주의 잔량을 종료해 CLOSED로 바꾼다. 본문은 version과 선택 note다."""

    allowed_roles = PURCHASE_WRITE_ROLES

    def post(self, request, org_id, po_id):
        key = read_idempotency_key(request)
        version, note = read_cancel_body(request.data, MAX_CLOSE_NOTE)
        purchase_order_id = read_po_id(po_id)
        if not PurchaseOrder.objects.filter(org_id=self.organization_id, id=purchase_order_id).exists():
            raise NotFound()

        def work():
            services.close_purchase_order(self.organization_id, self.membership, purchase_order_id, version, note)
            return 200, po_detail_body(self.organization_id, purchase_order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.close",
            target_key=str(purchase_order_id),
            canonical={"version": version, "note": note},
            work=work,
        )


def read_po_action_context(view, po_id):
    """승인, 반려, 철회가 같이 쓰는 경로 확인: 발주 ID 형식(404)과 현재 조직에 있는지(404, 키를 저장하지 않는다)."""
    purchase_order_id = read_po_id(po_id)
    if not PurchaseOrder.objects.filter(org_id=view.organization_id, id=purchase_order_id).exists():
        raise NotFound()
    return purchase_order_id


class PurchaseOrderApprove(OrganizationScopedMixin, APIView):
    """POST purchase-orders/{id}/approve/: PENDING_APPROVAL 발주를 승인해 ORDERED로 바꾼다. ADMIN만이고 본문은 version뿐이다. 요청한 사람이 승인해도 된다(2-C)."""

    allowed_roles = APPROVAL_ROLES

    def post(self, request, org_id, po_id):
        key = read_idempotency_key(request)
        version = read_version_body(request.data)
        purchase_order_id = read_po_action_context(self, po_id)

        def work():
            services.approve_purchase_order(self.organization_id, self.membership, purchase_order_id, version)
            return 200, po_detail_body(self.organization_id, purchase_order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.approve",
            target_key=str(purchase_order_id),
            canonical={"version": version},
            work=work,
        )


def read_reject_body(data):
    """반려 본문 {"version": n, "note": "..."}을 검증한다. 사유(note)는 필수이고 앞뒤 공백을 뺀 글자 수가 1 이상 MAX_REJECT_NOTE 이하다(400 /note)."""
    version, note = read_cancel_body(data, MAX_REJECT_NOTE)
    if note is None:
        raise InvalidInput([{"field": "/note", "message": "반려 사유를 입력하세요."}])
    return version, note


class PurchaseOrderReject(OrganizationScopedMixin, APIView):
    """POST purchase-orders/{id}/reject/: PENDING_APPROVAL 발주를 반려해 REJECTED로 바꾼다. ADMIN만이고 본문은 version과 필수 note(반려 사유)다."""

    allowed_roles = APPROVAL_ROLES

    def post(self, request, org_id, po_id):
        key = read_idempotency_key(request)
        version, note = read_reject_body(request.data)
        purchase_order_id = read_po_action_context(self, po_id)

        def work():
            services.reject_purchase_order(self.organization_id, self.membership, purchase_order_id, version, note)
            return 200, po_detail_body(self.organization_id, purchase_order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.reject",
            target_key=str(purchase_order_id),
            canonical={"version": version, "note": note},
            work=work,
        )


class PurchaseOrderWithdraw(OrganizationScopedMixin, APIView):
    """POST purchase-orders/{id}/withdraw/: PENDING_APPROVAL 발주를 철회해 DRAFT로 되돌린다(2-E). 작성 역할(ADMIN, WAREHOUSE)이고 본문은 version뿐이다."""

    allowed_roles = PURCHASE_WRITE_ROLES

    def post(self, request, org_id, po_id):
        key = read_idempotency_key(request)
        version = read_version_body(request.data)
        purchase_order_id = read_po_action_context(self, po_id)

        def work():
            services.withdraw_purchase_order(self.organization_id, purchase_order_id, version)
            return 200, po_detail_body(self.organization_id, purchase_order_id)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="purchase_orders.withdraw",
            target_key=str(purchase_order_id),
            canonical={"version": version},
            work=work,
        )


# ---------- 승인 기준 금액 ----------


def read_threshold_body(data):
    """승인 기준 금액 본문 {"purchase_approval_threshold": 정수 원 또는 null}을 검증한다. null은 승인 없음이다. 키는 필수이고 다른 키는 400이다."""
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])
    errors = [
        {"field": pointer(key), "message": "허용하지 않는 항목입니다."}
        for key in data
        if key != "purchase_approval_threshold"
    ]
    field = "/purchase_approval_threshold"
    value = None
    if "purchase_approval_threshold" not in data:
        errors.append({"field": field, "message": "승인 기준 금액을 입력하세요. 승인 없이 쓰려면 null을 보내세요."})
    else:
        raw = data["purchase_approval_threshold"]
        if raw is not None:
            if type(raw) is not int:
                errors.append({"field": field, "message": "승인 기준 금액은 원 단위 정수로 입력하세요."})
            elif not 0 <= raw <= MAX_PURCHASE_APPROVAL_THRESHOLD:
                errors.append(
                    {
                        "field": field,
                        "message": f"승인 기준 금액은 0 이상 {MAX_PURCHASE_APPROVAL_THRESHOLD:,} 이하로 입력하세요.",
                    }
                )
            else:
                value = raw
    if errors:
        raise InvalidInput(errors)
    return value


def approval_setting_body(threshold):
    return {"purchase_approval_threshold": threshold}


class PurchaseApprovalSetting(OrganizationScopedMixin, APIView):
    """GET settings/purchase-approval/(ADMIN, WAREHOUSE), PATCH(ADMIN만): 조직의 발주 승인 기준 금액. null은 승인 없음이다(2-A)."""

    allowed_roles = APPROVAL_SETTING_READ_ROLES
    method_roles = {"GET": APPROVAL_SETTING_READ_ROLES, "PATCH": APPROVAL_ROLES}

    def get(self, request, org_id):
        return Response(approval_setting_body(services.read_approval_threshold(self.organization_id)))

    def patch(self, request, org_id):
        key = read_idempotency_key(request)
        threshold = read_threshold_body(request.data)

        def work():
            return 200, approval_setting_body(services.update_approval_threshold(self.organization_id, threshold))

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="settings.purchase_approval.update",
            target_key="purchase-approval",
            canonical={"purchase_approval_threshold": threshold},
            work=work,
        )
