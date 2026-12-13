"""주문 쓰기 서비스. 주문과 품목 행만 기록하고 잔고와 원장은 건드리지 않는다.

create_order와 update_order는 호출한 쪽이 연 트랜잭션 안에서 실행한다(idempotency.service.run_idempotent의 work).
confirm_order, ship_order, cancel_order, delete_order도 같다. 확정과 출고는 같은 모양의 함수 셋(lock_order, ensure_order_state, *_locked_order)으로
나뉘어 있다. T6의 일괄 출고(lock_orders, ensure_orders_state, ship_orders)는 주문 행을 id 오름차순 한 쿼리로 잠그고
주문마다 잔고를 잠그지 않고 모든 품목의 잔고를 한 번에 잠근다.
재고 변경은 inventory.services의 함수로만 한다.

2.0 I-3: 출고(단건 ship_order, 일괄 ship_orders)는 주문마다 출고 건(Shipment)과 품목마다 출고 품목(ShipmentLine)을 만들고
OrderLine.shipped_quantity를 올린다. 출고 건 번호(SH-{연도}-{6자리})를 만들어야 하므로 두 경로 모두 키 행 다음에 조직 행을 먼저 잠근다.
잠금 순서: 키 행 -> 조직 행 -> 주문 행(id 오름차순) -> 잔고 행(product_id 오름차순).

2.0 I-4: 단건 출고(ship_order)는 선택 품목별 수량으로 일부만 출고할 수 있다. 출고할 수 있는 상태는 CONFIRMED와 PARTIALLY_SHIPPED이고
모든 품목이 나가면 SHIPPED, 아니면 PARTIALLY_SHIPPED다(남은 수량의 예약은 그대로). 잔량 취소(close_remaining)는 PARTIALLY_SHIPPED만
받아 남은 예약을 RELEASE로 풀고 CLOSED로 끝낸다(번호가 없어 조직 행을 잠그지 않는다). 일괄 출고는 CONFIRMED만 전량 출고한다.

2.0 I-5: 반품(return_order)은 SHIPPED, PARTIALLY_SHIPPED, CLOSED 주문에서 출고한 만큼(품목별 shipped_quantity - returned_quantity)을 실재고로 되돌린다.
반품 번호(RT-{연도}-{6자리})를 만들어야 하므로 키 행 다음에 조직 행을 먼저 잠근다(같은 잠금 순서). 주문 상태는 바뀌지 않고 version만 오른다.
"""

from django.db import IntegrityError, transaction
from django.db.models import Case, F, IntegerField, Value, When
from django.db.models.functions import Lower
from django.utils import timezone
from rest_framework.exceptions import NotFound

from catalog import services as catalog_services
from catalog.models import Product
from config.api_exceptions import InvalidInput, StorageIntegrityError
from config.numbering import next_sequence_no, next_sequence_nos
from customers import services as customer_services
from idempotency.service import DeterministicConflict
from inventory import services as inventory_services
from organizations.models import Organization
from sales.models import OrderLine, OrderReturn, OrderReturnLine, OrderStatus, SalesOrder, Shipment, ShipmentLine

ORDER_NO_PREFIX = "SO"
SHIPMENT_NO_PREFIX = "SH"
RETURN_NO_PREFIX = "RT"

# update_order의 customer_id와 external_order_no 기본값: 본문에 없으면 그대로 둔다(None은 거래처 없음, 원본 주문번호 없음으로 바꾼다).
UNCHANGED = object()

# models.SalesOrder의 원본 주문번호 부분 함수형 유일 인덱스 이름. IntegrityError가 이 제약 때문인지 가르는 데 쓴다.
EXTERNAL_ORDER_NO_UNIQUE = "sales_order_org_external_no_uniq"


def is_external_order_no_violation(error):
    """IntegrityError가 원본 주문번호 유일 인덱스 위반인지 본다(psycopg가 알려 주는 제약 이름, 없으면 메시지)."""
    name = getattr(getattr(error.__cause__, "diag", None), "constraint_name", None)
    return name == EXTERNAL_ORDER_NO_UNIQUE or EXTERNAL_ORDER_NO_UNIQUE in str(error)


def external_order_no_conflict(organization_id, external_order_no, own_order_id=None):
    """같은 원본 주문번호를 가진 다른 주문(취소 제외, 대소문자 무시)을 찾아 저장되는 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS를 만든다.

    확장 필드 existing_order는 기존 주문의 id와 번호다. 유일 인덱스가 막은 뒤에 다시 읽으므로 항상 있어야 하는데, 막은 주문이 그 사이
    취소돼 사라졌다면 None이고 호출한 쪽이 원래 IntegrityError를 올린다.
    """
    taken = (
        SalesOrder.objects.filter(org_id=organization_id)
        .exclude(status=OrderStatus.CANCELLED)
        .annotate(external_key=Lower("external_order_no"))
        .filter(external_key=Lower(Value(external_order_no)))
    )
    if own_order_id is not None:
        taken = taken.exclude(id=own_order_id)
    existing = taken.order_by("created_at", "id").first()
    if existing is None:
        return None
    return DeterministicConflict(
        "EXTERNAL_ORDER_NO_ALREADY_EXISTS",
        extra={"existing_order": {"id": str(existing.id), "order_no": existing.order_no}},
    )


