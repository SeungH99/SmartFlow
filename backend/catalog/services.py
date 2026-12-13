"""상품 쓰기 서비스(1.0 기능 2). 상품 행과 그 잔고 행을 만들고 고치고 지운다.

모든 함수는 호출한 쪽이 연 트랜잭션 안에서 실행한다(idempotency.service.run_idempotent의 work).
잠금 순서: 조직 행(SKU를 만들거나 바꿀 때만) -> 상품 행 -> 잔고 행. 확정(sales.services)은 주문 행 -> 상품 행들 -> 잔고 행들이라
같은 순서를 따르므로 "사용 안 함으로 바꾸기"와 확정이 동시에 와도 교착 없이 한쪽만 성공한다.
"""

from django.db import IntegrityError, transaction
from django.db.models import BooleanField, ExpressionWrapper, Exists, OuterRef, Q
from rest_framework.exceptions import NotFound

from catalog.models import Product
from config.api_exceptions import InvalidInput, StorageIntegrityError
from idempotency.service import DeterministicConflict
from inventory.models import Receipt, StockBalance, StockMovement
from organizations.models import Organization
from purchasing.models import PurchaseOrderLine
from sales.models import OrderLine

SKU_LOCKED_MESSAGE = "입고·주문 이력이 있어 SKU를 바꿀 수 없습니다."
SKU_CHARACTER_MESSAGE = "사용할 수 없는 문자가 있습니다."


def history_exists(product_ref, org_ref):
    """입고, 주문 품목, 재고 이동 중 하나라도 있는지 묻는 식(Exists의 OR). 인수는 OuterRef다."""
    return (
        Q(Exists(Receipt.objects.filter(org_id=org_ref, product_id=product_ref)))
        | Q(Exists(OrderLine.objects.filter(org_id=org_ref, product_id=product_ref)))
        | Q(Exists(PurchaseOrderLine.objects.filter(org_id=org_ref, product_id=product_ref)))
        | Q(Exists(StockMovement.objects.filter(org_id=org_ref, product_id=product_ref)))
    )


def annotate_has_history(queryset):
    """has_history를 더한다. 목록은 돌려주는 쪽의 행에만 건다(쪽이 깊어도 비용이 같다)."""
    return queryset.annotate(
        has_history=ExpressionWrapper(history_exists(OuterRef("pk"), OuterRef("org_id")), output_field=BooleanField())
    )


def has_history(product):
    return (
        Receipt.objects.filter(org_id=product.org_id, product_id=product.id).exists()
        or OrderLine.objects.filter(org_id=product.org_id, product_id=product.id).exists()
        or PurchaseOrderLine.objects.filter(org_id=product.org_id, product_id=product.id).exists()
        or StockMovement.objects.filter(org_id=product.org_id, product_id=product.id).exists()
    )


def product_row(organization_id, product_id):
    """응답용 상품 한 행(has_history 포함). 현재 조직에 없으면 404."""
    row = annotate_has_history(Product.objects.filter(org_id=organization_id, id=product_id)).first()
    if row is None:
        raise NotFound()
    return row


def lock_product(organization_id, product_id, *, no_key=True):
    """상품 행을 잠근다. 현재 조직에 없으면 404.

    기본은 FOR NO KEY UPDATE다(입고, 주문 품목 같은 FK 삽입의 KEY SHARE와 충돌하지 않는다). 삭제는 no_key=False(FOR UPDATE)로
    잠가 아직 커밋하지 않은 FK 삽입이 끝나길 기다린 뒤 이력을 다시 본다(그러지 않으면 삭제가 FK 오류로 500이 된다).
    """
    product = Product.objects.select_for_update(no_key=no_key).filter(org_id=organization_id, id=product_id).first()
    if product is None:
        raise NotFound()
    return product


def ensure_sku_free(organization_id, sku, exclude_id=None):
    taken = Product.objects.filter(org_id=organization_id, sku=sku)
    if exclude_id is not None:
        taken = taken.exclude(id=exclude_id)
    if taken.exists():
        raise DeterministicConflict("SKU_ALREADY_EXISTS")


