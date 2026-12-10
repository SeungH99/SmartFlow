"""조직 범위 API 뷰의 공통 접근 장치.

사용법:

    class ProductList(OrganizationScopedMixin, ListAPIView):
        allowed_roles = ANY_ROLE

뷰가 쓸 값은 self.organization_id(UUID)와 self.membership(활성 Membership)이다.
URL 경로의 인자 이름은 org_id여야 한다.

같은 경로에 읽기와 쓰기가 함께 있으면 메서드별 역할(R26)을 선택 속성 method_roles로 선언한다.

    class OrderList(OrganizationScopedMixin, ListAPIView):
        allowed_roles = ANY_ROLE
        method_roles = {"GET": ANY_ROLE, "POST": (Role.ADMIN, Role.SALES)}

method_roles에 있는 메서드는 그 역할로, 없는 메서드는 allowed_roles로 판정한다(통과하면 DRF가 405를 낸다).
method_roles를 선언하지 않은 뷰는 allowed_roles만 쓴다.
"""

import uuid

from django.core.exceptions import ImproperlyConfigured
from rest_framework.exceptions import NotFound
from rest_framework.permissions import BasePermission, IsAuthenticated

from config.api_exceptions import MembershipInactive
from organizations.models import Membership, Role

ANY_ROLE = tuple(Role.values)


def parse_org_id(value):
    """경로의 org_id를 UUID로 바꾼다. UUID 형식이 아니면 None."""
    if isinstance(value, uuid.UUID):
        return value
    try:
        parsed = uuid.UUID(str(value))
    except ValueError:
        return None
    # 하이픈 있는 표준 형식만 받는다(중괄호, urn:, 하이픈 없는 형식 제외).
    return parsed if str(parsed) == str(value).lower() else None


class OrganizationAccess(BasePermission):
    """경로의 org_id에 대한 활성 멤버십과 뷰가 선언한 역할을 확인한다.

    조직이 없거나, UUID가 아니거나, 멤버십이 없으면 모두 같은 404 NOT_FOUND다. 멤버십이 비활성이면 403 MEMBERSHIP_INACTIVE다.
    같은 조직에서 역할이 부족하면 403 ROLE_REQUIRED다. 로그인 전은 앞선 IsAuthenticated가
    403 AUTH_REQUIRED로 막는다.
    """

    def has_permission(self, request, view):
        allowed_roles = getattr(view, "allowed_roles", None)
        method_roles = getattr(view, "method_roles", None) or {}
        # method_roles의 항목이 있으면 그 메서드의 역할을, 없으면 allowed_roles를 쓴다.
        roles = method_roles.get(request.method, allowed_roles)
        if not roles:
            # 역할 선언을 빠뜨린 뷰는 열어 두지 않고 설정 오류로 드러낸다.
            raise ImproperlyConfigured(f"{type(view).__name__}에 allowed_roles를 선언해야 합니다.")

        org_id = parse_org_id(view.kwargs.get("org_id"))
        membership = None
        if org_id is not None:
            membership = Membership.objects.filter(org_id=org_id, user=request.user).first()
        if membership is None:
            raise NotFound()
        if not membership.is_active:
            # 비활성은 이 조직의 소속만 끈다(D4). 본인이 한때 속했던 조직이라 존재를 알려도 되므로 404가 아니라 403이다.
            raise MembershipInactive()

        view.organization_id = org_id
        view.membership = membership
        return membership.role in roles


class OrganizationScopedMixin:
    """DRF 뷰에 섞어 쓴다. allowed_roles는 뷰마다 선언하고, 메서드별로 다르면 method_roles를 더한다."""

    permission_classes = [IsAuthenticated, OrganizationAccess]
    allowed_roles = ()
    method_roles = None
    organization_id = None
    membership = None