def expected_statuses_of(expected):
    """기대 상태 한 개(문자열)나 여러 개(튜플)를 튜플로 맞춘다."""
    return (expected,) if isinstance(expected, str) else tuple(expected)


def order_state_conflict(order, expected_status, provided_version):
    """R17: 상태나 버전이 맞지 않을 때의 저장되는 409. 확정과 출고도 같은 모양을 쓴다.

    expected_status는 문자열 하나이거나(출고처럼 시작할 수 있는 상태가 둘이면) 튜플이다. 응답의 expected_status는 항상 문자열 하나(튜플이면
    첫 상태, 기존 클라이언트 호환)이다. 기대 상태가 둘 이상이면 expected_statuses가 전부를 배열로 더 담는다(2.0 계획 E2-7).
    기대 상태가 하나인 409(확정, 확정 취소, 삭제, 일괄 출고 항목)의 본문 모양은 바뀌지 않는다.
    """
    expected = expected_statuses_of(expected_status)
    extra = {"expected_status": expected[0]}
    if len(expected) > 1:
        extra["expected_statuses"] = list(expected)
    extra.update(
        current_status=order.status,
        provided_version=provided_version,
        current_version=order.version,
    )
    return DeterministicConflict("ORDER_STATE_CONFLICT", extra=extra)


def ensure_products_in_organization(organization_id, product_ids):
    """연결 상품이 모두 현재 조직에 있는지 확인한다. 하나라도 없으면(다른 조직 포함) 404."""
    unique_ids = set(product_ids)
    # 상품 행을 id 오름차순으로 잠가 읽는다(FOR NO KEY UPDATE). 같은 상품의 삭제(FOR UPDATE)와 겹치면 삭제가 끝난 뒤 404로 읽히고,
    # 잠근 동안에는 삭제가 끼어들지 못해 품목 삽입이 FK 오류로 500이 되지 않는다. 잠금 순서: 조직 행 -> (주문 행) -> 상품 행 -> 잔고 행.
    found = len(
        list(
            Product.objects.select_for_update(no_key=True)
            .filter(org_id=organization_id, id__in=unique_ids)
            .order_by("id")
            .values_list("id", flat=True)
        )
    )
    if found != len(unique_ids):
        raise NotFound()


def next_order_no(organization_id, now):
    """R11: 조직별, UTC 연도별 순번으로 SO-{YYYY}-{6자리}를 만든다(규칙은 config.numbering이 정한다).

    호출하기 전에 Organization 행을 FOR NO KEY UPDATE로 잠가야 한다(같은 조직의 동시 생성을 직렬화한다).
    """
    return next_sequence_no(SalesOrder, "order_no", ORDER_NO_PREFIX, organization_id, now)