def _save_checked(product, **kwargs):
    """저장하고, DB의 SKU 정규화 CHECK(대문자와 공백 없음)가 거절하면 400(/sku)으로 바꾼다. 세이브포인트 안에서 해 트랜잭션을 지킨다."""
    try:
        with transaction.atomic():
            product.save(**kwargs)
    except IntegrityError as error:
        if "product_sku_normalized" in str(error):
            raise InvalidInput([{"field": "/sku", "message": SKU_CHARACTER_MESSAGE}]) from None
        raise


def create_product(organization_id, sku, name, default_price=None, default_cost=None, safety_stock=0):
    """상품 한 건(기본 판매가 default_price와 기본 매입가 default_cost는 선택, 1.0 기능 7. 안전재고 safety_stock은 선택, 0이 사용 안 함, 2.0 기능 3)과 잔고 행(실재고 0, 예약 0)을 함께 만든다. 같은 SKU가 이미 있으면 저장되는 409 SKU_ALREADY_EXISTS다.

    조직 행을 잠가 같은 조직의 SKU 만들기와 바꾸기를 직렬화하므로 확인과 쓰기 사이에 같은 SKU가 끼어들지 못한다.
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    ensure_sku_free(organization_id, sku)
    product = Product(
        org_id=organization_id,
        sku=sku,
        name=name,
        default_price=default_price,
        default_cost=default_cost,
        safety_stock=safety_stock,
    )
    try:
        with transaction.atomic():
            product.save(force_insert=True)
    except IntegrityError as error:
        if "product_sku_normalized" in str(error):
            raise InvalidInput([{"field": "/sku", "message": SKU_CHARACTER_MESSAGE}]) from None
        raise
    StockBalance.objects.create(org_id=organization_id, product=product, on_hand=0, reserved=0)
    return product


def create_products(organization_id, items):
    """상품 여러 건과 잔고 행을 한 번에 만든다(엑셀 가져오기, 2.0 기능 4). items는 create_product의 인수를 담은 dict 목록
    {sku, name, default_price?, default_cost?, safety_stock?}이고 값은 호출한 쪽이 등록과 같은 규칙(read_product_body)으로 검증을 마친 것이다.

    규칙은 create_product와 같다: 조직 행을 잠가 SKU 만들기를 직렬화하고, 이미 있는 SKU가 하나라도 있으면 저장되는 409 SKU_ALREADY_EXISTS다.
    행마다 서비스를 부르면 1,000행에 쿼리가 5,000개라 요청 시간(2초 문턱, 계획 E2-20)을 넘어, 확인은 쿼리 한 번으로 하고 INSERT는 묶는다.
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    skus = [item["sku"] for item in items]
    if Product.objects.filter(org_id=organization_id, sku__in=skus).exists():
        raise DeterministicConflict("SKU_ALREADY_EXISTS")
    products = [
        Product(
            org_id=organization_id,
            sku=item["sku"],
            name=item["name"],
            default_price=item.get("default_price"),
            default_cost=item.get("default_cost"),
            safety_stock=item.get("safety_stock", 0),
        )
        for item in items
    ]
    try:
        with transaction.atomic():
            Product.objects.bulk_create(products, batch_size=500)
            StockBalance.objects.bulk_create(
                [StockBalance(org_id=organization_id, product=product, on_hand=0, reserved=0) for product in products],
                batch_size=500,
            )
    except IntegrityError as error:
        if "product_sku_normalized" in str(error):
            raise InvalidInput([{"field": "/sku", "message": SKU_CHARACTER_MESSAGE}]) from None
        if "product_org_sku_uniq" in str(error):
            raise DeterministicConflict("SKU_ALREADY_EXISTS") from None
        raise
    return products


