from rest_framework import serializers

from catalog.serializers import ProductSerializer
from config.money import line_amount
from config.serializer_fields import UtcDateTimeField
from inventory.models import MovementType


class StockBalanceSerializer(serializers.Serializer):
    product = ProductSerializer(read_only=True)
    on_hand = serializers.IntegerField(read_only=True)
    reserved = serializers.IntegerField(read_only=True)
    available = serializers.SerializerMethodField()
    updated_at = UtcDateTimeField(read_only=True)
    # 사용 안 함 상품도 담는 읽기(include_inactive)에서 행이 어느 쪽인지 알리는 값이다.
    is_active = serializers.BooleanField(source="product.is_active", read_only=True)
    # 1.0 기능 7: SKU 선택 모달이 주문 초안의 단가를 채우는 기본 판매가(없으면 null).
    default_price = serializers.IntegerField(source="product.default_price", read_only=True, allow_null=True)
    # 입고 화면이 SKU를 고르면 매입 단가를 채우는 기본 매입가(없으면 null).
    default_cost = serializers.IntegerField(source="product.default_cost", read_only=True, allow_null=True)
    # 2.0 기능 3: 안전재고(0이면 알림 없음)와 서버가 계산한 부족 여부. 화면은 이 값을 다시 계산하지 않는다.
    safety_stock = serializers.IntegerField(source="product.safety_stock", read_only=True)
    is_low_stock = serializers.SerializerMethodField()

    def get_available(self, balance):
        return balance.on_hand - balance.reserved

    def get_is_low_stock(self, balance):
        """판매 가능이 안전재고보다 작은 사용 중 상품(3-A: 같으면 부족이 아니다). 안전재고 0은 사용 안 함이라 판매 가능이 0 이상이면 절대 참이 아니다."""
        product = balance.product
        return product.is_active and balance.on_hand - balance.reserved < product.safety_stock


class ActorSerializer(serializers.Serializer):
    """원장 행위자. 사용자 ID는 R1에 따라 문자열이고, 표시 이름은 R8을 따른다."""

    user_id = serializers.SerializerMethodField()
    display_name = serializers.SerializerMethodField()

    def get_user_id(self, user):
        return str(user.id)

    def get_display_name(self, user):
        return user.get_full_name() or user.username


class StockMovementSerializer(serializers.Serializer):
    id = serializers.UUIDField(read_only=True)
    product = ProductSerializer(read_only=True)
    type = serializers.CharField(read_only=True)
    on_hand_delta = serializers.IntegerField(read_only=True)
    reserved_delta = serializers.IntegerField(read_only=True)
    actor = ActorSerializer(source="actor_user", read_only=True)
    occurred_at = UtcDateTimeField(read_only=True)
    source = serializers.SerializerMethodField()

    def get_source(self, movement):
        if movement.type == MovementType.RECEIPT:
            # 뷰가 receipt를 select_related로 읽어 오므로 행마다 쿼리가 늘지 않는다.
            return {
                "type": "RECEIPT",
                "receipt_id": str(movement.receipt_id),
                "receipt_no": movement.receipt.receipt_no,
            }
        if movement.order_line_id is not None:
            # 뷰가 order_line__order를 select_related로 읽어 오므로 행마다 쿼리가 늘지 않는다.
            line = movement.order_line
            source = {
                "type": "SALES_ORDER",
                "order_id": str(line.order_id),
                "order_line_id": str(movement.order_line_id),
                "order_no": line.order.order_no,
            }
            if movement.type == MovementType.RETURN:
                # 2.0 기능 7: 반품 행은 반품 건 번호를 더한다(뷰가 return_record를 select_related로 읽는다). 다른 유형의 본문은 바뀌지 않는다.
                source["return_id"] = str(movement.return_record_id)
                source["return_no"] = movement.return_record.return_no
            return source
        if movement.type == MovementType.ADJUST:
            # 조정은 출처 문서가 없고 사유와 메모가 출처를 대신한다(stock_movement_adjust_detail이 사유를 보장한다).
            return {"type": "ADJUST", "reason": movement.adjust_reason, "note": movement.adjust_note}
        # 원장 CHECK가 RECEIPT는 receipt, ADJUST는 사유, 그 밖은 order_line을 요구하므로 여기에 오지 않는다.
        return None


class ReceiptSerializer(serializers.Serializer):
    """POST receipts/의 201 본문. 입력은 inventory.services.ReceiveResult다."""

    id = serializers.UUIDField(source="receipt.id", read_only=True)
    receipt_no = serializers.CharField(source="receipt.receipt_no", read_only=True)
    product = ProductSerializer(read_only=True)
    quantity = serializers.IntegerField(source="receipt.quantity", read_only=True)
    # 1.0 기능 7: 매입 단가(정수 원)와 서버가 계산한 금액(수량 x 매입 단가).
    unit_cost = serializers.IntegerField(source="receipt.unit_cost", read_only=True, allow_null=True)
    amount = serializers.SerializerMethodField()
    balance = serializers.SerializerMethodField()
    movement_id = serializers.UUIDField(source="movement.id", read_only=True)
    created_at = UtcDateTimeField(source="receipt.received_at", read_only=True)

    def get_amount(self, result):
        return line_amount(result.receipt.quantity, result.receipt.unit_cost)

    def to_representation(self, result):
        data = super().to_representation(result)
        if result.purchase_order_line is not None:
            # 2.0 I-7: 발주 연결 입고의 응답에만 발주 쪽 결과(서버 값)를 더한다. 발주 없는 입고의 본문은 바뀌지 않는다.
            purchase_order, line = result.purchase_order, result.purchase_order_line
            data["purchase_order"] = {
                "id": str(purchase_order.id),
                "po_no": purchase_order.po_no,
                "status": purchase_order.status,
                "version": purchase_order.version,
                "line": {
                    "id": str(line.id),
                    "quantity": line.quantity,
                    "received_quantity": line.received_quantity,
                    "remaining_quantity": line.quantity - line.received_quantity,
                },
            }
        return data

    def get_balance(self, result):
        balance = result.balance
        return {
            "on_hand": balance.on_hand,
            "reserved": balance.reserved,
            "available": balance.on_hand - balance.reserved,
        }


class StockAdjustSerializer(serializers.Serializer):
    """POST stock-balances/{product_id}/adjust/의 200 본문. 입력은 inventory.services.AdjustResult다."""

    product = ProductSerializer(read_only=True)
    reason = serializers.CharField(source="movement.adjust_reason", read_only=True)
    note = serializers.CharField(source="movement.adjust_note", read_only=True, allow_null=True)
    delta = serializers.IntegerField(source="movement.on_hand_delta", read_only=True)
    balance = serializers.SerializerMethodField()
    movement_id = serializers.UUIDField(source="movement.id", read_only=True)
    created_at = UtcDateTimeField(source="movement.occurred_at", read_only=True)

    def get_balance(self, result):
        balance = result.balance
        return {
            "on_hand": balance.on_hand,
            "reserved": balance.reserved,
            "available": balance.on_hand - balance.reserved,
        }
