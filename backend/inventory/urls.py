from django.urls import path

from inventory import views

urlpatterns = [
    path("stock-balances/", views.StockBalanceList.as_view()),
    path("stock-balances/<str:product_id>/adjust/", views.StockAdjust.as_view()),
    path("stock-movements/", views.StockMovementList.as_view()),
    path("receipts/", views.ReceiptCreate.as_view()),
]
