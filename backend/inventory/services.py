"""재고 쓰기 서비스. 잔고와 원장은 이 모듈만 기록한다.

receive, adjust_stock, reserve_order_lines, ship_order_lines, release_order_lines, return_order_lines는 호출한 쪽이 연 트랜잭션 안에서 실행한다(idempotency.service.run_idempotent의 work).
"""

import datetime
from dataclasses import dataclass

from django.utils import timezone
from rest_framework.exceptions import NotFound

from catalog.models import Product
from config.api_exceptions import InvalidInput, StorageIntegrityError
from config.numbering import next_sequence_no
from config.serializer_fields import UtcDateTimeField
from idempotency.service import DeterministicConflict
from inventory.models import STOCK_LIMIT, MovementType, Receipt, StockBalance, StockMovement
from organizations.models import Organization
from purchasing import receiving

RECEIPT_NO_PREFIX = "RC"


@dataclass
class ReceiveResult:
    receipt: Receipt
    product: Product
    balance: StockBalance
    movement: StockMovement
    # 발주 연결 입고(2.0 I-7)일 때만 값이 있다: 입고 뒤의 발주와 입고한 발주 품목(받은 누계와 발주 상태가 이미 반영돼 있다).
    purchase_order: object = None
    purchase_order_line: object = None


def next_receipt_no(organization_id, now):
    """조직별, UTC 연도별 순번으로 RC-{YYYY}-{6자리}를 만든다(규칙은 config.numbering이 정한다).

    호출하기 전에 Organization 행을 FOR NO KEY UPDATE로 잠가야 한다(같은 조직의 동시 입고를 직렬화한다).
    """
    return next_sequence_no(Receipt, "receipt_no", RECEIPT_NO_PREFIX, organization_id, now)


