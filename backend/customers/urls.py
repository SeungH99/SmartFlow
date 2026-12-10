from django.urls import path

from customers import views

urlpatterns = [
    path("customers/", views.CustomerList.as_view()),
    path("customers/<str:customer_id>/", views.CustomerDetail.as_view()),
]
