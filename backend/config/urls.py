from django.urls import include, path

from config import health

urlpatterns = [
    path("api/v1/auth/", include("organizations.urls")),
    path("api/v1/health/live/", health.live),
    path("api/v1/health/ready/", health.ready),
]

handler400 = "config.problems.bad_request"
handler404 = "config.problems.not_found"
handler500 = "config.problems.server_error"