def receive(organization_id, membership, product_id, quantity, unit_cost, purchase_order_line_id=None):
    """입고 한 건: Receipt 1행(매입 단가 unit_cost는 정수 원, 1.0 기능 7), RECEIPT 원장 1행, 잔고 on_hand 증가를 한 트랜잭션에 쓴다.

    - unit_cost가 None이면 상품의 기본 매입가(default_cost)로 채워 저장한다. 둘 다 없으면 400 INVALID_INPUT(/unit_cost, 아무것도 바꾸지 않음)이다.
    - 현재 조직에 없는 상품은 404(다른 조직의 상품도 같다).
    - Organization 행을 FOR NO KEY UPDATE로 잠그고 입고 번호(RC-{YYYY}-{6자리})를 만든다. 잠금 순서는 조직 행, 상품 행, 잔고 행이다.
    - 잔고 행을 FOR UPDATE로 잠근다. 행이 없으면 거래 계약 위반이므로 500 STORAGE_INTEGRITY_ERROR다.
    - 결과 on_hand가 저장 상한을 넘으면 400 INVALID_INPUT(/quantity)이고 아무것도 바꾸지 않는다.
    - purchase_order_line_id가 있으면(2.0 I-7 연결 입고) 조직 행 다음에 발주 행과 품목 행을 잠그고(purchasing.receiving), 발주가 입고를 받을 수 있는 상태이고
      수량이 잔량 이하인지 확인한 뒤(아니면 저장되는 409 PO_STATE_CONFLICT, PO_RECEIPT_EXCEEDS_REMAINING) 입고 뒤에 품목의 입고 누계와 발주 상태를 바꾼다.
      매입 단가의 기본값은 발주 품목 단가, 그다음 상품 기본 매입가다. 이 인수가 없으면 위의 경로와 완전히 같다(쿼리, 잠금 순서, 결과).
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")

    # 잠금 순서: 조직 행 -> 상품 행 -> 잔고 행. 상품 행을 잠가 두면 같은 상품의 삭제와 겹쳐도 삭제가 먼저 끝난 뒤에는 404로 읽힌다.
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    purchase_order = line = None
    if purchase_order_line_id is not None:
        # 잠금 순서: 조직 행 -> 발주 행 -> 발주 품목 행 -> 상품 행 -> 잔고 행.
        purchase_order, line = receiving.lock_line_for_receipt(organization_id, purchase_order_line_id, product_id, quantity)
    product = Product.objects.select_for_update(no_key=True).filter(org_id=organization_id, id=product_id).first()
    if product is None:
        raise NotFound()
    # 상품 행을 잠근 뒤에 읽으므로, 기본 매입가를 고치는 요청과 겹쳐도 이 입고가 쓴 값이 저장된 값과 같다.
    if unit_cost is None and line is not None:
        unit_cost = line.unit_cost
    if unit_cost is None:
        unit_cost = product.default_cost
    if unit_cost is None:
        raise InvalidInput([{"field": "/unit_cost", "message": "매입 단가를 입력하세요."}])
    balance_rows = StockBalance.objects.filter(org_id=organization_id, product_id=product.id)
    balance = balance_rows.select_for_update().first()
    if balance is None:
        raise StorageIntegrityError(f"stock_balance_missing org={organization_id} product={product.id}")

    new_on_hand = balance.on_hand + quantity
    if new_on_hand > STOCK_LIMIT:
        raise InvalidInput(
            [{"field": "/quantity", "message": "입고 뒤 실재고가 허용 상한(2,147,483,647)을 넘습니다."}]
        )

    # 잠금을 얻은 뒤의 시각을 쓴다. 트랜잭션 시작 시각(now())을 쓰면 잠금을 기다린 요청의 시각이 앞설 수 있다.
    now = timezone.now()
    receipt = Receipt.objects.create(
        org_id=organization_id,
        receipt_no=next_receipt_no(organization_id, now),
        product=product,
        quantity=quantity,
        unit_cost=unit_cost,
        received_by_user_id=membership.user_id,
        received_at=now,
        purchase_order_line_id=None if line is None else line.id,
    )
    movement = StockMovement.objects.create(
        org_id=organization_id,
        product=product,
        type=MovementType.RECEIPT,
        on_hand_delta=quantity,
        reserved_delta=0,
        actor_user_id=membership.user_id,
        occurred_at=now,
        receipt=receipt,
    )
    balance_rows.update(on_hand=new_on_hand, updated_at=now)
    balance.on_hand = new_on_hand
    balance.updated_at = now
    if line is not None:
        receiving.apply_receipt(organization_id, purchase_order, line, quantity, now)
    return ReceiveResult(
        receipt=receipt,
        product=product,
        balance=balance,
        movement=movement,
        purchase_order=purchase_order,
        purchase_order_line=line,
    )


@dataclass
class ReserveResult:
    now: datetime.datetime  # 잠금을 모두 얻은 뒤 읽은 단일 시각(R21). 주문 전이 시각도 이 값을 쓴다.
    movements: list


# 출고도 같은 모양(시각과 원장 행)을 돌려준다.
ShipResult = ReserveResult


def record_reserve_movement(organization_id, membership, line, now):
    """RESERVE 원장 1행(on_hand_delta 0, reserved_delta +수량)을 쓴다."""
    return StockMovement.objects.create(
        org_id=organization_id,
        product_id=line.product_id,
        type=MovementType.RESERVE,
        on_hand_delta=0,
        reserved_delta=line.quantity,
        actor_user_id=membership.user_id,
        occurred_at=now,
        order_line_id=line.id,
    )


def apply_reserved(organization_id, balance, quantity, now):
    """잠근 잔고 행의 reserved를 수량만큼 올린다. 행 잠금을 쥔 채이므로 읽어 둔 값에 더해도 안전하다."""
    new_reserved = balance.reserved + quantity
    StockBalance.objects.filter(org_id=organization_id, product_id=balance.product_id).update(
        reserved=new_reserved, updated_at=now
    )
    balance.reserved = new_reserved
    balance.updated_at = now


def reserve_order_lines(organization_id, membership, lines):
    """주문 품목 전체를 한 번에 예약한다(확정). lines는 id, product_id, quantity를 가진 주문 품목 목록이다.

    - 잔고 행을 product_id 오름차순 하나의 쿼리로 FOR UPDATE 잠근다(R19). 호출하는 쪽이 주문 행을 먼저 잠가야 한다.
      돌려받은 행 수가 품목 수와 다르면 StorageIntegrityError(500)이고 0 잔고를 암묵적으로 만들지 않는다.
    - 모든 품목의 available(on_hand - reserved)을 비교해 부족한 품목을 전부 모아 INSUFFICIENT_STOCK(409)을 낸다.
      검사는 쓰기 전에 끝나므로 부족하면 아무것도 바뀌지 않는다(shortages는 sku 오름차순).
    - 충분하면 product_id 오름차순으로 품목마다 RESERVE 원장 1행과 잔고 reserved 증가를 쓴다.
    - 시각은 잠금을 모두 얻은 뒤 한 번 읽어 원장 occurred_at과 잔고 updated_at에 쓰고 ReserveResult.now로 돌려준다.
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")
    ordered = sorted(lines, key=lambda line: line.product_id)
    product_ids = [line.product_id for line in ordered]
    if not ordered or len(set(product_ids)) != len(product_ids):
        raise StorageIntegrityError(f"order_lines_invalid org={organization_id} lines={len(ordered)}")

    locked = list(
        StockBalance.objects.select_for_update()
        .filter(org_id=organization_id, product_id__in=product_ids)
        .order_by("product_id")
    )
    if len(locked) != len(ordered):
        raise StorageIntegrityError(
            f"stock_balance_missing org={organization_id} lines={len(ordered)} rows={len(locked)}"
        )
    balances = {balance.product_id: balance for balance in locked}

    available = {product_id: balance.on_hand - balance.reserved for product_id, balance in balances.items()}
    short = [line for line in ordered if line.quantity > available[line.product_id]]
    if short:
        skus = dict(
            Product.objects.filter(org_id=organization_id, id__in=[line.product_id for line in short]).values_list(
                "id", "sku"
            )
        )
        rows = sorted(
            (skus[line.product_id], line.product_id, line.quantity, available[line.product_id]) for line in short
        )
        shortages = [
            {"sku": sku, "requested_quantity": requested, "available": free} for sku, _, requested, free in rows
        ]
        raise DeterministicConflict("INSUFFICIENT_STOCK", extra={"shortages": shortages})

    # 잠금을 얻은 뒤의 시각을 쓴다(R21).
    now = timezone.now()
    movements = []
    for line in ordered:
        movements.append(record_reserve_movement(organization_id, membership, line, now))
        apply_reserved(organization_id, balances[line.product_id], line.quantity, now)
    return ReserveResult(now=now, movements=movements)


