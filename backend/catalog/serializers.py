from rest_framework import serializers

from config.serializer_fields import UtcDateTimeField


class ProductSerializer(serializers.Serializer):
    """상품 투영: 상품 목록과 재고 잔고, 재고 원장이 같은 모양을 쓴다."""

    id = serializers.UUIDField(read_only=True)
    sku = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)


class ProductRowSerializer(serializers.Serializer):
    """상품 화면(ERP-S10)의 행: 목록, 등록과 수정의 응답이 같은 모양이다. has_history는 뷰가 annotate_has_history로 더한다."""

    id = serializers.UUIDField(read_only=True)
    sku = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)
    is_active = serializers.BooleanField(read_only=True)
    # 1.0 기능 7: 기본 판매가(정수 원, 없으면 null).
    default_price = serializers.IntegerField(read_only=True, allow_null=True)
    # 기본 매입가(정수 원, 없으면 null). 입고에서 매입 단가를 생략하면 이 값을 쓴다.
    default_cost = serializers.IntegerField(read_only=True, allow_null=True)
    # 2.0 기능 3: 안전재고(개). 0이면 재고 부족 알림을 쓰지 않는다.
    safety_stock = serializers.IntegerField(read_only=True)
    # 입고, 주문 품목, 재고 이동 중 하나라도 있으면 true: SKU가 잠기고 삭제할 수 없다.
    has_history = serializers.BooleanField(read_only=True)
    created_at = UtcDateTimeField(read_only=True)
