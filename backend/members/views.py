import re
import unicodedata

from django.contrib.auth.validators import ASCIIUsernameValidator
from django.core.exceptions import ValidationError
from rest_framework.exceptions import NotFound
from rest_framework.generics import ListAPIView
from rest_framework.views import APIView

from config.api_exceptions import InvalidInput
from config.pagination import INT, Keyset, KeysetPagination
from config.query_params import is_storable_text
from idempotency.service import read_idempotency_key, run_idempotent
from members import services
from members.serializers import MemberRowSerializer
from organizations.access import OrganizationScopedMixin
from organizations.models import Membership, Role, User

# 구성원 화면과 API는 관리자만 쓴다(1.0 계획 5절). 서버가 모든 요청에서 다시 막는다.
MEMBER_ROLES = (Role.ADMIN,)

# 새로 추가한 구성원이 위에 오도록 사용자 id 내림차순이다(구성원은 추가할 때 사용자를 함께 만든다). 한 조직 안에서 사용자 id는 유일하다.
KEYSET_NEWEST = Keyset("members", (("user_id", INT),), descending=True)

MAX_USERNAME_LENGTH = 150
MAX_NAME_LENGTH = 100
MAX_DEPARTMENT_LENGTH = 100
# 영문, 숫자, @ . + - _ 만 받는다(화면의 안내와 같다). 한글 등 다른 글자는 거절한다.
USERNAME_VALIDATOR = ASCIIUsernameValidator()
USER_ID = re.compile(r"[0-9]{1,18}")


def read_text(field, label, limit, value, errors, *, required):
    """앞뒤 공백을 자른 한 줄 문자열을 돌려준다. 문제가 있으면 errors에 더하고 None을 돌려준다. 선택 칸은 null을 빈 문자열로 본다."""
    pointer = "/" + field
    if value is None:
        if not required:
            return ""
        errors.append({"field": pointer, "message": f"{label}을(를) 입력하세요."})
        return None
    if not isinstance(value, str):
        errors.append({"field": pointer, "message": f"{label}은(는) 문자열로 입력하세요."})
        return None
    text = value.strip()
    if not text and required:
        errors.append({"field": pointer, "message": f"{label}을(를) 입력하세요."})
    elif len(text) > limit:
        errors.append({"field": pointer, "message": f"{label}은(는) {limit}자 이하로 입력하세요."})
    elif not is_storable_text(text) or any(unicodedata.category(char) == "Cc" for char in text):
        errors.append({"field": pointer, "message": "사용할 수 없는 문자가 있습니다."})
    else:
        return text
    return None


def unknown_fields(data, allowed):
    return [
        {"field": "/" + str(key).replace("~", "~0").replace("/", "~1"), "message": "허용하지 않는 항목입니다."}
        for key in data
        if key not in allowed
    ]


def read_create_body(data):
    """구성원 추가 본문의 형식을 검증하고 정규화한다(저장 상태와 무관). 오류는 모아서 한 번에 낸다."""
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])
    errors = unknown_fields(data, ("username", "name", "role", "department"))

    username = read_text("username", "아이디", MAX_USERNAME_LENGTH, data.get("username"), errors, required=True)
    if username is not None:
        # 전각 ＡＤＭＩＮ 같은 호환 표기는 NFKC로 맞춘 값으로 검사하고 저장한다(중복 확인과 같은 값).
        username = User.normalize_username(username)
        try:
            if len(username) > MAX_USERNAME_LENGTH:
                raise ValidationError("too long")
            USERNAME_VALIDATOR(username)
        except ValidationError:
            errors.append({"field": "/username", "message": "아이디는 영문, 숫자, @ . + - _ 만 쓸 수 있습니다."})
            username = None
    name = read_text("name", "이름", MAX_NAME_LENGTH, data.get("name"), errors, required=True)
    department = read_text("department", "부서", MAX_DEPARTMENT_LENGTH, data.get("department"), errors, required=False)
    role = data.get("role")
    if not isinstance(role, str) or role not in Role.values:
        errors.append({"field": "/role", "message": "역할을 고르세요."})
        role = None

    if errors:
        raise InvalidInput(errors)
    return {"username": username, "name": name, "role": role, "department": department}