def record_ship_movement(organization_id, membership, line, quantity, now, shipment_id):
    """SHIP 원장 1행(on_hand_delta -수량, reserved_delta -수량)을 쓴다. quantity는 이번 출고 수량(품목 수량이 아니다)이고
    shipment_id는 이 출고가 속한 출고 건이다."""
    return StockMovement.objects.create(
        org_id=organization_id,
        product_id=line.product_id,
        type=MovementType.SHIP,
        on_hand_delta=-quantity,
        reserved_delta=-quantity,
        actor_user_id=membership.user_id,
        occurred_at=now,
        order_line_id=line.id,
        shipment_id=shipment_id,
    )


def apply_shipped(organization_id, balance, quantity, now):
    """잠근 잔고 행의 on_hand와 reserved를 함께 수량만큼 내린다. 행 잠금을 쥔 채이므로 읽어 둔 값에서 빼도 안전하다."""
    new_on_hand = balance.on_hand - quantity
    new_reserved = balance.reserved - quantity
    StockBalance.objects.filter(org_id=organization_id, product_id=balance.product_id).update(
        on_hand=new_on_hand, reserved=new_reserved, updated_at=now
    )
    balance.on_hand = new_on_hand
    balance.reserved = new_reserved
    balance.updated_at = now


def ship_order_lines(organization_id, membership, lines, quantities, open_shipments):
    """주문 품목을 이번 수량만큼 출고한다(2.0 I-4: 일부 수량도 된다). lines는 이번에 출고하는 id, order_id, product_id를 가진 주문 품목 목록이고
    quantities는 {품목 id: 이번 출고 수량(1 이상, 잔량 이하는 호출하는 쪽이 보장)}이다. 나머지 수량의 예약은 건드리지 않는다.

    - open_shipments(now)는 잠금을 모두 얻은 뒤 읽은 시각으로 출고 건과 출고 품목을 만들고 {주문 id: 출고 건 id}를 돌려주는 함수다
      (sales.services.open_shipments). SHIP 원장 행이 출고 건 id를 가져야 하므로 원장보다 먼저 부른다. 시각은 원장, 잔고와 같은 값이다.
    - 잔고 행을 product_id 오름차순 하나의 쿼리로 FOR UPDATE 잠근다(R19). 호출하는 쪽이 주문 행을 먼저 잠가야 한다.
      일괄 출고는 주문마다 이 함수를 부르지 않고 ship_batch_lines로 모든 잔고를 한 번에 잠근다(교착 방지).
      돌려받은 행 수가 품목 수와 다르면 StorageIntegrityError(500)이고 0 잔고를 암묵적으로 만들지 않는다.
    - 품목마다 on_hand >= 수량이고 reserved >= 수량이어야 한다. 아니면 확정이 예약을 남겼다는 계약이 깨진 것이므로
      StorageIntegrityError(500)이다. 검사는 쓰기 전에 끝나므로 아무것도 바뀌지 않는다.
    - 정상이면 product_id 오름차순으로 품목마다 SHIP 원장 1행과 잔고 on_hand, reserved 감소를 쓴다.
    - 시각은 잠금을 모두 얻은 뒤 한 번 읽어 원장 occurred_at과 잔고 updated_at에 쓰고 ShipResult.now로 돌려준다(R21).
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")
    ordered = sorted(lines, key=lambda line: line.product_id)
    product_ids = [line.product_id for line in ordered]
    if not ordered or len(set(product_ids)) != len(product_ids):
        raise StorageIntegrityError(f"order_lines_invalid org={organization_id} lines={len(ordered)}")

    locked = list(
        StockBalance.objects.select_for_update()
        .filter(org_id=organization_id, product_id__in=product_ids)
        .order_by("product_id")
    )
    if len(locked) != len(ordered):
        raise StorageIntegrityError(
            f"stock_balance_missing org={organization_id} lines={len(ordered)} rows={len(locked)}"
        )
    balances = {balance.product_id: balance for balance in locked}

    for line in ordered:
        balance = balances[line.product_id]
        if balance.on_hand < quantities[line.id] or balance.reserved < quantities[line.id]:
            raise StorageIntegrityError(f"reserved_below_shipment org={organization_id} line={line.id}")

    # 잠금을 얻은 뒤의 시각을 쓴다(R21).
    now = timezone.now()
    shipment_ids = open_shipments(now)
    movements = []
    for line in ordered:
        quantity = quantities[line.id]
        movements.append(
            record_ship_movement(organization_id, membership, line, quantity, now, shipment_ids[line.order_id])
        )
        apply_shipped(organization_id, balances[line.product_id], quantity, now)
    return ShipResult(now=now, movements=movements)


def ship_batch_lines(organization_id, membership, lines, quantities, open_shipments):
    """여러 주문의 품목 전체를 한 번에 출고한다(T6 일괄 출고, 전량). lines는 모든 주문의 품목을 합친 목록이고 quantities는 ship_order_lines와 같다
    ({품목 id: 수량}, 일괄 출고는 품목 수량 전부).
    open_shipments(now)는 ship_order_lines와 같다: 주문마다 출고 건을 만들고 {주문 id: 출고 건 id}를 돌려준다.

    잠금 순서(R35, E2-6): 호출하는 쪽이 키 행, 조직 행, 모든 주문 행(id 오름차순)을 먼저 잠근다. 이 함수는 모든 주문의 잔고 행을
    product_id 오름차순 하나의 쿼리로 FOR UPDATE 잠근다. 주문마다 ship_order_lines를 부르지 않는 이유(교착): 주문마다
    잔고를 잠그면 먼저 처리한 주문의 큰 product_id 잔고를 쥔 채 다음 주문의 작은 product_id 잔고를 기다리게 된다.
    단건 확정과 출고는 자기 잔고를 product_id 오름차순으로 한 번에 잠그므로 두 요청이 서로를 기다려 교착(40P01)한다.
    전체 상품 집합을 한 쿼리로 정렬해 잠그면 모든 명령의 잔고 잠금 순서가 product_id로 같아져 순환이 없다.

    - 서로 다른 주문이 같은 상품을 담을 수 있으므로 검사는 품목 하나씩이 아니라 상품별 수량 합계로 한다.
      합계가 on_hand나 reserved보다 크면 StorageIntegrityError(500)이다(DB CHECK의 IntegrityError까지 가지 않는다).
    - 돌려받은 잔고 행 수가 서로 다른 상품 수와 다르면 StorageIntegrityError(500)이고 0 잔고를 암묵적으로 만들지 않는다.
    - 검사는 쓰기 전에 끝난다. 정상이면 품목마다 SHIP 원장 1행을 쓰고 상품마다 잔고에 합계를 한 번 반영한다.
    - 시각은 잠금을 모두 얻은 뒤 한 번 읽어 원장 occurred_at과 잔고 updated_at에 쓰고 ShipResult.now로 돌려준다(R21).
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")
    ordered = sorted(lines, key=lambda line: (line.product_id, line.id))
    if not ordered:
        raise StorageIntegrityError(f"order_lines_invalid org={organization_id} lines=0")

    totals = {}
    for line in ordered:
        totals[line.product_id] = totals.get(line.product_id, 0) + quantities[line.id]

    locked = list(
        StockBalance.objects.select_for_update()
        .filter(org_id=organization_id, product_id__in=list(totals))
        .order_by("product_id")
    )
    if len(locked) != len(totals):
        raise StorageIntegrityError(
            f"stock_balance_missing org={organization_id} products={len(totals)} rows={len(locked)}"
        )
    balances = {balance.product_id: balance for balance in locked}

    for product_id, total in totals.items():
        balance = balances[product_id]
        if balance.on_hand < total or balance.reserved < total:
            raise StorageIntegrityError(f"reserved_below_shipment org={organization_id} product={product_id}")

    # 잠금을 얻은 뒤의 시각을 쓴다(R21).
    now = timezone.now()
    shipment_ids = open_shipments(now)
    movements = [
        record_ship_movement(organization_id, membership, line, quantities[line.id], now, shipment_ids[line.order_id])
        for line in ordered
    ]
    for balance in locked:
        apply_shipped(organization_id, balance, totals[balance.product_id], now)
    return ShipResult(now=now, movements=movements)


