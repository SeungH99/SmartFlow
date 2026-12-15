from django.http import JsonResponse


PROBLEMS = {
    "INVALID_INPUT": (
        400,
        "입력값을 확인하세요",
        "요청 형식이나 필수 입력값이 올바르지 않습니다.",
        "표시된 입력값을 수정해 다시 시도하세요.",
    ),
    "AUTH_REQUIRED": (
        403,
        "로그인이 필요합니다",
        "로그인 정보 또는 현재 세션을 확인할 수 없습니다.",
        "로그인 정보를 확인해 다시 로그인하세요.",
    ),
    "CSRF_FAILED": (
        403,
        "요청을 확인할 수 없습니다",
        "요청을 검증하는 CSRF 정보가 유효하지 않습니다.",
        "현재 세션의 CSRF 정보를 다시 받은 뒤 요청을 확인하세요.",
    ),
    "ROLE_REQUIRED": (
        403,
        "요청 권한이 없습니다",
        "현재 역할로 이 요청을 수행할 수 없습니다.",
        "접근할 수 있는 화면으로 돌아가세요.",
    ),
    "PASSWORD_CHANGE_REQUIRED": (
        403,
        "비밀번호를 먼저 바꾸세요",
        "임시 비밀번호로 로그인했습니다. 비밀번호를 바꾸기 전에는 비밀번호 변경, 로그아웃, 세션 조회만 할 수 있습니다.",
        "비밀번호 변경 화면에서 새 비밀번호를 정하세요.",
    ),
    "MEMBERSHIP_INACTIVE": (
        403,
        "이 조직에 접근할 수 없습니다",
        "이 조직에서 비활성으로 바뀐 계정입니다. 다른 조직의 접근은 바뀌지 않습니다.",
        "조직 선택에서 접근할 수 있는 다른 조직을 고르거나 관리자에게 문의하세요.",
    ),
    "CANNOT_CHANGE_SELF": (
        403,
        "본인 계정은 바꿀 수 없습니다",
        "조직에 관리자가 없어지지 않도록 자기 자신의 역할, 상태, 비밀번호는 이 화면에서 바꿀 수 없습니다.",
        "다른 관리자에게 요청하세요.",
    ),
    "MEMBER_SHARED_ACCOUNT": (
        403,
        "다른 조직에도 속한 계정입니다",
        "이 계정은 다른 조직에도 속해 있어 비밀번호를 한 조직의 관리자가 바꿀 수 없습니다.",
        "그 사람에게 직접 비밀번호를 바꾸게 하거나, 이 조직에 새 아이디로 구성원을 추가하세요.",
    ),
    "DEMO_ACCOUNT_PROTECTED": (
        403,
        "공개 데모 계정은 바꿀 수 없습니다",
        "모두가 함께 쓰는 공개 데모 계정이라 역할, 상태, 비밀번호를 바꿀 수 없습니다.",
        "새 구성원을 추가해서 해 보세요.",
    ),
    "INVALID_CURRENT_PASSWORD": (
        400,
        "현재 비밀번호가 맞지 않습니다",
        "입력한 현재 비밀번호가 계정의 비밀번호와 다릅니다.",
        "임시 비밀번호를 다시 확인해 입력하세요. 잃어버렸다면 관리자에게 재설정을 요청하세요.",
    ),
    "NOT_FOUND": (
        404,
        "대상을 찾을 수 없습니다",
        "요청한 대상을 찾을 수 없습니다.",
        "접근할 수 있는 화면에서 다시 시작하세요.",
    ),
    "METHOD_NOT_ALLOWED": (
        405,
        "지원하지 않는 요청 방식입니다",
        "이 경로에서는 해당 HTTP 메서드를 지원하지 않습니다.",
        "요청 경로와 메서드를 확인하세요.",
    ),
    "NOT_ACCEPTABLE": (
        406,
        "지원하지 않는 응답 형식입니다",
        "이 경로는 JSON 응답을 제공합니다.",
        "요청의 Accept 헤더를 확인하세요.",
    ),
    "UNSUPPORTED_MEDIA_TYPE": (
        415,
        "지원하지 않는 요청 형식입니다",
        "이 경로는 JSON 본문을 받습니다.",
        "요청 본문과 Content-Type 헤더를 확인하세요.",
    ),
    # Django가 내지 않고 게이트웨이의 nginx가 로그인 경로의 요청 제한에서 낸다. deploy/nginx/prod.conf.template의
    # @erp_429가 같은 문구를 쓰므로 여기를 바꾸면 그 파일도 바꾼다.
    "RATE_LIMITED": (
        429,
        "요청이 너무 많습니다",
        "짧은 시간에 요청이 너무 많아 잠시 제한했습니다.",
        "잠시 뒤 다시 시도하세요.",
    ),
    "IDEMPOTENCY_KEY_CONFLICT": (
        409,
        "요청 키를 다시 확인하세요",
        "같은 요청 키로 내용이 다른 요청이 이미 접수되었습니다.",
        "기존 요청과 키를 확인하고, 새로운 의도인 경우에만 새 키로 다시 요청하세요.",
    ),
    "INSUFFICIENT_STOCK": (
        409,
        "재고가 부족합니다",
        "일부 품목의 판매 가능 수량이 요청 수량보다 적습니다.",
        "재고를 갱신하고 초안을 수정·저장한 뒤 새 요청 키로 다시 확정하세요.",
    ),
    "ORDER_STATE_CONFLICT": (
        409,
        "주문 상태가 맞지 않습니다",
        "주문의 현재 상태나 버전이 요청과 다릅니다.",
        "최신 주문을 다시 읽고 현재 상태에서 허용된 명령을 새로 시작하세요.",
    ),
    "SHIP_QUANTITY_EXCEEDS_REMAINING": (
        409,
        "남은 수량보다 많이 출고할 수 없습니다",
        "출고하려는 수량이 그 품목의 남은 수량(주문 수량에서 이미 출고한 수량을 뺀 값)보다 많습니다.",
        "현재 남은 수량을 확인하고 수량을 줄여 다시 출고하세요.",
    ),
    "RETURN_EXCEEDS_RETURNABLE": (
        409,
        "반품할 수 있는 수량보다 많습니다",
        "반품하려는 수량이 그 품목의 반품 가능 수량(출고한 수량에서 이미 반품한 수량을 뺀 값)보다 많습니다. 다른 사람이 먼저 반품했을 수 있습니다.",
        "현재 반품 가능 수량을 확인하고 수량을 줄여 다시 반품하세요.",
    ),
    "PO_STATE_CONFLICT": (
        409,
        "발주 상태가 맞지 않습니다",
        "발주의 현재 상태나 버전이 요청과 다릅니다. 다른 사람이 먼저 바꿨을 수 있습니다.",
        "최신 발주를 다시 읽고 현재 상태에서 허용된 동작을 새로 시작하세요.",
    ),
    "PO_RECEIPT_EXCEEDS_REMAINING": (
        409,
        "발주 잔량보다 많이 입고할 수 없습니다",
        "입고하려는 수량이 그 발주 품목의 잔량(발주 수량에서 이미 입고한 수량을 뺀 값)보다 많습니다. 다른 사람이 먼저 입고했을 수 있습니다.",
        "현재 잔량을 확인하고 수량을 줄여 다시 입고하거나, 더 받은 수량은 발주 없는 입고로 따로 등록하세요.",
    ),
    "SKU_ALREADY_EXISTS": (
        409,
        "이미 사용 중인 SKU입니다",
        "이 조직에 같은 SKU가 있습니다.",
        "SKU를 바꿔 다시 시도하세요.",
    ),
    "EXTERNAL_ORDER_NO_ALREADY_EXISTS": (
        409,
        "이미 등록된 원본 주문번호입니다",
        "이 조직에 같은 원본 주문번호의 주문이 있습니다(취소된 주문은 제외, 대소문자는 구분하지 않습니다).",
        "기존 주문을 확인하거나 원본 주문번호를 바꿔 다시 저장하세요.",
    ),
    "IMPORT_CONFLICT": (
        409,
        "가져오기를 반영하지 못했습니다",
        "파일을 확인하고 반영하는 사이에 다른 요청이 같은 SKU나 이름을 등록했습니다. 아무것도 반영하지 않았습니다.",
        "파일을 다시 확인한 뒤 새 요청 키로 다시 반영하세요.",
    ),
    "CUSTOMER_NAME_ALREADY_EXISTS": (
        409,
        "이미 사용 중인 거래처 이름입니다",
        "이 조직에 같은 이름의 거래처가 있습니다.",
        "거래처 이름을 바꿔 다시 시도하세요.",
    ),
    "SUPPLIER_NAME_ALREADY_EXISTS": (
        409,
        "이미 사용 중인 공급처 이름입니다",
        "이 조직에 같은 이름의 공급처가 있습니다.",
        "공급처 이름을 바꿔 다시 시도하세요.",
    ),
    "USERNAME_ALREADY_EXISTS": (
        409,
        "이미 쓰고 있는 아이디입니다",
        "같은 아이디의 사용자가 이미 있습니다.",
        "다른 아이디로 다시 추가하세요.",
    ),
    "PRODUCT_HAS_RESERVATION": (
        409,
        "사용 안 함으로 바꿀 수 없습니다",
        "확정 주문이 이 상품을 예약하고 있습니다.",
        "먼저 해당 주문을 출고하거나 확정을 취소하세요.",
    ),
    "PRODUCT_HAS_HISTORY": (
        409,
        "삭제할 수 없는 상품입니다",
        "입고나 주문 이력이 있는 상품은 삭제할 수 없습니다.",
        "지우는 대신 사용 안 함으로 바꾸세요.",
    ),
    "PRODUCT_INACTIVE": (
        409,
        "사용 안 함 상품이 있어 확정하지 못했습니다",
        "초안에 사용 안 함 상품이 들어 있습니다. 주문은 초안으로 남아 있습니다.",
        "해당 품목을 지우거나 상품을 다시 사용으로 바꾼 뒤 확정하세요.",
    ),
    "UNIT_PRICE_REQUIRED": (
        409,
        "단가가 없는 품목이 있습니다",
        "단가를 입력하지 않은 품목이 있어 확정하지 못했습니다. 주문은 초안으로 남아 있습니다.",
        "표시된 품목에 단가를 입력하고 초안을 저장한 뒤 새 요청 키로 다시 확정하세요.",
    ),
    "STOCK_CHANGED": (
        409,
        "그사이 수량이 바뀌었습니다",
        "화면이 본 실재고와 지금 실재고가 다릅니다. 다른 작업으로 실재고가 바뀌었습니다.",
        "새 현재값으로 차이를 다시 확인하고 새 요청 키로 저장하세요.",
    ),
    "STORAGE_BUSY": (
        503,
        "데이터베이스를 사용할 수 없습니다",
        "데이터베이스에 연결할 수 없거나 준비되지 않았습니다.",
        "잠시 후 다시 시도하세요.",
    ),
    "STORAGE_INTEGRITY_ERROR": (
        500,
        "요청을 처리할 수 없습니다",
        "저장된 데이터가 거래 규칙과 맞지 않아 변경을 취소했습니다.",
        "같은 문제가 계속되면 요청 ID와 함께 문의하세요.",
    ),
    "INTERNAL_ERROR": (
        500,
        "요청을 처리할 수 없습니다",
        "처리 중 문제가 발생했습니다.",
        "같은 문제가 계속되면 요청 ID와 함께 문의하세요.",
    ),
}