def read_change_body(data):
    """역할 변경, 비활성, 다시 활성 본문(role, is_active 중 하나 이상). 보낸 것만 돌려준다."""
    if not isinstance(data, dict):
        raise InvalidInput([{"field": "", "message": "JSON 객체를 입력하세요."}])
    errors = unknown_fields(data, ("role", "is_active"))
    values = {}
    if "role" in data:
        if not isinstance(data["role"], str) or data["role"] not in Role.values:
            errors.append({"field": "/role", "message": "역할을 고르세요."})
        else:
            values["role"] = data["role"]
    if "is_active" in data:
        if type(data["is_active"]) is not bool:
            errors.append({"field": "/is_active", "message": "사용 여부는 true 또는 false로 입력하세요."})
        else:
            values["is_active"] = data["is_active"]
    if not errors and not values:
        errors.append({"field": "", "message": "바꿀 항목을 하나 이상 입력하세요."})
    if errors:
        raise InvalidInput(errors)
    return values


def parse_user_id(value):
    """경로의 사용자 id. 자릿수가 많거나 숫자가 아니거나 앞에 0이 붙으면 None(404)."""
    if not USER_ID.fullmatch(value) or str(int(value)) != value:
        return None
    return int(value)


def row_body(request, organization_id, user_id, *, with_password=False):
    """응답 본문. with_password면 temporary_password 키를 null로 둔다. 실제 값은 저장하지 않으므로 호출한 쪽이 한 번만 합친다."""
    data = dict(MemberRowSerializer(services.member_row(organization_id, user_id), context={"request": request}).data)
    if with_password:
        data["temporary_password"] = None
    return data


class MemberList(OrganizationScopedMixin, ListAPIView):
    """구성원 목록(GET)과 추가(POST). 관리자만이다.

    목록은 사용자 id 내림차순(새로 추가한 순)이고 쿼리는 cursor, page_size다. 비활성 구성원도 나온다.
    추가는 아이디, 이름, 역할, 부서(선택)를 받아 서버가 임시 비밀번호를 만들고, 그 비밀번호를 이 응답의 temporary_password에 한 번만 담는다.
    같은 요청 키의 재생은 저장된 본문만 돌려주므로 temporary_password가 null이다(평문 비밀번호를 저장하지 않는다).
    """

    allowed_roles = MEMBER_ROLES
    serializer_class = MemberRowSerializer
    pagination_class = KeysetPagination
    keyset = KEYSET_NEWEST

    def get_queryset(self):
        return Membership.objects.filter(org_id=self.organization_id)

    def prepare_page(self, rows):
        # 쪽의 행은 사용자 id로 다시 읽으므로(여러 조직에 속한 사용자의 다른 조직 소속이 섞이지 않게) 현재 조직으로 한 번 더 거른다.
        return rows.filter(org_id=self.organization_id).select_related("user")

    def post(self, request, org_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> run_idempotent. 같은 아이디는 work 안에서 저장되는 409다.
        key = read_idempotency_key(request)
        values = read_create_body(request.data)

        def work():
            user, password = services.create_member(self.organization_id, request.user.id, values)
            return 201, row_body(request, self.organization_id, user.id, with_password=True), {"temporary_password": password}

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="members.create",
            target_key="collection",
            canonical=values,
            work=work,
        )


class MemberDetail(OrganizationScopedMixin, APIView):
    """역할 변경과 비활성 · 다시 활성(PATCH). 관리자만이다. 본인의 역할과 상태는 바꾸지 못한다(403 CANNOT_CHANGE_SELF)."""

    allowed_roles = MEMBER_ROLES

    def patch(self, request, org_id, user_id):
        # 순서: 헤더(400) -> 본문 형식(400) -> 경로 구성원이 현재 조직에 있는지(404, 키 저장 안 함) -> run_idempotent.
        key = read_idempotency_key(request)
        changes = read_change_body(request.data)
        target = parse_user_id(user_id)
        if target is None or not Membership.objects.filter(org_id=self.organization_id, user_id=target).exists():
            raise NotFound()

        def work():
            services.change_member(self.organization_id, request.user.id, target, changes)
            return 200, row_body(request, self.organization_id, target)

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="members.update",
            target_key=str(target),
            canonical=changes,
            work=work,
        )


class MemberResetPassword(OrganizationScopedMixin, APIView):
    """비밀번호 재설정(POST). 새 임시 비밀번호를 응답에 한 번만 담는다. 본문은 받지 않는다."""

    allowed_roles = MEMBER_ROLES

    def post(self, request, org_id, user_id):
        key = read_idempotency_key(request)
        target = parse_user_id(user_id)
        if target is None or not Membership.objects.filter(org_id=self.organization_id, user_id=target).exists():
            raise NotFound()

        def work():
            password = services.reset_password(self.organization_id, request.user.id, target)
            return 200, row_body(request, self.organization_id, target, with_password=True), {"temporary_password": password}

        return run_idempotent(
            request,
            key=key,
            membership=self.membership,
            operation="members.reset_password",
            target_key=str(target),
            canonical={},
            work=work,
        )