def record_release_movement(organization_id, membership, line, quantity, now):
    """RELEASE 원장 1행(on_hand_delta 0, reserved_delta -수량)을 쓴다. quantity는 풀리는 예약 수량(1 이상)이다."""
    return StockMovement.objects.create(
        org_id=organization_id,
        product_id=line.product_id,
        type=MovementType.RELEASE,
        on_hand_delta=0,
        reserved_delta=-quantity,
        actor_user_id=membership.user_id,
        occurred_at=now,
        order_line_id=line.id,
    )


def apply_released(organization_id, balance, quantity, now):
    """잠근 잔고 행의 reserved를 수량만큼 내린다(실재고는 그대로). 행 잠금을 쥔 채이므로 읽어 둔 값에서 빼도 안전하다."""
    new_reserved = balance.reserved - quantity
    StockBalance.objects.filter(org_id=organization_id, product_id=balance.product_id).update(
        reserved=new_reserved, updated_at=now
    )
    balance.reserved = new_reserved
    balance.updated_at = now


def release_order_lines(organization_id, membership, lines, quantities=None):
    """주문 품목의 예약을 한 번에 푼다(확정 취소는 전체, 잔량 취소는 잔량만). lines는 id, product_id, quantity를 가진 주문 품목 목록이다.

    quantities는 {품목 id: 풀 수량(1 이상)}이다. 없으면 품목 수량 전부를 푼다(확정 취소). 잔량 취소(2.0 I-4)는 잔량이 있는 품목만 lines에 담아 잔량을
    quantities로 준다. RELEASE는 reserved_delta < 0 CHECK 때문에 수량 0 행을 쓸 수 없으므로 잔량이 0인 품목은 호출하는 쪽이 lines에서 뺀다.

    - 잔고 행을 product_id 오름차순 하나의 쿼리로 FOR UPDATE 잠근다(R19). 호출하는 쪽이 주문 행을 먼저 잠가야 한다.
      돌려받은 행 수가 품목 수와 다르면 StorageIntegrityError(500)이고 0 잔고를 암묵적으로 만들지 않는다.
    - 품목마다 reserved >= 수량이어야 한다. 아니면 확정이 예약을 남겼다는 계약이 깨진 것이므로
      StorageIntegrityError(500)이다. 검사는 쓰기 전에 끝나므로 아무것도 바뀌지 않는다.
    - 정상이면 product_id 오름차순으로 품목마다 RELEASE 원장 1행과 잔고 reserved 감소를 쓴다. 실재고는 바뀌지 않는다.
    - 시각은 잠금을 모두 얻은 뒤 한 번 읽어 원장 occurred_at과 잔고 updated_at에 쓰고 ReserveResult.now로 돌려준다(R21).
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")
    ordered = sorted(lines, key=lambda line: line.product_id)
    product_ids = [line.product_id for line in ordered]
    if not ordered or len(set(product_ids)) != len(product_ids):
        raise StorageIntegrityError(f"order_lines_invalid org={organization_id} lines={len(ordered)}")

    locked = list(
        StockBalance.objects.select_for_update()
        .filter(org_id=organization_id, product_id__in=product_ids)
        .order_by("product_id")
    )
    if len(locked) != len(ordered):
        raise StorageIntegrityError(
            f"stock_balance_missing org={organization_id} lines={len(ordered)} rows={len(locked)}"
        )
    balances = {balance.product_id: balance for balance in locked}

    released = {line.id: line.quantity if quantities is None else quantities[line.id] for line in ordered}
    for line in ordered:
        if released[line.id] < 1 or balances[line.product_id].reserved < released[line.id]:
            raise StorageIntegrityError(f"reserved_below_release org={organization_id} line={line.id}")

    # 잠금을 얻은 뒤의 시각을 쓴다(R21).
    now = timezone.now()
    movements = []
    for line in ordered:
        movements.append(record_release_movement(organization_id, membership, line, released[line.id], now))
        apply_released(organization_id, balances[line.product_id], released[line.id], now)
    return ReserveResult(now=now, movements=movements)


def record_return_movement(organization_id, membership, line, quantity, now, return_id):
    """RETURN 원장 1행(on_hand_delta +수량, reserved_delta 0)을 쓴다. quantity는 이번 반품 수량이고 return_id는 이 반품이 속한 반품 건이다."""
    return StockMovement.objects.create(
        org_id=organization_id,
        product_id=line.product_id,
        type=MovementType.RETURN,
        on_hand_delta=quantity,
        reserved_delta=0,
        actor_user_id=membership.user_id,
        occurred_at=now,
        order_line_id=line.id,
        return_record_id=return_id,
    )


def apply_returned(organization_id, balance, quantity, now):
    """잠근 잔고 행의 on_hand를 수량만큼 올린다(예약은 그대로). 행 잠금을 쥔 채이므로 읽어 둔 값에 더해도 안전하다."""
    new_on_hand = balance.on_hand + quantity
    StockBalance.objects.filter(org_id=organization_id, product_id=balance.product_id).update(
        on_hand=new_on_hand, updated_at=now
    )
    balance.on_hand = new_on_hand
    balance.updated_at = now


def return_order_lines(organization_id, membership, lines, quantities, indexes, open_return):
    """주문 품목을 이번 수량만큼 반품한다(2.0 기능 7): 출고한 만큼 실재고를 되돌린다. lines는 이번에 반품하는 id, order_id, product_id를 가진 주문 품목 목록이고
    quantities는 {품목 id: 이번 반품 수량(1 이상, 반품 가능 수량 이하는 호출하는 쪽이 보장)}, indexes는 {품목 id: 요청 lines 배열의 위치}다.

    - open_return(now)는 잠금을 모두 얻은 뒤 읽은 시각으로 반품 건과 반품 품목을 만들고 returned_quantity를 올린 뒤 반품 건 id를 돌려주는 함수다
      (sales.services.open_return). RETURN 원장 행이 이 id를 가져야 하므로 원장보다 먼저 부른다. 시각은 원장, 잔고와 같은 값이다.
    - 잔고 행을 product_id 오름차순 하나의 쿼리로 FOR UPDATE 잠근다(R19). 호출하는 쪽이 조직 행과 주문 행을 먼저 잠가야 한다(번호, E2-6).
      돌려받은 행 수가 품목 수와 다르면 StorageIntegrityError(500)이고 0 잔고를 암묵적으로 만들지 않는다.
    - 반품 뒤 실재고가 저장 상한을 넘으면 입고처럼 400 INVALID_INPUT(/lines/n/quantity)이고 아무것도 바꾸지 않는다(검사는 쓰기 전에 끝난다).
    - 정상이면 product_id 오름차순으로 품목마다 RETURN 원장 1행과 잔고 on_hand 증가를 쓴다. 예약은 바뀌지 않는다(반품은 예약을 되살리지 않는다).
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")
    ordered = sorted(lines, key=lambda line: line.product_id)
    product_ids = [line.product_id for line in ordered]
    if not ordered or len(set(product_ids)) != len(product_ids):
        raise StorageIntegrityError(f"order_lines_invalid org={organization_id} lines={len(ordered)}")

    locked = list(
        StockBalance.objects.select_for_update()
        .filter(org_id=organization_id, product_id__in=product_ids)
        .order_by("product_id")
    )
    if len(locked) != len(ordered):
        raise StorageIntegrityError(
            f"stock_balance_missing org={organization_id} lines={len(ordered)} rows={len(locked)}"
        )
    balances = {balance.product_id: balance for balance in locked}

    over = [
        {"field": f"/lines/{indexes[line.id]}/quantity", "message": "반품 뒤 실재고가 허용 상한(2,147,483,647)을 넘습니다."}
        for line in sorted(ordered, key=lambda line: indexes[line.id])
        if balances[line.product_id].on_hand + quantities[line.id] > STOCK_LIMIT
    ]
    if over:
        raise InvalidInput(over)

    # 잠금을 얻은 뒤의 시각을 쓴다(R21).
    now = timezone.now()
    return_id = open_return(now)
    movements = []
    for line in ordered:
        movements.append(record_return_movement(organization_id, membership, line, quantities[line.id], now, return_id))
        apply_returned(organization_id, balances[line.product_id], quantities[line.id], now)
    return ReserveResult(now=now, movements=movements)


