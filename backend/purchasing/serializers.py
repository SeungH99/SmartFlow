from django.db.models import Count, F, OuterRef, Prefetch, Q, Subquery, Sum
from django.db.models.functions import Coalesce
from rest_framework import serializers

from catalog.serializers import ProductSerializer
from config.money import line_amount
from config.serializer_fields import UtcDateTimeField
from inventory.models import Receipt
from inventory.serializers import ActorSerializer
from purchasing.models import PurchaseOrder, PurchaseOrderLine


class SupplierRowSerializer(serializers.Serializer):
    """공급처 화면(ERP-S14)의 행: 목록, 등록과 수정의 응답이 같은 모양이다."""

    id = serializers.UUIDField(read_only=True)
    name = serializers.CharField(read_only=True)
    contact_name = serializers.CharField(read_only=True)
    contact_memo = serializers.CharField(read_only=True)
    is_active = serializers.BooleanField(read_only=True)
    created_at = UtcDateTimeField(read_only=True)


class SupplierRefSerializer(serializers.Serializer):
    """발주 목록과 상세에 넣는 공급처 요약. is_active로 이미 붙은 사용 안 함 공급처를 알아본다."""

    id = serializers.UUIDField(read_only=True)
    name = serializers.CharField(read_only=True)
    is_active = serializers.BooleanField(read_only=True)


def annotate_po_summary(queryset):
    """목록용 요약(line_count, received_line_count, total_amount)을 상관 서브쿼리로 붙인다.

    품목 수나 페이지 크기와 무관하게 쿼리 수가 일정하다. received_line_count는 입고가 다 찬 품목 수(received_quantity = quantity)이고
    total_amount는 Σ 수량 x 단가(정수 원)다. 모두 서버 계산이다.
    """
    lines = PurchaseOrderLine.objects.filter(purchase_order=OuterRef("pk")).order_by().values("purchase_order")
    return queryset.annotate(
        line_count=Coalesce(Subquery(lines.annotate(total=Count("id")).values("total")), 0),
        received_line_count=Coalesce(
            Subquery(
                lines.annotate(total=Count("id", filter=Q(received_quantity=F("quantity")))).values("total")
            ),
            0,
        ),
        total_amount=Coalesce(Subquery(lines.annotate(total=Sum(F("quantity") * F("unit_cost"))).values("total")), 0),
    )


def po_detail_queryset(queryset=None):
    """PurchaseOrderDetailSerializer가 쿼리 없이 직렬화하도록 품목(position, id 순)과 상품, 공급처, 행위자를 한 번에 미리 읽는다."""
    if queryset is None:
        queryset = PurchaseOrder.objects.all()
    return queryset.select_related(
        "supplier", "created_by_user", "ordered_by_user", "cancelled_by_user", "closed_by_user"
    ).prefetch_related(
        Prefetch("lines", queryset=PurchaseOrderLine.objects.select_related("product").order_by("position", "id")),
        # 연결된 입고(2.0 I-7): 품목마다 그 품목을 채운 입고를 한 쿼리로 읽는다(품목 수와 무관).
        Prefetch(
            "lines__receipts",
            queryset=Receipt.objects.select_related("received_by_user").order_by("received_at", "id"),
        ),
    )


def po_detail_body(organization_id, purchase_order_id):
    """쓰기 명령이 응답과 멱등 저장 본문으로 쓸 발주 상세를 다시 읽어 직렬화한다. 같은 트랜잭션 안에서 불러야 한다."""
    purchase_order = po_detail_queryset(PurchaseOrder.objects.filter(org_id=organization_id)).get(id=purchase_order_id)
    return PurchaseOrderDetailSerializer(purchase_order).data


class PurchaseOrderListSerializer(serializers.Serializer):
    """GET purchase-orders/의 한 행. 입력은 annotate_po_summary를 거치고 select_related("supplier")로 읽은 PurchaseOrder다."""

    id = serializers.UUIDField(read_only=True)
    po_no = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    supplier = SupplierRefSerializer(read_only=True)
    total_amount = serializers.IntegerField(read_only=True)
    # 입고 진행: 입고가 다 찬 품목 수 / 전체 품목 수(예 "3/5 품목 입고"). 둘 다 서버 값이다.
    line_count = serializers.IntegerField(read_only=True)
    received_line_count = serializers.IntegerField(read_only=True)
    updated_at = UtcDateTimeField(read_only=True)


class PurchaseOrderLineSerializer(serializers.Serializer):
    id = serializers.UUIDField(read_only=True)
    product = ProductSerializer(read_only=True)
    quantity = serializers.IntegerField(read_only=True)
    # 발주 단가(정수 원)와 서버가 계산한 품목 금액(수량 x 단가).
    unit_cost = serializers.IntegerField(read_only=True)
    line_amount = serializers.SerializerMethodField()
    # 입고 누계(연결 입고 I-7이 올린다)와 서버가 계산한 잔량(수량 - 입고 누계).
    received_quantity = serializers.IntegerField(read_only=True)
    remaining_quantity = serializers.SerializerMethodField()

    def get_line_amount(self, line):
        return line_amount(line.quantity, line.unit_cost)

    def get_remaining_quantity(self, line):
        return line.quantity - line.received_quantity