def problem_response(request, code, *, errors=None, extra=None, headers=None, detail=None):
    """RFC 9457 문제 응답을 만든다.

    extra는 코드별 확장 필드(shortages, conflicts 등)다. 기본 필드와 겹치는 이름은 거부한다.
    """
    status, title, default_detail, recovery = PROBLEMS[code]
    body = {
        "type": "urn:smartflow:problem:" + code.lower().replace("_", "-"),
        "title": title,
        "status": status,
        "detail": detail or default_detail,
        "code": code,
        "request_id": request.request_id,
        "recovery": recovery,
    }
    if errors:
        body["errors"] = errors
    if extra:
        reserved = body.keys() | {"errors"}
        clash = reserved & extra.keys()
        if clash:
            raise ValueError(f"extra는 기본 필드를 덮어쓸 수 없습니다: {sorted(clash)}")
        body.update(extra)
    return JsonResponse(body, status=status, content_type="application/problem+json", headers=headers)


def csrf_failure(request, reason=""):
    return problem_response(request, "CSRF_FAILED")


def bad_request(request, exception=None):
    return problem_response(request, "INVALID_INPUT")


def not_found(request, exception):
    return problem_response(request, "NOT_FOUND")


def server_error(request):
    return problem_response(request, "INTERNAL_ERROR")
