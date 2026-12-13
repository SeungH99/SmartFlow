from django.urls import path

from catalog import views

urlpatterns = [
    path("products/", views.ProductList.as_view()),
    # 가져오기 경로는 상품 id 경로보다 앞에 둔다(import가 product_id로 읽히지 않게).
    path("products/import/", views.ProductImport.as_view()),
    path("products/import/template/", views.ProductImportTemplate.as_view()),
    path("products/<str:product_id>/", views.ProductDetail.as_view()),
]
