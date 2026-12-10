from rest_framework.response import Response
from rest_framework.views import APIView

from config.api_exceptions import InvalidInput
from dashboard import services
from organizations.access import ANY_ROLE, OrganizationScopedMixin


def read_period(params):
    """쿼리 period를 읽는다. 없으면 30이고 30과 90만 받는다(그 밖의 값, 빈 값, 공백이 낀 값은 400)."""
    raw = params.get("period")
    if raw is None:
        return 30
    if raw in ("30", "90"):
        return int(raw)
    raise InvalidInput([{"field": "/period", "message": "30 또는 90 중 하나를 입력하세요."}])


class DashboardView(OrganizationScopedMixin, APIView):
    """GET dashboard/?period=30|90. 역할별 영역과 분석을 한 스냅숏으로 준다(1.0 계획 Eng Review E4, 9-4).

    모든 역할이 읽을 수 있고, 금액은 ADMIN과 SALES에게만 간다(WAREHOUSE의 응답에는 금액 키가 없다).
    """

    allowed_roles = ANY_ROLE

    def get(self, request, org_id):
        period = read_period(request.query_params)
        body = services.build_dashboard(self.organization_id, self.membership.role, period, request.request_id)
        return Response(body)
