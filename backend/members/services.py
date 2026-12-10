"""구성원 관리 쓰기 서비스(1.0 기능 5). 모든 함수는 호출한 쪽이 연 트랜잭션 안에서 실행한다(run_idempotent의 work).

잠금 순서: 조직 행 -> 요청자 소속 -> 대상 소속 -> 대상 사용자. 조직 행 잠금이 같은 조직의 구성원 쓰기를 모두 직렬화한다.

조직에 활성 관리자가 0명이 되지 않는 이유(계획 5절, Eng Review 1):
  - 요청자는 자기 자신의 역할, 상태, 비밀번호를 바꿀 수 없다(CannotChangeSelf).
  - 요청자는 조직 행을 잠근 뒤 소속을 다시 읽어 지금도 활성 관리자인지 확인한다. 두 관리자가 서로를 동시에 내리려 하면
    먼저 잠근 쪽만 성공하고, 나중 쪽은 이미 관리자가 아니므로 403이다. 그래서 요청이 끝난 뒤에도 요청자 본인이 활성 관리자로 남는다.
"""

from django.db import IntegrityError, transaction
from django.db.models.functions import Lower
from rest_framework import exceptions
from rest_framework.exceptions import NotFound

from config.api_exceptions import CannotChangeSelf, DemoAccountProtected, MemberSharedAccount, MembershipInactive
from idempotency.service import DeterministicConflict
from organizations.demo_accounts import is_demo_member
from organizations.models import Membership, Organization, Role, User
from organizations.passwords import make_temporary_password


def member_row(organization_id, user_id):
    """응답용 구성원 한 행(Membership + 사용자). 현재 조직에 없으면 404."""
    row = Membership.objects.select_related("user").filter(org_id=organization_id, user_id=user_id).first()
    if row is None:
        raise NotFound()
    return row


def lock_admin(organization_id, actor_user_id):
    """조직 행을 잠그고 요청자가 지금도 활성 관리자인지 다시 확인한다. 아니면 요청을 되돌린다.

    권한 확인(OrganizationAccess)은 잠금 전에 한 번 했다. 그 뒤 다른 관리자가 요청자의 역할이나 상태를 바꿨을 수 있다.
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    actor = Membership.objects.filter(org_id=organization_id, user_id=actor_user_id).first()
    if actor is None:
        raise NotFound()
    if not actor.is_active:
        raise MembershipInactive()
    if actor.role != Role.ADMIN:
        raise exceptions.PermissionDenied()
    return actor


def username_taken(username):
    # 다른 조직의 사용자도 센다(아이디는 시스템 전체에서 유일하다). 대소문자만 다른 아이디도 같은 사람으로 본다.
    # 전각 문자 같은 호환 표기는 NFKC로 먼저 맞춘다(User.normalize_username, create_user가 저장 때 쓰는 것과 같다).
    normalized = User.normalize_username(username)
    return User.objects.alias(lowered=Lower("username")).filter(lowered=normalized.lower()).exists()


def create_member(organization_id, actor_user_id, values):
    """구성원을 추가하고 (소속, 임시 비밀번호)를 돌려준다. values는 검증을 마친 {username, name, role, department}다.

    같은 아이디가 이미 있으면 어느 조직이든 저장되는 409 USERNAME_ALREADY_EXISTS다(기존 사용자를 이 조직에 붙이지 않는다:
    그 사람의 비밀번호를 모르는 채 다른 조직의 계정을 끌어오는 길이 되기 때문이다).
    """
    lock_admin(organization_id, actor_user_id)
    values = {**values, "username": User.normalize_username(values["username"])}
    if username_taken(values["username"]):
        raise DeterministicConflict("USERNAME_ALREADY_EXISTS")

    password = make_temporary_password()
    try:
        with transaction.atomic():
            user = User.objects.create_user(
                username=values["username"],
                password=password,
                first_name=values["name"],
                must_change_password=True,
            )
    except IntegrityError:
        # 위의 확인 뒤에 다른 조직에서 같은 아이디가 먼저 커밋됐다(조직 행 잠금은 조직을 넘어 직렬화하지 못한다).
        raise DeterministicConflict("USERNAME_ALREADY_EXISTS") from None
    Membership.objects.create(
        org_id=organization_id, user=user, role=values["role"], department=values["department"]
    )
    return user, password


def change_member(organization_id, actor_user_id, user_id, changes):
    """역할과 사용 여부를 바꾼다. changes는 검증을 마친 {role?, is_active?}다.

    자기 자신은 값이 바뀌는 요청이면 403 CANNOT_CHANGE_SELF다. 그대로인 값을 보내는 것은 통과한다.
    다음 요청부터 반영된다: 접근 확인(OrganizationAccess)이 요청마다 소속을 읽기 때문이다.
    """
    lock_admin(organization_id, actor_user_id)
    member = (
        Membership.objects.select_for_update(no_key=True)
        .select_related("user")
        .filter(org_id=organization_id, user_id=user_id)
        .first()
    )
    if member is None:
        raise NotFound()

    update_fields = [field for field in ("role", "is_active") if field in changes and changes[field] != getattr(member, field)]
    if update_fields and member.user_id == actor_user_id:
        raise CannotChangeSelf()
    if update_fields and is_demo_member(organization_id, member.user.username):
        raise DemoAccountProtected()
    for field in update_fields:
        setattr(member, field, changes[field])
    if update_fields:
        member.save(update_fields=update_fields)
    return member


def reset_password(organization_id, actor_user_id, user_id):
    """새 임시 비밀번호를 만들어 돌려주고 사용자를 비밀번호 변경 대기로 바꾼다.

    비밀번호가 바뀌므로 그 사용자의 기존 세션은 모두 끊긴다(Django의 세션 인증 해시). 다른 조직의 같은 사용자도 마찬가지다.
    """
    lock_admin(organization_id, actor_user_id)
    member = Membership.objects.select_related("user").filter(org_id=organization_id, user_id=user_id).first()
    if member is None:
        raise NotFound()
    if member.user_id == actor_user_id:
        raise CannotChangeSelf()
    if is_demo_member(organization_id, member.user.username):
        raise DemoAccountProtected()
    # 비밀번호는 계정 하나의 것이라 다른 조직에도 속한 사람의 비밀번호를 이 조직의 관리자가 바꾸면 그 사람의 다른 조직 접근을 넘겨받게 된다.
    if Membership.objects.filter(user_id=user_id).exclude(org_id=organization_id).exists():
        raise MemberSharedAccount()

    user = User.objects.select_for_update().get(pk=user_id)
    password = make_temporary_password()
    user.set_password(password)
    user.must_change_password = True
    user.save(update_fields=["password", "must_change_password"])
    return password
