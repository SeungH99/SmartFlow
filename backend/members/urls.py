from django.urls import path

from members import views

urlpatterns = [
    path("members/", views.MemberList.as_view()),
    path("members/<str:user_id>/", views.MemberDetail.as_view()),
    path("members/<str:user_id>/reset-password/", views.MemberResetPassword.as_view()),
]
