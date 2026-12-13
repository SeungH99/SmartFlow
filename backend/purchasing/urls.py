from django.urls import path

from purchasing import views

urlpatterns = [
    path("suppliers/", views.SupplierList.as_view()),
    path("suppliers/<str:supplier_id>/", views.SupplierDetail.as_view()),
    path("purchase-orders/", views.PurchaseOrderList.as_view()),
    path("purchase-orders/<po_id>/", views.PurchaseOrderDetail.as_view()),
    path("purchase-orders/<po_id>/submit/", views.PurchaseOrderSubmit.as_view()),
    path("purchase-orders/<po_id>/cancel/", views.PurchaseOrderCancel.as_view()),
    path("purchase-orders/<po_id>/close/", views.PurchaseOrderClose.as_view()),
]
