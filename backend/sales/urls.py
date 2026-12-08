from django.urls import path

from sales import views

urlpatterns = [
    path("orders/", views.OrderList.as_view()),
    # R25: T6의 orders/ship-batch/는 아래 orders/<order_id>/보다 앞에 등록해야 한다(뒤에 두면 order_id로 해석된다).
    path("orders/<order_id>/", views.OrderDetail.as_view()),
    path("orders/<order_id>/confirm/", views.OrderConfirm.as_view()),
    path("orders/<order_id>/ship/", views.OrderShip.as_view()),
]
