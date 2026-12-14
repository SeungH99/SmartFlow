from django.urls import path

from inventory import views

urlpatterns = [
    path("stock-balances/", views.StockBalanceList.as_view()),
    # export/는 아래 <product_id>/adjust/와 겹치지 않지만(경로 단계 수가 다르다) 목록 옆에 둔다.
    path("stock-balances/export/", views.StockBalanceExport.as_view()),
    path("stock-balances/<str:product_id>/adjust/", views.StockAdjust.as_view()),
    path("stock-movements/", views.StockMovementList.as_view()),
    path("receipts/", views.ReceiptCreate.as_view()),
]
