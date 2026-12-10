import uuid

from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    id = models.BigAutoField(primary_key=True)
    # 임시 비밀번호가 발급된 사용자(구성원 추가, 비밀번호 재설정). 참이면 비밀번호를 바꾸기 전까지 서버가
    # 비밀번호 변경, 로그아웃, 세션 조회 외의 API를 403 PASSWORD_CHANGE_REQUIRED로 막는다(config.middleware).
    must_change_password = models.BooleanField(default=False, db_default=False)


class Organization(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=200)


class Role(models.TextChoices):
    ADMIN = "ADMIN"
    SALES = "SALES"
    WAREHOUSE = "WAREHOUSE"


class Membership(models.Model):
    pk = models.CompositePrimaryKey("org_id", "user_id")
    org = models.ForeignKey(Organization, on_delete=models.PROTECT)
    user = models.ForeignKey(User, on_delete=models.PROTECT)
    role = models.CharField(max_length=9, choices=Role.choices)
    is_active = models.BooleanField(default=True)
    # 표시용 부서(자유 입력, 선택). 목록에만 보이고 필터와 권한에는 쓰지 않는다(1.0 계획 5-B).
    department = models.CharField(max_length=100, blank=True, default="", db_default="")

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(role__in=Role.values), name="valid_membership_role")
        ]
