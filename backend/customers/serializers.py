from rest_framework import serializers

from config.serializer_fields import UtcDateTimeField


class CustomerRowSerializer(serializers.Serializer):
    """거래처 화면(ERP-S11)의 행: 목록, 등록과 수정의 응답이 같은 모양이다."""

    id = serializers.UUIDField(read_only=True)
    name = serializers.CharField(read_only=True)
    contact_name = serializers.CharField(read_only=True)
    contact_memo = serializers.CharField(read_only=True)
    is_active = serializers.BooleanField(read_only=True)
    created_at = UtcDateTimeField(read_only=True)


class CustomerRefSerializer(serializers.Serializer):
    """주문 목록과 상세에 넣는 거래처 요약. is_active로 이미 붙은 사용 안 함 거래처를 알아본다."""

    id = serializers.UUIDField(read_only=True)
    name = serializers.CharField(read_only=True)
    is_active = serializers.BooleanField(read_only=True)