def update_product(organization_id, product_id, changes):
    """상품명과 기본 판매가는 언제나, SKU는 이력이 없을 때만, 사용 여부는 예약이 없을 때만 바꾼다. changes는 검증을 마친 {sku?, name?, is_active?, default_price?, default_cost?, safety_stock?}다.
    안전재고(2.0 기능 3)는 언제나 바꿀 수 있다(읽기 전용 파생값이라 잔고 쓰기와 겹쳐도 정합성에 영향이 없다). 생략하면 그대로다.
    기본 판매가(1.0 기능 7)는 이미 저장된 주문 단가를 바꾸지 않는다. None으로 지울 수 있다.

    - SKU: 이력(입고, 주문 품목, 재고 이동)이 하나라도 있고 값이 다르면 400(/sku, 저장 안 함). 같은 값은 그대로 둔다.
      다른 상품이 쓰는 SKU면 저장되는 409 SKU_ALREADY_EXISTS다.
    - 사용 안 함: 잔고의 예약이 남아 있으면 저장되는 409 PRODUCT_HAS_RESERVATION이다(예약 수량을 reserved_quantity로 준다).
    """
    if "sku" in changes:
        Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    product = lock_product(organization_id, product_id)
    update_fields = []

    if "sku" in changes and changes["sku"] != product.sku:
        if has_history(product):
            raise InvalidInput([{"field": "/sku", "message": SKU_LOCKED_MESSAGE}])
        ensure_sku_free(organization_id, changes["sku"], exclude_id=product.id)
        product.sku = changes["sku"]
        update_fields.append("sku")
    if "name" in changes and changes["name"] != product.name:
        product.name = changes["name"]
        update_fields.append("name")
    if "default_price" in changes and changes["default_price"] != product.default_price:
        product.default_price = changes["default_price"]
        update_fields.append("default_price")
    if "default_cost" in changes and changes["default_cost"] != product.default_cost:
        product.default_cost = changes["default_cost"]
        update_fields.append("default_cost")
    if "safety_stock" in changes and changes["safety_stock"] != product.safety_stock:
        product.safety_stock = changes["safety_stock"]
        update_fields.append("safety_stock")
    if "is_active" in changes and changes["is_active"] != product.is_active:
        if not changes["is_active"]:
            balance = StockBalance.objects.select_for_update().filter(org_id=organization_id, product_id=product.id).first()
            if balance is None:
                raise StorageIntegrityError(f"stock_balance_missing org={organization_id} product={product.id}")
            if balance.reserved > 0:
                raise DeterministicConflict("PRODUCT_HAS_RESERVATION", extra={"reserved_quantity": balance.reserved})
        product.is_active = changes["is_active"]
        update_fields.append("is_active")

    if update_fields:
        _save_checked(product, update_fields=update_fields)
    return product


def delete_product(organization_id, product_id):
    """이력이 하나도 없는 상품과 그 잔고 행을 지운다. 이력이 있거나 잔고에 수량이 있으면 저장되는 409 PRODUCT_HAS_HISTORY다.

    돌려주는 값은 지운 상품의 (id, sku)다. 현재 조직에 없으면(다른 조직, 이미 지운 상품 포함) 404다.
    """
    # FOR UPDATE: 이 상품을 가리키는 입고, 주문 품목, 원장 삽입이 커밋 전이면 그것이 끝날 때까지 기다리고, 삭제가 먼저 잠그면 삽입이 기다린다.
    product = lock_product(organization_id, product_id, no_key=False)
    balance = StockBalance.objects.select_for_update().filter(org_id=organization_id, product_id=product.id).first()
    if has_history(product) or (balance is not None and (balance.on_hand != 0 or balance.reserved != 0)):
        raise DeterministicConflict("PRODUCT_HAS_HISTORY")
    deleted = (product.id, product.sku)
    StockBalance.objects.filter(org_id=organization_id, product_id=product.id).delete()
    product.delete()
    return deleted


def ensure_products_active(organization_id, product_ids):
    """확정할 주문의 상품이 모두 사용 중인지 확인한다. 사용 안 함이 하나라도 있으면 저장되는 409 PRODUCT_INACTIVE다.

    상품 행을 id 오름차순 한 쿼리로 FOR NO KEY UPDATE 잠근 채 읽으므로, 같은 상품을 사용 안 함으로 바꾸는 요청과 동시에 와도
    한쪽이 끝난 뒤에 다른 쪽이 본다. 사용 안 함 상품의 SKU는 SKU 오름차순으로 products에 담아 응답한다.
    """
    rows = list(
        Product.objects.select_for_update(no_key=True)
        .filter(org_id=organization_id, id__in=set(product_ids))
        .order_by("id")
    )
    inactive = sorted((product for product in rows if not product.is_active), key=lambda product: product.sku)
    if inactive:
        raise DeterministicConflict(
            "PRODUCT_INACTIVE",
            extra={"products": [{"id": str(product.id), "sku": product.sku} for product in inactive]},
        )