@dataclass
class AdjustResult:
    product: Product
    balance: StockBalance
    movement: StockMovement


def adjust_stock(organization_id, membership, product_id, counted_quantity, expected_on_hand, reason, note):
    """재고 조정 한 건: 실사 수량(조정 뒤 실재고)으로 on_hand를 맞추고 ADJUST 원장 1행(실재고 ±n, 예약 0)을 쓴다.

    - 현재 조직에 없는 상품은 404(다른 조직의 상품도 같다). 사용 안 함 상품도 조정할 수 있다.
    - 잠금 순서는 입고와 같다: 조직 행, 상품 행, 잔고 행(FOR UPDATE). 잔고 행이 없으면 500 STORAGE_INTEGRITY_ERROR다.
    - 잠금을 얻은 뒤의 실재고가 expected_on_hand(화면이 본 값)와 다르면 저장되는 409 STOCK_CHANGED다. 현재 실재고, 예약,
      기준 시각을 담는다. 이 검사가 아래의 다른 검사보다 먼저다(낡은 화면에는 먼저 새 값을 알린다).
    - 차이가 0이면 400(/counted_quantity). 조정 뒤 실재고가 예약보다 작으면 400(/counted_quantity, 예약 수량을 문구에 담는다).
      예약은 호출하는 쪽이 아니라 이 잠금 안에서 읽은 값이다. 어느 쪽도 아무것도 바꾸지 않는다.
    - 사유와 메모의 형식은 호출하는 쪽(뷰)이 검증한다. 메모는 정규화한 문자열이거나 None이다.
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")

    # 잠금 순서: 조직 행 -> 상품 행 -> 잔고 행(입고와 같다).
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    product = Product.objects.select_for_update(no_key=True).filter(org_id=organization_id, id=product_id).first()
    if product is None:
        raise NotFound()
    balance_rows = StockBalance.objects.filter(org_id=organization_id, product_id=product.id)
    balance = balance_rows.select_for_update().first()
    if balance is None:
        raise StorageIntegrityError(f"stock_balance_missing org={organization_id} product={product.id}")

    # 잠금을 얻은 뒤의 시각을 쓴다. 트랜잭션 시작 시각(now())을 쓰면 잠금을 기다린 요청의 시각이 앞설 수 있다.
    now = timezone.now()
    if balance.on_hand != expected_on_hand:
        raise DeterministicConflict(
            "STOCK_CHANGED",
            extra={
                "expected_on_hand": expected_on_hand,
                "current_on_hand": balance.on_hand,
                "current_reserved": balance.reserved,
                "as_of": UtcDateTimeField().to_representation(now),
            },
        )

    delta = counted_quantity - balance.on_hand
    if delta == 0:
        raise InvalidInput(
            [{"field": "/counted_quantity", "message": "현재 실재고와 같습니다. 실사 수량을 확인하세요."}]
        )
    if counted_quantity < balance.reserved:
        # 화면은 문구가 아니라 code(BELOW_RESERVED)와 reserved_quantity로 알아보고 그 SKU의 확정 주문 링크를 보인다.
        raise InvalidInput(
            [
                {
                    "field": "/counted_quantity",
                    "message": f"확정 주문이 예약한 {balance.reserved:,}개보다 적게 맞출 수 없습니다. "
                    "먼저 확정을 취소하거나 수량을 줄이세요.",
                    "code": "BELOW_RESERVED",
                }
            ],
            extra={"reserved_quantity": balance.reserved},
        )

    movement = StockMovement.objects.create(
        org_id=organization_id,
        product=product,
        type=MovementType.ADJUST,
        on_hand_delta=delta,
        reserved_delta=0,
        actor_user_id=membership.user_id,
        occurred_at=now,
        adjust_reason=reason,
        adjust_note=note,
    )
    balance_rows.update(on_hand=counted_quantity, updated_at=now)
    balance.on_hand = counted_quantity
    balance.updated_at = now
    return AdjustResult(product=product, balance=balance, movement=movement)
