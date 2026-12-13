from django.urls import include, path

from config import health

urlpatterns = [
    path("api/v1/auth/", include("organizations.urls")),
    # 조직 범위 업무 API. 앱마다 urls.py를 두고 여기에 붙인다(입고 등 쓰기 경로도 같은 방식으로 더한다).
    path("api/v1/organizations/<org_id>/", include("catalog.urls")),
    path("api/v1/organizations/<org_id>/", include("customers.urls")),
    path("api/v1/organizations/<org_id>/", include("members.urls")),
    path("api/v1/organizations/<org_id>/", include("inventory.urls")),
    path("api/v1/organizations/<org_id>/", include("sales.urls")),
    path("api/v1/organizations/<org_id>/", include("purchasing.urls")),
    path("api/v1/organizations/<org_id>/", include("dashboard.urls")),
    path("api/v1/health/live/", health.live),
    path("api/v1/health/ready/", health.ready),
]

handler400 = "config.problems.bad_request"
handler404 = "config.problems.not_found"
handler500 = "config.problems.server_error"
