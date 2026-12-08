from rest_framework import serializers

from catalog.serializers import ProductSerializer
from config.serializer_fields import UtcDateTimeField
from inventory.models import MovementType


class StockBalanceSerializer(serializers.Serializer):
    product = ProductSerializer(read_only=True)
    on_hand = serializers.IntegerField(read_only=True)
    reserved = serializers.IntegerField(read_only=True)
    available = serializers.SerializerMethodField()
    updated_at = UtcDateTimeField(read_only=True)

    def get_available(self, balance):
        return balance.on_hand - balance.reserved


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
            return {"type": "RECEIPT", "receipt_id": str(movement.receipt_id)}
        # 주문 출처(order_line_id)의 모양은 T3가 정한다. 그 전에는 이런 행이 생기지 않는다.
        return None


class ReceiptSerializer(serializers.Serializer):
    """POST receipts/의 201 본문. 입력은 inventory.services.ReceiveResult다."""

    id = serializers.UUIDField(source="receipt.id", read_only=True)
    product = ProductSerializer(read_only=True)
    quantity = serializers.IntegerField(source="receipt.quantity", read_only=True)
    balance = serializers.SerializerMethodField()
    movement_id = serializers.UUIDField(source="movement.id", read_only=True)
    created_at = UtcDateTimeField(source="receipt.received_at", read_only=True)

    def get_balance(self, result):
        balance = result.balance
        return {
            "on_hand": balance.on_hand,
            "reserved": balance.reserved,
            "available": balance.on_hand - balance.reserved,
        }
