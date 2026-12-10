from django.urls import path

from catalog import views

urlpatterns = [
    path("products/", views.ProductList.as_view()),
    path("products/<str:product_id>/", views.ProductDetail.as_view()),
]
