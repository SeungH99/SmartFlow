from django.contrib import auth
from django.db import transaction
from django.middleware.csrf import get_token
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from config.api_exceptions import DemoAccountProtected, InvalidInput
from config.problems import problem_response
from organizations.demo_accounts import is_demo_username
from organizations.models import Membership, User
from organizations.passwords import new_password_error
from organizations.serializers import LoginSerializer, PasswordChangeSerializer


def organization_projection(user):
    memberships = (
        Membership.objects.filter(user=user, is_active=True)
        .order_by("org_id")
        .values_list("org_id", "org__name", "role")
    )
    # user_id는 User.id(bigint)를 문자열로 직렬화한다(R1).
    # user.display_name은 이름이 있으면 get_full_name(), 비어 있으면 username이다(ActorSerializer와 같은 규칙, R8).
    # 비활성 소속의 조직 id는 이 사용자가 한때 속했던 조직이라 알려도 된다. 화면이 「이 조직에 접근할 수 없습니다」와
    # 조직 없음(404)을 가르는 데 쓴다. must_change_password는 임시 비밀번호 사용자를 비밀번호 변경 화면으로 보내는 신호다.
    inactive = (
        Membership.objects.filter(user=user, is_active=False).order_by("org_id").values_list("org_id", flat=True)
    )
    return {
        "user_id": str(user.id),
        "user": {"display_name": user.get_full_name() or user.username},
        "must_change_password": user.must_change_password,
        "organizations": [{"id": org_id, "name": name, "role": role} for org_id, name, role in memberships],
        "inactive_organization_ids": list(inactive),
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


@api_view(["POST"])
def change_password(request):
    """현재 비밀번호를 확인하고 새 비밀번호로 바꾼다. 성공하면 must_change_password를 끄고 이 세션은 유지한다.

    임시 비밀번호 사용자가 막힌 API 중 유일하게 쓸 수 있는 쓰기다(config.middleware의 허용 목록).
    """
    # 공개 데모 계정의 비밀번호는 모두가 같이 쓴다. 방문자가 바꾸면 다음 초기화까지 모두가 못 들어간다.
    if is_demo_username(request.user.username):
        raise DemoAccountProtected()
    serializer = PasswordChangeSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    current = serializer.validated_data["current_password"]
    new = serializer.validated_data["new_password"]

    with transaction.atomic():
        # 같은 사용자의 동시 변경을 직렬화한다.
        user = User.objects.select_for_update().get(pk=request.user.pk)
        if not user.check_password(current):
            return problem_response(request, "INVALID_CURRENT_PASSWORD")
        message = new_password_error(user, current, new)
        if message:
            raise InvalidInput([{"field": "/new_password", "message": message}])
        user.set_password(new)
        user.must_change_password = False
        user.save(update_fields=["password", "must_change_password"])
    # 비밀번호가 바뀌면 세션 해시도 바뀌어 이 세션이 끊긴다. 지금 세션을 새 해시로 이어 받는다.
    auth.update_session_auth_hash(request, user)
    return Response(status=204)
