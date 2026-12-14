from django.db.models import Count, OuterRef, Prefetch, Subquery, Sum
from django.db.models.functions import Coalesce
from rest_framework import serializers

from catalog.serializers import ProductSerializer
from config.money import line_amount
from config.serializer_fields import UtcDateTimeField
from customers.serializers import CustomerRefSerializer
from inventory.serializers import ActorSerializer
from sales.models import OrderLine, OrderReturn, OrderReturnLine, SalesOrder, Shipment, ShipmentLine


def annotate_order_summary(queryset):
    """목록용 요약(line_count, first_product_name, total_quantity)을 상관 서브쿼리로 붙인다.

    품목 수나 페이지 크기와 무관하게 쿼리 수가 일정하다. first_product_name은 position이 가장 작은
    품목(같으면 품목 id 순)의 상품명이다(사용자 결정 2026-12-08: 입력한 순서).
    """
    lines = OrderLine.objects.filter(order=OuterRef("pk"))
    per_order = lines.order_by().values("order")
    return queryset.annotate(
        line_count=Coalesce(Subquery(per_order.annotate(total=Count("id")).values("total")), 0),
        total_quantity=Coalesce(Subquery(per_order.annotate(total=Sum("quantity")).values("total")), 0),
        first_product_name=Subquery(lines.order_by("position", "id").values("product__name")[:1]),
    )


def order_detail_queryset(queryset=None):
    """OrderDetailSerializer가 쿼리 없이 직렬화하도록 품목(position, id 순)과 상품을 한 번에 미리 읽는다.

    쓰기 응답도 주문을 이 queryset으로 다시 읽어 같은 직렬화기에 넘긴다.
    """
    if queryset is None:
        queryset = SalesOrder.objects.all()
    # 출고 건과 그 품목도 미리 읽는다(쿼리 2개 추가, 출고 건 수와 무관: 2.0 계획 E2-29의 N+1 점검).
    shipment_lines = ShipmentLine.objects.select_related("order_line__product").order_by("order_line__position", "order_line_id")
    shipments = Shipment.objects.select_related("shipped_by_user").prefetch_related(
        Prefetch("lines", queryset=shipment_lines)
    ).order_by("shipped_at", "shipment_no")
    # 반품 건과 그 품목도 같다(2.0 기능 7).
    return_lines = OrderReturnLine.objects.select_related("order_line__product").order_by("order_line__position", "order_line_id")
    returns = OrderReturn.objects.select_related("created_by_user").prefetch_related(
        Prefetch("lines", queryset=return_lines)
    ).order_by("created_at", "return_no")
    return queryset.select_related("cancelled_by_user", "closed_by_user", "customer").prefetch_related(
        Prefetch("lines", queryset=OrderLine.objects.select_related("product").order_by("position", "id")),
        Prefetch("shipments", queryset=shipments),
        Prefetch("returns", queryset=returns),
    )


def order_detail_body(organization_id, order_id):
    """쓰기 명령이 응답과 멱등 저장 본문으로 쓸 주문 상세를 다시 읽어 직렬화한다.

    같은 트랜잭션 안에서 불러야 하고, 품목은 position, id 순이다.
    """
    order = order_detail_queryset(SalesOrder.objects.filter(org_id=organization_id)).get(id=order_id)
    return OrderDetailSerializer(order).data


class OrderListSerializer(serializers.Serializer):
    """GET orders/의 한 행. 입력은 annotate_order_summary를 거친 SalesOrder다."""

    id = serializers.UUIDField(read_only=True)
    order_no = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    updated_at = UtcDateTimeField(read_only=True)
    # 1.0 기능 4: 거래처는 선택 항목이라 없으면 null이다. 입력은 select_related("customer")로 읽은 SalesOrder다.
    customer = CustomerRefSerializer(read_only=True, allow_null=True)
    # 2.0 기능 5: 원본 주문번호(입력한 표기 그대로, 없으면 null).
    external_order_no = serializers.CharField(read_only=True, allow_null=True)
    line_count = serializers.IntegerField(read_only=True)
    first_product_name = serializers.CharField(read_only=True, allow_null=True)
    total_quantity = serializers.IntegerField(read_only=True)


class OrderLineSerializer(serializers.Serializer):
    id = serializers.UUIDField(read_only=True)
    product = ProductSerializer(read_only=True)
    quantity = serializers.IntegerField(read_only=True)
    # 2.0 기능 6: 지금까지 출고한 수량(0 이상, 수량 이하). 잔량은 quantity - shipped_quantity이고 화면이 계산한다.
    shipped_quantity = serializers.IntegerField(read_only=True)
    # 2.0 기능 7: 지금까지 반품한 수량(0 이상, 출고한 수량 이하). 반품 가능 수량은 shipped_quantity - returned_quantity이고 화면이 계산한다.
    returned_quantity = serializers.IntegerField(read_only=True)
    # 1.0 기능 7: 판매 단가(정수 원, 없으면 null)와 서버가 계산한 품목 금액(수량 x 단가, 단가가 없으면 null).
    unit_price = serializers.IntegerField(read_only=True, allow_null=True)
    line_amount = serializers.SerializerMethodField()

    def get_line_amount(self, line):
        return line_amount(line.quantity, line.unit_price)