def create_order(organization_id, lines, customer_id=None, external_order_no=None):
    """DRAFT 주문 한 건과 품목을 만든다. lines는 요청 순서의 (product_id, quantity, unit_price) 목록이고 customer_id는 선택 항목이다(1.0 기능 4).
    unit_price는 정수 원이거나 None(초안은 단가 없이 저장된다, 1.0 기능 7)이다.
    external_order_no는 선택 항목이다(2.0 기능 5, 다듬은 값이거나 None). 같은 조직에 취소되지 않은 같은 번호(대소문자 무시)가 있으면
    저장되는 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS이고 기존 주문의 id와 번호를 담는다. 판정은 DB 유일 인덱스가 하고 IntegrityError를 이 409로 바꾼다.

    - Organization 행을 FOR NO KEY UPDATE로 잠근 뒤 거래처(있으면)와 연결 상품을 잠가 확인한다. 현재 조직에 없으면 404(다른 조직의
      거래처와 상품도 같다). 사용 안 함 거래처는 400(/customer_id)이다.
    - 같은 잠금으로 주문 번호를 만든다. FK 검사가 잡는 KEY SHARE와
      충돌하지 않으므로 같은 조직의 다른 쓰기를 막지 않는다.
    - 잠금을 얻은 뒤 시각을 한 번 읽어 created_at, updated_at에 같이 쓴다(R21).
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    customer_services.resolve_order_customer(organization_id, customer_id)
    ensure_products_in_organization(organization_id, [product_id for product_id, _, _ in lines])
    now = timezone.now()
    order_no = next_order_no(organization_id, now)
    try:
        # 세이브포인트 안에서 저장해 유일 인덱스 위반이 바깥 트랜잭션을 깨뜨리지 않게 한다.
        with transaction.atomic():
            order = SalesOrder.objects.create(
                org_id=organization_id,
                customer_id=customer_id,
                external_order_no=external_order_no,
                order_no=order_no,
                status=OrderStatus.DRAFT,
                version=1,
                created_at=now,
                updated_at=now,
            )
    except IntegrityError as error:
        if external_order_no is not None and is_external_order_no_violation(error):
            conflict = external_order_no_conflict(organization_id, external_order_no)
            if conflict is not None:
                raise conflict from None
        raise
    for position, (product_id, quantity, unit_price) in enumerate(lines, start=1):
        OrderLine.objects.create(
            org_id=organization_id,
            order=order,
            product_id=product_id,
            quantity=quantity,
            unit_price=unit_price,
            position=position,
        )
    return order


def update_order(organization_id, order_id, version, lines, customer_id=UNCHANGED, external_order_no=UNCHANGED):
    """DRAFT 주문의 품목을 요청 목록으로 완전히 바꾼다(R20). customer_id를 주면 거래처도 바꾼다(None은 거래처 없음).
    external_order_no를 주면 원본 주문번호도 바꾼다(2.0 기능 5, None은 지운다, 생략하면 그대로). 다른 취소되지 않은 주문이 같은 번호(대소문자 무시)를
    쓰면 저장되는 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS이고, 이 주문 자신의 번호를 같은 값(표기만 다르게 포함)으로 다시 저장하는 것은 충돌이 아니다.
    수정은 조직 행을 잠그지 않으므로 사전 조회가 아니라 유일 인덱스가 판정하고 IntegrityError를 409로 바꾼다(동시에 같은 번호로 바꾸면 한쪽만 통과한다).

    거래처는 상태와 버전 확인(409) 뒤, 연결 상품 확인(404) 앞에서 확인한다. 이미 붙어 있는 거래처는 사용 안 함이어도 그대로 둘 수 있고,
    다른 거래처로 바꿀 때는 사용 중이어야 한다.

    같은 상품의 품목은 id를 유지하고 수량, 단가, position만 바꾸고(단가는 요청 값 그대로, null이면 지운다. 요청이 단가 키를 보내지 않았으면(UNCHANGED)
    저장된 단가를 그대로 둔다, 1.0 기능 7), 빠진 상품의 품목은 지우고 새 상품은 새 품목으로 만든다(UNCHANGED는 단가 없음). 성공하면 내용이 같아도 version을 1 올린다. 재고와 잔고는 건드리지 않는다.
    """
    order = lock_order(organization_id, order_id)
    # R27: 상태와 버전(409, 저장됨)을 연결 상품 확인(404, 저장 안 됨)보다 먼저 판정한다.
    ensure_order_state(order, OrderStatus.DRAFT, version)

    if customer_id is not UNCHANGED:
        customer_services.resolve_order_customer(organization_id, customer_id, order.customer_id)
    ensure_products_in_organization(organization_id, [product_id for product_id, _, _ in lines])
    now = timezone.now()

    existing = {line.product_id: line for line in OrderLine.objects.filter(org_id=organization_id, order=order)}
    kept = {product_id for product_id, _, _ in lines}
    OrderLine.objects.filter(
        org_id=organization_id, id__in=[line.id for pid, line in existing.items() if pid not in kept]
    ).delete()
    for position, (product_id, quantity, unit_price) in enumerate(lines, start=1):
        line = existing.get(product_id)
        if line is None:
            OrderLine.objects.create(
                org_id=organization_id,
                order=order,
                product_id=product_id,
                quantity=quantity,
                unit_price=None if unit_price is UNCHANGED else unit_price,
                position=position,
            )
        else:
            line.quantity = quantity
            if unit_price is not UNCHANGED:
                line.unit_price = unit_price
            line.position = position
            line.save(update_fields=["quantity", "unit_price", "position"])

    update_fields = ["version", "updated_at"]
    if customer_id is not UNCHANGED and customer_id != order.customer_id:
        order.customer_id = customer_id
        update_fields.append("customer")
    changes_external_no = external_order_no is not UNCHANGED and external_order_no != order.external_order_no
    if changes_external_no:
        order.external_order_no = external_order_no
        update_fields.append("external_order_no")
    order.version += 1
    order.updated_at = now
    try:
        with transaction.atomic():
            order.save(update_fields=update_fields)
    except IntegrityError as error:
        if changes_external_no and external_order_no is not None and is_external_order_no_violation(error):
            conflict = external_order_no_conflict(organization_id, external_order_no, own_order_id=order.id)
            if conflict is not None:
                raise conflict from None
        raise
    return order


def lock_order(organization_id, order_id):
    """주문 행을 FOR UPDATE로 잠근다(조직 조건 포함). 현재 조직에 없으면(다른 조직 포함) 404다.

    잠금 순서(R19): 키 행 -> 이 주문 행 -> inventory의 잔고 행들. 일괄 출고는 이 함수가 아니라 lock_orders를 쓴다.
    """
    order = SalesOrder.objects.select_for_update().filter(org_id=organization_id, id=order_id).first()
    if order is None:
        raise NotFound()
    return order


def ensure_order_state(order, expected_status, version):
    """잠근 주문이 기대 상태(문자열 하나나 튜플)이고 제출한 version과 같은지 확인한다. 아니면 저장되는 409 ORDER_STATE_CONFLICT(R17)다."""
    if order.status not in expected_statuses_of(expected_status) or order.version != version:
        raise order_state_conflict(order, expected_status, version)


def ensure_unit_prices(lines):
    """모든 품목에 단가가 있는지 확인한다(1.0 기능 7, Eng Review 2 D10). 없는 품목이 하나라도 있으면 저장되는 409 UNIT_PRICE_REQUIRED다.

    missing_prices에 품목 id, SKU, 순번(position)을 순번 순서로 담는다. 예약보다 먼저 부르므로 아무것도 바뀌지 않는다.
    lines는 product를 미리 읽은 품목 목록이다.
    """
    missing = [
        {"line_id": str(line.id), "sku": line.product.sku, "position": line.position}
        for line in lines
        if line.unit_price is None
    ]
    if missing:
        raise DeterministicConflict("UNIT_PRICE_REQUIRED", extra={"missing_prices": missing})


def confirm_locked_order(organization_id, membership, order, version):
    """이미 잠근 DRAFT 주문을 확정한다: 모든 품목을 예약하고 CONFIRMED로 바꾼다. 부족하면 아무것도 바뀌지 않는 409다.

    상태와 버전이 맞지 않으면 ORDER_STATE_CONFLICT(R17), 재고가 모자라면 INSUFFICIENT_STOCK(R18)이고 둘 다
    저장되어 재생된다. 사용 안 함 상품이 있으면 PRODUCT_INACTIVE(409, 저장됨)이고 재고 검사보다 먼저 본다. 단가가 없는 품목이 있으면
    UNIT_PRICE_REQUIRED(409, 저장됨, 1.0 기능 7)이고 예약 전에 본다(하나라도 없으면 아무것도 바뀌지 않는다). 전이 시각은 재고 함수가 잠금을 모두 얻은 뒤 읽은 시각과 같다(R21).
    """
    ensure_order_state(order, OrderStatus.DRAFT, version)

    lines = list(
        OrderLine.objects.filter(org_id=organization_id, order=order).select_related("product").order_by("position", "id")
    )
    # 사용 안 함 상품이 든 초안은 저장되지만 확정은 막는다(D3). 상품 행을 잠그고 보므로 사용 안 함 전환과 동시에 와도 한쪽만 성공한다.
    catalog_services.ensure_products_active(organization_id, [line.product_id for line in lines])
    ensure_unit_prices(lines)
    reserved = inventory_services.reserve_order_lines(organization_id, membership, lines)

    order.status = OrderStatus.CONFIRMED
    order.version += 1
    order.confirmed_at = reserved.now
    order.updated_at = reserved.now
    order.save(update_fields=["status", "version", "confirmed_at", "updated_at"])
    return order


def confirm_order(organization_id, membership, order_id, version):
    """주문 행을 잠그고 확정한다. 잠금 순서(R19): 주문 행 -> 잔고 행들(product_id 오름차순 한 쿼리)."""
    order = lock_order(organization_id, order_id)
    return confirm_locked_order(organization_id, membership, order, version)


# 출고를 시작할 수 있는 주문 상태(2.0 기능 6). 첫 출고는 CONFIRMED에서, 이어서 내는 출고는 PARTIALLY_SHIPPED에서다.
SHIPPABLE_STATUSES = (OrderStatus.CONFIRMED, OrderStatus.PARTIALLY_SHIPPED)


def open_shipments(organization_id, membership, orders, lines, quantities):
    """출고 건을 만드는 함수를 돌려준다. 재고 함수가 잠금을 모두 얻은 뒤 읽은 시각 now로 부른다.

    orders는 id 오름차순의 주문 목록, lines는 이번에 출고하는 주문 품목(그 주문들의 품목 중 수량이 1 이상인 것), quantities는 {품목 id: 이번에 출고하는 수량}이다.
    호출하는 쪽이 조직 행과 주문 행을 이미 잠갔어야 한다. 부르면 주문마다 출고 건 한 개(번호는 MAX 조회 한 번으로 연속해서 받는다, E2-6)와
    품목마다 출고 품목 한 행을 만들고 품목의 shipped_quantity를 이번 수량만큼 올린 뒤 {주문 id: 출고 건 id}를 돌려준다. SHIP 원장 행이 이 id를 가진다.
    """

    def create(now):
        numbers = next_sequence_nos(
            Shipment, "shipment_no", SHIPMENT_NO_PREFIX, organization_id, now, count=len(orders), label="shipment_no"
        )
        shipments = [
            Shipment(
                org_id=organization_id,
                shipment_no=number,
                order_id=order.id,
                shipped_at=now,
                shipped_by_user_id=membership.user_id,
            )
            for order, number in zip(orders, numbers)
        ]
        Shipment.objects.bulk_create(shipments)
        by_order = {shipment.order_id: shipment.id for shipment in shipments}
        ShipmentLine.objects.bulk_create(
            [
                ShipmentLine(
                    org_id=organization_id,
                    shipment_id=by_order[line.order_id],
                    order_line_id=line.id,
                    quantity=quantities[line.id],
                )
                for line in lines
            ]
        )
        if all(line.shipped_quantity == 0 and quantities[line.id] == line.quantity for line in lines):
            # 전량 출고(일괄 출고와 첫 전량 출고)는 한 문장으로 올린다.
            OrderLine.objects.filter(org_id=organization_id, id__in=[line.id for line in lines]).update(
                shipped_quantity=F("quantity")
            )
        else:
            OrderLine.objects.filter(org_id=organization_id, id__in=[line.id for line in lines]).update(
                shipped_quantity=Case(
                    *[When(id=line.id, then=F("shipped_quantity") + quantities[line.id]) for line in lines],
                    output_field=IntegerField(),
                )
            )
        return by_order

    return create


def resolve_ship_quantities(lines, requested):
    """이번 출고의 {품목 id: 수량}을 정한다. lines는 주문의 모든 품목(position 순)이고 requested는 요청의 [(line_id, quantity)](요청 순서) 또는 None이다.

    requested가 없으면 잔량(수량 - 출고 누계)이 있는 모든 품목의 잔량 전부다. 있으면 이 주문의 품목이 아닌 line_id는 400(/lines/n/line_id)이고
    잔량을 넘는 수량이 하나라도 있으면 저장되는 409 SHIP_QUANTITY_EXCEEDS_REMAINING이다(확장 필드 lines는 넘은 품목마다 {line_id, remaining}, position 순).
    같은 품목의 중복과 수량 1 미만은 뷰가 이미 400으로 걸렀다.
    """
    by_id = {line.id: line for line in lines}
    if requested is None:
        quantities = {line.id: line.quantity - line.shipped_quantity for line in lines if line.quantity > line.shipped_quantity}
        if not quantities:
            # CONFIRMED와 PARTIALLY_SHIPPED 주문에는 반드시 잔량이 있다. 없으면 데이터 계약 위반이다.
            raise StorageIntegrityError(f"order_lines_invalid no_remaining lines={len(lines)}")
        return quantities

    unknown = [
        {"field": f"/lines/{index}/line_id", "message": "이 주문의 품목이 아닙니다."}
        for index, (line_id, _) in enumerate(requested)
        if line_id not in by_id
    ]
    if unknown:
        raise InvalidInput(unknown)
    quantities = {line_id: quantity for line_id, quantity in requested}
    exceeding = [
        {"line_id": str(line.id), "remaining": line.quantity - line.shipped_quantity}
        for line in lines
        if line.id in quantities and quantities[line.id] > line.quantity - line.shipped_quantity
    ]
    if exceeding:
        raise DeterministicConflict("SHIP_QUANTITY_EXCEEDS_REMAINING", extra={"lines": exceeding})
    return quantities


def ship_locked_order(organization_id, membership, order, version, requested=None):
    """이미 잠근 CONFIRMED나 PARTIALLY_SHIPPED 주문을 출고한다: 이번 수량만큼 SHIP 원장과 잔고에 반영하고 출고 건을 만든 뒤
    모든 품목이 나갔으면 SHIPPED, 아니면 PARTIALLY_SHIPPED로 바꾼다(남은 수량의 예약은 그대로 남는다).

    requested는 요청한 [(품목 id, 수량)](요청 순서)이거나 None(잔량 전부)이다. 호출하는 쪽이 조직 행을 먼저, 그 다음 주문 행을 잠가야 한다(출고 건 번호, E2-6).
    상태와 버전이 맞지 않으면 ORDER_STATE_CONFLICT(R17, 기대 상태 CONFIRMED와 PARTIALLY_SHIPPED)다. 이 확인이 품목 확인보다 먼저다.
    예약이 사라졌거나 잔고가 없는 것은 데이터 계약 위반이므로 재고 함수가 500 STORAGE_INTEGRITY_ERROR를 낸다.
    출고 시각, 갱신 시각, 출고 건과 원장과 잔고의 시각은 재고 함수가 잠금을 모두 얻은 뒤 읽은 같은 값이다(R21). 출고자는 요청한 멤버십의 사용자다.
    shipped_at, shipped_by_user는 마지막(완료) 출고의 시각과 사람이라 SHIPPED가 될 때만 채운다(6-E).
    """
    ensure_order_state(order, SHIPPABLE_STATUSES, version)

    lines = list(OrderLine.objects.filter(org_id=organization_id, order=order).order_by("position", "id"))
    quantities = resolve_ship_quantities(lines, requested)
    to_ship = [line for line in lines if line.id in quantities]
    shipped = inventory_services.ship_order_lines(
        organization_id,
        membership,
        to_ship,
        quantities,
        open_shipments(organization_id, membership, [order], to_ship, quantities),
    )

    complete = all(line.shipped_quantity + quantities.get(line.id, 0) == line.quantity for line in lines)
    order.version += 1
    order.updated_at = shipped.now
    if complete:
        order.status = OrderStatus.SHIPPED
        order.shipped_at = shipped.now
        order.shipped_by_user_id = membership.user_id
        order.save(update_fields=["status", "version", "shipped_at", "shipped_by_user", "updated_at"])
    else:
        order.status = OrderStatus.PARTIALLY_SHIPPED
        order.save(update_fields=["status", "version", "updated_at"])
    return order


def lock_organization(organization_id):
    """Organization 행을 FOR NO KEY UPDATE로 잠근다. 번호(SH, SO, RC)를 만드는 쓰기는 모두 가장 먼저 이 행을 잠가 같은 조직의 채번을 직렬화한다."""
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)


def ship_order(organization_id, membership, order_id, version, requested=None):
    """조직 행과 주문 행을 잠그고 출고한다. 잠금 순서(R19, E2-6): 조직 행 -> 주문 행 -> 잔고 행들(product_id 오름차순 한 쿼리)."""
    lock_organization(organization_id)
    order = lock_order(organization_id, order_id)
    return ship_locked_order(organization_id, membership, order, version, requested)


def close_locked_order(organization_id, membership, order, version, note):
    """이미 잠근 PARTIALLY_SHIPPED 주문의 남은 예약을 풀고 CLOSED로 바꾼다(2.0 기능 6, 6-D, E2-8).

    RELEASE 원장은 잔량(수량 - 출고 누계)이 있는 품목에만 그 잔량만큼 쓴다. 이미 다 나간 품목(잔량 0)에는 행을 쓰지 않는다(RELEASE는 reserved_delta < 0 CHECK).
    상태와 버전이 맞지 않으면 ORDER_STATE_CONFLICT(기대 상태 PARTIALLY_SHIPPED)이고 저장되어 재생된다. 종결 시각, 갱신 시각, 원장과 잔고의 시각은
    재고 함수가 잠금을 모두 얻은 뒤 읽은 같은 값이다. 종결한 사람은 요청한 멤버십의 사용자이고 note는 이미 다듬은 사유 메모(없으면 None)다.
    shipped_at, shipped_by_user는 비어 있는 채로 둔다(CLOSED는 전량 출고가 아니다). 이미 출고한 수량은 그대로다.
    """
    ensure_order_state(order, OrderStatus.PARTIALLY_SHIPPED, version)

    lines = list(OrderLine.objects.filter(org_id=organization_id, order=order).order_by("position", "id"))
    remaining = {line.id: line.quantity - line.shipped_quantity for line in lines if line.quantity > line.shipped_quantity}
    if not remaining:
        # PARTIALLY_SHIPPED 주문에는 반드시 잔량이 있다. 없으면 데이터 계약 위반이다.
        raise StorageIntegrityError(f"order_lines_invalid no_remaining lines={len(lines)}")
    released = inventory_services.release_order_lines(
        organization_id, membership, [line for line in lines if line.id in remaining], remaining
    )

    order.status = OrderStatus.CLOSED
    order.version += 1
    order.closed_at = released.now
    order.closed_by_user_id = membership.user_id
    order.close_note = note
    order.updated_at = released.now
    order.save(update_fields=["status", "version", "closed_at", "closed_by_user", "close_note", "updated_at"])
    return order


def close_remaining(organization_id, membership, order_id, version, note):
    """주문 행을 잠그고 잔량을 취소한다. 번호를 만들지 않으므로 조직 행을 잠그지 않는다. 잠금 순서(E2-6): 주문 행 -> 잔고 행들(product_id 오름차순 한 쿼리)."""
    order = lock_order(organization_id, order_id)
    return close_locked_order(organization_id, membership, order, version, note)


def cancel_locked_order(organization_id, membership, order, version, note):
    """이미 잠근 CONFIRMED 주문의 확정을 취소한다: 모든 품목의 예약을 풀고 CANCELLED로 바꾼다(1.0 기능 1).

    상태와 버전이 맞지 않으면 ORDER_STATE_CONFLICT(R17, 기대 상태 CONFIRMED)이고 저장되어 재생된다. 예약이 사라졌거나
    잔고가 없는 것은 데이터 계약 위반이므로 재고 함수가 500 STORAGE_INTEGRITY_ERROR를 낸다. 취소 시각, 갱신 시각, 원장과
    잔고의 시각은 재고 함수가 잠금을 모두 얻은 뒤 읽은 같은 값이다(R21). 취소한 사람은 요청한 멤버십의 사용자이고
    note는 이미 다듬은 사유 메모(없으면 None)다. 같은 품목 행에 RELEASE는 하나뿐이고 취소된 주문은 다시 열리지 않는다.
    """
    ensure_order_state(order, OrderStatus.CONFIRMED, version)

    lines = list(OrderLine.objects.filter(org_id=organization_id, order=order).order_by("position", "id"))
    released = inventory_services.release_order_lines(organization_id, membership, lines)

    order.status = OrderStatus.CANCELLED
    order.version += 1
    order.cancelled_at = released.now
    order.cancelled_by_user_id = membership.user_id
    order.cancel_note = note
    order.updated_at = released.now
    order.save(update_fields=["status", "version", "cancelled_at", "cancelled_by_user", "cancel_note", "updated_at"])
    return order


def cancel_order(organization_id, membership, order_id, version, note):
    """주문 행을 잠그고 확정을 취소한다. 잠금 순서(R19): 주문 행 -> 잔고 행들(product_id 오름차순 한 쿼리)."""
    order = lock_order(organization_id, order_id)
    return cancel_locked_order(organization_id, membership, order, version, note)


def delete_order(organization_id, order_id, version):
    """DRAFT 주문과 그 품목을 지운다(1.0 기능 1). 주문 행을 잠그고 상태와 버전을 확인한 뒤 품목, 주문 순서로 지운다.

    DRAFT는 확정된 적이 없어 예약과 원장이 없으므로(취소된 주문은 CANCELLED라 지울 수 없다) 잔고와 원장을 건드리지 않는다.
    주문이 현재 조직에 없으면(다른 조직 포함, 이미 지운 주문 포함) 404이고, 상태나 버전이 맞지 않으면 저장되는 409
    ORDER_STATE_CONFLICT(기대 상태 DRAFT)다. 지운 주문의 (id, 주문 번호)를 돌려준다.
    """
    order = lock_order(organization_id, order_id)
    ensure_order_state(order, OrderStatus.DRAFT, version)
    deleted = (order.id, order.order_no)
    OrderLine.objects.filter(org_id=organization_id, order=order).delete()
    order.delete()
    return deleted


def lock_orders(organization_id, order_ids):
    """주문 행들을 id 오름차순 한 쿼리로 FOR UPDATE 잠근다(R35, 조직 조건 포함). 잠근 행 수가 다르면 404다.

    잠금 순서: 키 행 -> 모든 주문 행(id 오름차순) -> 모든 잔고 행(product_id 오름차순). 주문은 삭제되지 않으므로
    정상 흐름에서는 행 수가 같고, 다르면 방어적으로 정보 없는 404다.
    """
    unique_ids = set(order_ids)
    orders = list(
        SalesOrder.objects.select_for_update().filter(org_id=organization_id, id__in=unique_ids).order_by("id")
    )
    if len(orders) != len(unique_ids):
        raise NotFound()
    return orders


def ensure_orders_state(orders, versions):
    """잠근 주문들이 모두 CONFIRMED이고 제출한 version과 같은지 확인한다(R34). PARTIALLY_SHIPPED도 맞지 않는 상태다(6-C). versions는 {주문 id: version}이다.

    맞지 않는 주문을 모두 모아 저장되는 409 ORDER_STATE_CONFLICT 하나로 낸다. 항목 값은 order_state_conflict와
    같은 규칙이고 순서는 orders의 순서(id 오름차순)다. 맞는 주문은 넣지 않는다.
    """
    conflicts = []
    for order in orders:
        version = versions[order.id]
        if order.status != OrderStatus.CONFIRMED or order.version != version:
            detail = order_state_conflict(order, OrderStatus.CONFIRMED, version).extra
            conflicts.append({"id": str(order.id), **detail})
    if conflicts:
        raise DeterministicConflict("ORDER_STATE_CONFLICT", extra={"conflicts": conflicts})


def ship_orders(organization_id, membership, items):
    """CONFIRMED 주문 여러 건을 한 번에 전량 출고한다(PARTIALLY_SHIPPED는 대상이 아니다, 6-C). items는 id 오름차순의 (UUID, version) 목록이다(R37).

    잠금 순서(R35, E2-6): 조직 행 -> 주문 행들(id 오름차순, 한 쿼리) -> 상태와 버전 확인(409면 잔고를 잠그지 않는다) -> 모든 품목의
    잔고 행들(product_id 오름차순, 한 쿼리). 주문마다 ship_locked_order를 부르지 않는다(교착 방지, inventory.services 참고).
    주문마다 출고 건 한 개를 만들고 번호는 주문 id 오름차순으로 연속해서 받는다(MAX 조회 한 번).
    모든 주문이 같은 shipped_at, updated_at(재고 함수가 잠금을 모두 얻은 뒤 읽은 시각)을 갖는다(R21).
    전이한 주문 목록(id 오름차순)을 돌려준다.
    """
    versions = dict(items)
    lock_organization(organization_id)
    orders = lock_orders(organization_id, versions)
    ensure_orders_state(orders, versions)

    lines = list(
        OrderLine.objects.filter(org_id=organization_id, order_id__in=[order.id for order in orders]).order_by(
            "order_id", "position", "id"
        )
    )
    with_lines = {line.order_id for line in lines}
    if any(order.id not in with_lines for order in orders):
        raise StorageIntegrityError(f"order_lines_invalid org={organization_id} orders={len(orders)}")
    quantities = {line.id: line.quantity for line in lines}
    shipped = inventory_services.ship_batch_lines(
        organization_id,
        membership,
        lines,
        quantities,
        open_shipments(organization_id, membership, orders, lines, quantities),
    )

    for order in orders:
        order.status = OrderStatus.SHIPPED
        order.version += 1
        order.shipped_at = shipped.now
        order.shipped_by_user_id = membership.user_id
        order.updated_at = shipped.now
        order.save(update_fields=["status", "version", "shipped_at", "shipped_by_user", "updated_at"])
    return orders


# 반품할 수 있는 주문 상태(2.0 기능 7, E2-8): 출고한 적이 있는 주문이다. CLOSED(잔량 취소)도 이미 출고한 만큼은 반품할 수 있다.
# 첫 상태가 ORDER_STATE_CONFLICT의 expected_status(문자열 하나)가 된다.
RETURNABLE_STATUSES = (OrderStatus.SHIPPED, OrderStatus.PARTIALLY_SHIPPED, OrderStatus.CLOSED)


def open_return(organization_id, membership, order, lines, quantities, reason, note):
    """반품 건을 만드는 함수를 돌려준다. 재고 함수가 잠금을 모두 얻은 뒤 읽은 시각 now로 부른다.

    lines는 이번에 반품하는 주문 품목, quantities는 {품목 id: 이번에 반품하는 수량}이다. 호출하는 쪽이 조직 행과 주문 행을 이미 잠갔어야 한다.
    부르면 반품 건 한 개(번호는 MAX 조회 한 번으로 받는다, E2-6)와 품목마다 반품 품목 한 행을 만들고 품목의 returned_quantity를 이번 수량만큼 올린 뒤
    반품 건 id를 돌려준다. RETURN 원장 행이 이 id를 가진다.
    """

    def create(now):
        number = next_sequence_no(OrderReturn, "return_no", RETURN_NO_PREFIX, organization_id, now, label="return_no")
        order_return = OrderReturn.objects.create(
            org_id=organization_id,
            return_no=number,
            order_id=order.id,
            reason=reason,
            note=note,
            created_by_user_id=membership.user_id,
            created_at=now,
        )
        OrderReturnLine.objects.bulk_create(
            [
                OrderReturnLine(
                    org_id=organization_id, order_return_id=order_return.id, order_line_id=line.id, quantity=quantities[line.id]
                )
                for line in lines
            ]
        )
        OrderLine.objects.filter(org_id=organization_id, id__in=[line.id for line in lines]).update(
            returned_quantity=Case(
                *[When(id=line.id, then=F("returned_quantity") + quantities[line.id]) for line in lines],
                output_field=IntegerField(),
            )
        )
        return order_return.id

    return create


def resolve_return_quantities(lines, requested):
    """이번 반품의 ({품목 id: 수량}, {품목 id: 요청 위치})를 정한다. lines는 주문의 모든 품목(position 순)이고 requested는 요청의 [(line_id, quantity)](요청 순서)다.

    이 주문의 품목이 아닌 line_id는 400(/lines/n/line_id)이고, 반품 가능 수량(출고 누계 - 반품 누계)을 넘는 수량이 하나라도 있으면
    저장되는 409 RETURN_EXCEEDS_RETURNABLE이다(확장 필드 lines는 넘은 품목마다 {line_id, returnable}, position 순).
    같은 품목의 중복과 수량 1 미만은 뷰가 이미 400으로 걸렀다.
    """
    by_id = {line.id: line for line in lines}
    unknown = [
        {"field": f"/lines/{index}/line_id", "message": "이 주문의 품목이 아닙니다."}
        for index, (line_id, _) in enumerate(requested)
        if line_id not in by_id
    ]
    if unknown:
        raise InvalidInput(unknown)
    quantities = {line_id: quantity for line_id, quantity in requested}
    indexes = {line_id: index for index, (line_id, _) in enumerate(requested)}
    exceeding = [
        {"line_id": str(line.id), "returnable": line.shipped_quantity - line.returned_quantity}
        for line in lines
        if line.id in quantities and quantities[line.id] > line.shipped_quantity - line.returned_quantity
    ]
    if exceeding:
        raise DeterministicConflict("RETURN_EXCEEDS_RETURNABLE", extra={"lines": exceeding})
    return quantities, indexes


def return_locked_order(organization_id, membership, order, version, reason, note, requested):
    """이미 잠근 출고된 주문(SHIPPED, PARTIALLY_SHIPPED, CLOSED)을 반품한다: 이번 수량만큼 RETURN 원장과 잔고(실재고만)에 반영하고 반품 건을 만든다.

    주문 상태는 바뀌지 않고 version과 updated_at만 오른다(7-F). requested는 요청한 [(품목 id, 수량)](요청 순서)이고 reason, note는 이미 검증한 값이다.
    호출하는 쪽이 조직 행을 먼저, 그 다음 주문 행을 잠가야 한다(반품 번호, E2-6). 상태와 버전이 맞지 않으면 ORDER_STATE_CONFLICT(기대 상태 SHIPPED,
    PARTIALLY_SHIPPED, CLOSED)이고 이 확인이 품목 확인보다 먼저다. 시각은 재고 함수가 잠금을 모두 얻은 뒤 읽은 같은 값이다(R21).
    """
    ensure_order_state(order, RETURNABLE_STATUSES, version)

    lines = list(OrderLine.objects.filter(org_id=organization_id, order=order).order_by("position", "id"))
    quantities, indexes = resolve_return_quantities(lines, requested)
    to_return = [line for line in lines if line.id in quantities]
    returned = inventory_services.return_order_lines(
        organization_id,
        membership,
        to_return,
        quantities,
        indexes,
        open_return(organization_id, membership, order, to_return, quantities, reason, note),
    )

    order.version += 1
    order.updated_at = returned.now
    order.save(update_fields=["version", "updated_at"])
    return order


def return_order(organization_id, membership, order_id, version, reason, note, requested):
    """조직 행과 주문 행을 잠그고 반품한다. 잠금 순서(E2-6): 조직 행 -> 주문 행 -> 잔고 행들(product_id 오름차순 한 쿼리)."""
    lock_organization(organization_id)
    order = lock_order(organization_id, order_id)
    return return_locked_order(organization_id, membership, order, version, reason, note, requested)
