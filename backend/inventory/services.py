"""재고 쓰기 서비스. 잔고와 원장은 이 모듈만 기록한다.

receive는 호출한 쪽이 연 트랜잭션 안에서 실행한다(idempotency.service.run_idempotent의 work).
"""

from dataclasses import dataclass

from django.utils import timezone
from rest_framework.exceptions import NotFound

from catalog.models import Product
from config.api_exceptions import InvalidInput, StorageIntegrityError
from inventory.models import STOCK_LIMIT, MovementType, Receipt, StockBalance, StockMovement


@dataclass
class ReceiveResult:
    receipt: Receipt
    product: Product
    balance: StockBalance
    movement: StockMovement


def receive(organization_id, membership, product_id, quantity):
    """입고 한 건: Receipt 1행, RECEIPT 원장 1행, 잔고 on_hand 증가를 한 트랜잭션에 쓴다.

    - 현재 조직에 없는 상품은 404(다른 조직의 상품도 같다).
    - 잔고 행을 FOR UPDATE로 잠근다. 행이 없으면 거래 계약 위반이므로 500 STORAGE_INTEGRITY_ERROR다.
    - 결과 on_hand가 저장 상한을 넘으면 400 INVALID_INPUT(/quantity)이고 아무것도 바꾸지 않는다.
    """
    if membership.org_id != organization_id:
        raise ValueError("멤버십이 요청한 조직과 다릅니다.")

    product = Product.objects.filter(org_id=organization_id, id=product_id).first()
    if product is None:
        raise NotFound()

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
        product=product,
        quantity=quantity,
        received_by_user_id=membership.user_id,
        received_at=now,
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
    return ReceiveResult(receipt=receipt, product=product, balance=balance, movement=movement)