class ShipmentLineSerializer(serializers.Serializer):
    """출고 건의 품목: 어느 주문 품목에서 몇 개를 내보냈는지. line_id는 주문 상세의 lines[].id와 같다."""

    line_id = serializers.UUIDField(source="order_line_id", read_only=True)
    product = ProductSerializer(source="order_line.product", read_only=True)
    quantity = serializers.IntegerField(read_only=True)


class ShipmentSerializer(serializers.Serializer):
    """주문 상세의 출고 건(2.0 기능 6): 번호, 시각, 출고자, 품목과 수량. 출고자는 원장 행위자와 같은 모양이다."""

    id = serializers.UUIDField(read_only=True)
    shipment_no = serializers.CharField(read_only=True)
    shipped_at = UtcDateTimeField(read_only=True)
    shipped_by = ActorSerializer(source="shipped_by_user", read_only=True)
    lines = ShipmentLineSerializer(many=True, read_only=True)


class OrderReturnLineSerializer(serializers.Serializer):
    """반품 건의 품목: 어느 주문 품목에서 몇 개를 되돌렸는지. line_id는 주문 상세의 lines[].id와 같다."""

    line_id = serializers.UUIDField(source="order_line_id", read_only=True)
    product = ProductSerializer(source="order_line.product", read_only=True)
    quantity = serializers.IntegerField(read_only=True)


class OrderReturnSerializer(serializers.Serializer):
    """주문 상세의 반품 건(2.0 기능 7): 번호, 시각, 사유, 메모, 등록자, 품목과 수량. 등록자는 원장 행위자와 같은 모양이다."""

    id = serializers.UUIDField(read_only=True)
    return_no = serializers.CharField(read_only=True)
    created_at = UtcDateTimeField(read_only=True)
    reason = serializers.CharField(read_only=True)
    note = serializers.CharField(read_only=True, allow_null=True)
    created_by = ActorSerializer(source="created_by_user", read_only=True)
    lines = OrderReturnLineSerializer(many=True, read_only=True)


class OrderDetailSerializer(serializers.Serializer):
    """주문 상세(R22). GET orders/{id}/와 쓰기 응답(생성, 수정, 확정, 출고, 잔량 취소, 반품)이 같은 모양을 쓴다.

    입력은 order_detail_queryset으로 읽은 SalesOrder다. position은 응답에 넣지 않는다.
    """

    id = serializers.UUIDField(read_only=True)
    order_no = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    version = serializers.IntegerField(read_only=True)
    customer = CustomerRefSerializer(read_only=True, allow_null=True)
    # 2.0 기능 5: 원본 주문번호. 초안에서만 바뀌고 취소된 주문에도 남는다(없으면 null).
    external_order_no = serializers.CharField(read_only=True, allow_null=True)
    lines = OrderLineSerializer(many=True, read_only=True)
    # 1.0 기능 7: 단가가 있는 품목의 금액 합계. 단가가 있는 품목이 하나도 없으면 null이다(확정된 주문은 모든 품목에 단가가 있다).
    order_total = serializers.SerializerMethodField()
    created_at = UtcDateTimeField(read_only=True)
    updated_at = UtcDateTimeField(read_only=True)
    confirmed_at = UtcDateTimeField(read_only=True)
    shipped_at = UtcDateTimeField(read_only=True)
    # 1.0 확정 취소: CANCELLED일 때만 값이 있다(없으면 null). 취소한 사람은 원장 행위자와 같은 모양이다.
    cancelled_at = UtcDateTimeField(read_only=True)
    cancelled_by = ActorSerializer(source="cancelled_by_user", read_only=True, allow_null=True)
    cancel_note = serializers.CharField(read_only=True, allow_null=True)
    # 2.0 기능 6(6-D, E2-8): 잔량 취소로 CLOSED일 때만 값이 있다(없으면 null). 종결한 사람은 취소한 사람과 같은 모양이다.
    closed_at = UtcDateTimeField(read_only=True)
    closed_by = ActorSerializer(source="closed_by_user", read_only=True, allow_null=True)
    close_note = serializers.CharField(read_only=True, allow_null=True)
    # 2.0 기능 6: 출고 건 목록(출고 시각 오름차순). 출고한 적이 없는 주문은 빈 배열이다.
    shipments = ShipmentSerializer(many=True, read_only=True)
    # 2.0 기능 7: 반품 건 목록(등록 시각 오름차순). 반품한 적이 없는 주문은 빈 배열이다.
    returns = OrderReturnSerializer(many=True, read_only=True)
    movements_url = serializers.SerializerMethodField()

    def get_order_total(self, order):
        amounts = [line_amount(line.quantity, line.unit_price) for line in order.lines.all()]
        priced = [amount for amount in amounts if amount is not None]
        return sum(priced) if priced else None

    def get_movements_url(self, order):
        # 호스트 없는 경로 문자열이다.
        return f"/api/v1/organizations/{order.org_id}/stock-movements/?order_id={order.id}"
