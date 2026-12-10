from rest_framework import serializers

from organizations.demo_accounts import is_demo_member


class MemberRowSerializer(serializers.Serializer):
    """구성원 화면(ERP-S12)의 행: 목록, 추가, 변경, 비밀번호 재설정의 응답이 같은 모양이다. 입력은 Membership이다.

    temporary_password는 추가와 비밀번호 재설정 응답에만 값이 있고 다른 응답과 재생에서는 null이다(members.views).
    """

    user_id = serializers.SerializerMethodField()
    username = serializers.CharField(source="user.username", read_only=True)
    name = serializers.SerializerMethodField()
    role = serializers.CharField(read_only=True)
    department = serializers.CharField(read_only=True)
    is_active = serializers.BooleanField(read_only=True)
    is_self = serializers.SerializerMethodField()
    # 공개 데모 계정이라 바꿀 수 없다(화면이 버튼 대신 이유를 보인다). 서버도 같은 요청을 403 DEMO_ACCOUNT_PROTECTED로 거절한다.
    is_protected = serializers.SerializerMethodField()

    # user_id는 User.id(bigint)를 문자열로 직렬화한다(R1). name은 이름이 있으면 그 이름, 없으면 아이디다(세션의 display_name과 같다).
    def get_user_id(self, membership):
        return str(membership.user_id)

    def get_name(self, membership):
        return membership.user.get_full_name() or membership.user.username

    def get_is_protected(self, membership):
        return is_demo_member(membership.org_id, membership.user.username)

    def get_is_self(self, membership):
        request = self.context.get("request")
        return request is not None and membership.user_id == request.user.id
