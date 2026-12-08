from rest_framework import serializers


class ProductSerializer(serializers.Serializer):
    """상품 투영: 상품 목록과 재고 잔고, 재고 원장이 같은 모양을 쓴다."""

    id = serializers.UUIDField(read_only=True)
    sku = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)