class PurchaseOrderDetailSerializer(serializers.Serializer):
    """발주 상세. GET purchase-orders/{id}/와 쓰기 응답(생성, 수정, 확정, 취소, 잔량 종료)이 같은 모양을 쓴다.

    입력은 po_detail_queryset으로 읽은 PurchaseOrder다. position은 응답에 넣지 않는다.
    """

    id = serializers.UUIDField(read_only=True)
    po_no = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    version = serializers.IntegerField(read_only=True)
    supplier = SupplierRefSerializer(read_only=True)
    note = serializers.CharField(read_only=True, allow_null=True)
    lines = PurchaseOrderLineSerializer(many=True, read_only=True)
    # 서버가 계산한 합계(Σ 수량 x 단가). 품목이 하나도 없는 발주는 없으므로 항상 값이 있다.
    total_amount = serializers.SerializerMethodField()
    created_at = UtcDateTimeField(read_only=True)
    created_by = ActorSerializer(source="created_by_user", read_only=True)
    updated_at = UtcDateTimeField(read_only=True)
    # 확정, 취소, 잔량 종료의 시각과 행위자(해당 상태가 아니면 null). 취소와 종결의 사유 메모는 선택이다.
    ordered_at = UtcDateTimeField(read_only=True)
    ordered_by = ActorSerializer(source="ordered_by_user", read_only=True, allow_null=True)
    cancelled_at = UtcDateTimeField(read_only=True)
    cancelled_by = ActorSerializer(source="cancelled_by_user", read_only=True, allow_null=True)
    cancel_note = serializers.CharField(read_only=True, allow_null=True)
    closed_at = UtcDateTimeField(read_only=True)
    closed_by = ActorSerializer(source="closed_by_user", read_only=True, allow_null=True)
    close_note = serializers.CharField(read_only=True, allow_null=True)
    # 연결된 입고(DR-1 4층, 2.0 I-7): 이 발주의 품목에 연결된 입고를 최근 순으로 담는다. 입고 단가가 발주 단가와 다르면 unit_cost_difference가 그 차이(정보용, 1-E)다.
    receipts = serializers.SerializerMethodField()
    # 이력(DR-1 5층): 작성, 확정, 입고, 취소, 잔량 종료를 시각 오름차순으로 담는다. 입고 행은 receipt(id, receipt_no, sku, quantity)를 더 담는다. 승인(I-8)은 그때 더한다.
    history = serializers.SerializerMethodField()

    def get_total_amount(self, purchase_order):
        return sum(line_amount(line.quantity, line.unit_cost) for line in purchase_order.lines.all())

    def linked_receipts(self, purchase_order):
        """(입고, 그 입고가 채운 품목)을 최근 순으로 돌려준다. po_detail_queryset이 미리 읽은 값을 쓴다."""
        pairs = [(receipt, line) for line in purchase_order.lines.all() for receipt in line.receipts.all()]
        pairs.sort(key=lambda pair: (pair[0].received_at, pair[0].id), reverse=True)
        return pairs

    def get_receipts(self, purchase_order):
        field = UtcDateTimeField()
        return [
            {
                "id": str(receipt.id),
                "receipt_no": receipt.receipt_no,
                "received_at": field.to_representation(receipt.received_at),
                "received_by": ActorSerializer(receipt.received_by_user).data,
                "product": ProductSerializer(line.product).data,
                "quantity": receipt.quantity,
                "unit_cost": receipt.unit_cost,
                "unit_cost_difference": receipt.unit_cost - line.unit_cost,
            }
            for receipt, line in self.linked_receipts(purchase_order)
        ]

    def get_history(self, purchase_order):
        actor = ActorSerializer
        events = [
            {"kind": "CREATED", "at": purchase_order.created_at, "by": purchase_order.created_by_user, "note": None}
        ]
        if purchase_order.ordered_at is not None:
            events.append(
                {"kind": "ORDERED", "at": purchase_order.ordered_at, "by": purchase_order.ordered_by_user, "note": None}
            )
        if purchase_order.cancelled_at is not None:
            events.append(
                {
                    "kind": "CANCELLED",
                    "at": purchase_order.cancelled_at,
                    "by": purchase_order.cancelled_by_user,
                    "note": purchase_order.cancel_note,
                }
            )
        if purchase_order.closed_at is not None:
            events.append(
                {
                    "kind": "CLOSED",
                    "at": purchase_order.closed_at,
                    "by": purchase_order.closed_by_user,
                    "note": purchase_order.close_note,
                }
            )
        for receipt, line in self.linked_receipts(purchase_order):
            events.append(
                {
                    "kind": "RECEIVED",
                    "at": receipt.received_at,
                    "by": receipt.received_by_user,
                    "note": None,
                    "receipt": {
                        "id": str(receipt.id),
                        "receipt_no": receipt.receipt_no,
                        "sku": line.product.sku,
                        "quantity": receipt.quantity,
                    },
                }
            )
        # 시각 오름차순이고 같은 시각이면 위에서 더한 순서를 지킨다(sort는 안정적이다).
        events.sort(key=lambda event: event["at"])
        field = UtcDateTimeField()
        return [
            {
                "kind": event["kind"],
                "at": field.to_representation(event["at"]),
                "by": actor(event["by"]).data,
                "note": event["note"],
                **({"receipt": event["receipt"]} if "receipt" in event else {}),
            }
            for event in events
        ]
