from django.contrib import auth
from django.middleware.csrf import get_token
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from config.problems import problem_response
from organizations.models import Membership
from organizations.serializers import LoginSerializer


def organization_projection(user):
    memberships = (
        Membership.objects.filter(user=user, is_active=True)
        .order_by("org_id")
        .values_list("org_id", "org__name", "role")
    )
    # user_id는 User.id(bigint)를 문자열로 직렬화한다(R1).
    # user.display_name은 이름이 있으면 get_full_name(), 비어 있으면 username이다(ActorSerializer와 같은 규칙, R8).
    return {
        "user_id": str(user.id),
        "user": {"display_name": user.get_full_name() or user.username},
        "organizations": [{"id": org_id, "name": name, "role": role} for org_id, name, role in memberships],
    }


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def csrf(request):
    return Response({"csrf_token": get_token(request)})


# DRF's session authenticator checks CSRF only for authenticated users.
@method_decorator(csrf_protect, name="dispatch")
class Login(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = auth.authenticate(request, **serializer.validated_data)
        if user is None:
            return problem_response(request, "AUTH_REQUIRED")

        organizations = organization_projection(user)
        previous_session_key = request.session.session_key
        auth.login(request, user)
        if previous_session_key and request.session.session_key == previous_session_key:
            request.session.cycle_key()
        return Response(organizations)


@api_view(["GET"])
def session(request):
    return Response(organization_projection(request.user))


@api_view(["POST"])
def logout(request):
    auth.logout(request)
    return Response(status=204)
