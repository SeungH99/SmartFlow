from django.urls import path

from customers import views

urlpatterns = [
    path("customers/", views.CustomerList.as_view()),
    # 가져오기 경로는 거래처 id 경로보다 앞에 둔다(import가 customer_id로 읽히지 않게).
    path("customers/import/", views.CustomerImport.as_view()),
    path("customers/import/template/", views.CustomerImportTemplate.as_view()),
    path("customers/<str:customer_id>/", views.CustomerDetail.as_view()),
]
