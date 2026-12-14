from django.urls import path

from sales import views

urlpatterns = [
    path("orders/", views.OrderList.as_view()),
    # R29: orders/ship-batch/는 아래 orders/<order_id>/보다 앞에 등록해야 한다. 뒤에 두면 "ship-batch"가 주문 ID로
    # 해석되어 GET이 주문 상세 404로 가고 POST도 405가 된다(tests/test_order_ship_batch.py가 순서를 확인한다).
    path("orders/ship-batch/", views.OrderShipBatch.as_view()),
    # 내보내기도 같은 이유로 orders/<order_id>/보다 앞에 둔다(2.0 I-10).
    path("orders/export/", views.OrderExport.as_view()),
    path("orders/<order_id>/", views.OrderDetail.as_view()),
    path("orders/<order_id>/confirm/", views.OrderConfirm.as_view()),
    path("orders/<order_id>/cancel/", views.OrderCancel.as_view()),
    path("orders/<order_id>/ship/", views.OrderShip.as_view()),
    path("orders/<order_id>/close-remaining/", views.OrderCloseRemaining.as_view()),
    path("orders/<order_id>/return/", views.OrderReturnCreate.as_view()),
]
