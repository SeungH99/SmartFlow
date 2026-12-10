from django.urls import path

from organizations import views

urlpatterns = [
    path("csrf/", views.csrf),
    path("login/", views.Login.as_view()),
    path("session/", views.session),
    path("logout/", views.logout),
    path("password/", views.change_password),
]
