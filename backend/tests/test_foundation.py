"""T2 공통 기반 검증: 문제 코드, 조직 접근, 페이지네이션.

업무 경로는 아직 없으므로 이 파일의 테스트 전용 URL과 뷰로 장치를 검증한다.
테스트 URL은 이 모듈의 urlconf에만 있고 운영 config/urls.py에는 들어가지 않는다.
"""

import uuid

import pytest
from django.core.exceptions import ImproperlyConfigured
from django.test import Client
from django.urls import include, path
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from config.pagination import STR, Keyset, KeysetPagination
from config.problems import problem_response
from organizations.access import ANY_ROLE, OrganizationScopedMixin
from organizations.models import Role, User

# 이 모듈의 fixture와 보조 함수는 인증 테스트와 같은 것을 쓴다.
from test_auth import (  # noqa: F401
    ORG_A_ID,
    ORG_B_ID,
    assert_problem,
    browser,
    csrf,
    fast_password_hashing,
    login,
    seeded,
)

pytestmark = pytest.mark.django_db


class AnyRoleProbe(OrganizationScopedMixin, APIView):
    allowed_roles = ANY_ROLE

    def get(self, request, org_id):
        return Response({"organization_id": str(self.organization_id), "role": self.membership.role})


class AdminOnlyProbe(OrganizationScopedMixin, APIView):
    allowed_roles = (Role.ADMIN,)

    def get(self, request, org_id):
        return Response({"organization_id": str(self.organization_id)})


class UndeclaredRolesProbe(OrganizationScopedMixin, APIView):
    def get(self, request, org_id):
        return Response({})


class MethodRolesProbe(OrganizationScopedMixin, APIView):
    allowed_roles = ANY_ROLE
    method_roles = {"GET": ANY_ROLE, "POST": (Role.ADMIN,)}

    def get(self, request, org_id):
        return Response({"method": "GET"})

    def post(self, request, org_id):
        return Response({"method": "POST"})

    def delete(self, request, org_id):
        return Response({"method": "DELETE"})


class AdminFallbackProbe(OrganizationScopedMixin, APIView):
    """목록에 없는 메서드는 allowed_roles로 판정한다."""

    allowed_roles = (Role.ADMIN,)
    method_roles = {"GET": ANY_ROLE}

    def get(self, request, org_id):
        return Response({})


class MethodRolesOnlyProbe(OrganizationScopedMixin, APIView):
    method_roles = {"GET": ANY_ROLE}

    def get(self, request, org_id):
        return Response({})

    def post(self, request, org_id):
        return Response({})


class UserPage(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    # username이 유일하므로 키 하나로 행이 정해진다.
    keyset = Keyset("users", (("username", STR),))

    def get(self, request):
        paginator = KeysetPagination()
        rows = paginator.paginate_queryset(User.objects.all(), request, view=self)
        return paginator.get_paginated_response([row.username for row in rows])


class ProblemProbe(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    EXTRA = {
        "INSUFFICIENT_STOCK": {"shortages": [{"sku": "A-01", "requested_quantity": 2, "available": 1}]},
        "SHIP_QUANTITY_EXCEEDS_REMAINING": {
            "lines": [{"line_id": "c0000000-0000-4000-8000-000000000004", "remaining": 3}]
        },
        "RETURN_EXCEEDS_RETURNABLE": {
            "lines": [{"line_id": "c0000000-0000-4000-8000-000000000005", "returnable": 340}]
        },
        "PO_RECEIPT_EXCEEDS_REMAINING": {"remaining": 90},
        "ORDER_STATE_CONFLICT": {
            "conflicts": [
                {
                    "id": "c0000000-0000-4000-8000-000000000003",
                    "expected_status": "CONFIRMED",
                    "current_status": "SHIPPED",
                    "provided_version": 2,
                    "current_version": 3,
                }
            ]
        },
    }

    def get(self, request, code):
        return problem_response(request, code, extra=self.EXTRA.get(code))


urlpatterns = [
    path("api/v1/organizations/<str:org_id>/probe-any/", AnyRoleProbe.as_view()),
    path("api/v1/organizations/<str:org_id>/probe-admin/", AdminOnlyProbe.as_view()),
    path("api/v1/organizations/<str:org_id>/probe-undeclared/", UndeclaredRolesProbe.as_view()),
    path("api/v1/organizations/<str:org_id>/probe-methods/", MethodRolesProbe.as_view()),
    path("api/v1/organizations/<str:org_id>/probe-fallback/", AdminFallbackProbe.as_view()),
    path("api/v1/organizations/<str:org_id>/probe-methods-only/", MethodRolesOnlyProbe.as_view()),
    path("probe/users/", UserPage.as_view()),
    path("probe/problem/<str:code>/", ProblemProbe.as_view()),
    path("", include("config.urls")),
]
handler400 = "config.problems.bad_request"
handler404 = "config.problems.not_found"
handler500 = "config.problems.server_error"


@pytest.fixture(autouse=True)
def probe_urls(settings):
    settings.ROOT_URLCONF = __name__


def org_path(org_id, view="any"):
    return f"/api/v1/organizations/{org_id}/probe-{view}/"


def without_request_id(problem):
    return {key: value for key, value in problem.items() if key != "request_id"}


# 새 409/500 문제 코드

@pytest.mark.parametrize(
    "code, status",
    [
        ("IDEMPOTENCY_KEY_CONFLICT", 409),
        ("INSUFFICIENT_STOCK", 409),
        ("ORDER_STATE_CONFLICT", 409),
        ("SKU_ALREADY_EXISTS", 409),
        ("EXTERNAL_ORDER_NO_ALREADY_EXISTS", 409),
        ("PO_STATE_CONFLICT", 409),
        ("PO_RECEIPT_EXCEEDS_REMAINING", 409),
        ("SUPPLIER_NAME_ALREADY_EXISTS", 409),
        ("IMPORT_CONFLICT", 409),
        ("SHIP_QUANTITY_EXCEEDS_REMAINING", 409),
        ("RETURN_EXCEEDS_RETURNABLE", 409),
        ("PRODUCT_HAS_RESERVATION", 409),
        ("PRODUCT_HAS_HISTORY", 409),
        ("PRODUCT_INACTIVE", 409),
        ("STORAGE_INTEGRITY_ERROR", 500),
    ],
)
def test_new_problem_codes_use_the_problem_contract(browser, code, status):
    response = browser.get(f"/probe/problem/{code}/")
    problem = assert_problem(response, status, code)
    assert problem["title"] and problem["detail"] and problem["recovery"]
    assert "errors" not in problem


def test_insufficient_stock_carries_shortages_and_the_specified_recovery(browser):
    problem = assert_problem(browser.get("/probe/problem/INSUFFICIENT_STOCK/"), 409, "INSUFFICIENT_STOCK")
    assert problem["shortages"] == [{"sku": "A-01", "requested_quantity": 2, "available": 1}]
    assert problem["recovery"] == "재고를 갱신하고 초안을 수정·저장한 뒤 새 요청 키로 다시 확정하세요."


def test_ship_quantity_exceeds_remaining_carries_the_lines_that_went_over(browser):
    problem = assert_problem(
        browser.get("/probe/problem/SHIP_QUANTITY_EXCEEDS_REMAINING/"), 409, "SHIP_QUANTITY_EXCEEDS_REMAINING"
    )
    assert problem["lines"] == [{"line_id": "c0000000-0000-4000-8000-000000000004", "remaining": 3}]


def test_return_exceeds_returnable_carries_the_returnable_quantity_of_the_lines_that_went_over(browser):
    problem = assert_problem(browser.get("/probe/problem/RETURN_EXCEEDS_RETURNABLE/"), 409, "RETURN_EXCEEDS_RETURNABLE")
    assert problem["lines"] == [{"line_id": "c0000000-0000-4000-8000-000000000005", "returnable": 340}]


def test_po_receipt_exceeds_remaining_carries_the_remaining_quantity(browser):
    problem = assert_problem(browser.get("/probe/problem/PO_RECEIPT_EXCEEDS_REMAINING/"), 409, "PO_RECEIPT_EXCEEDS_REMAINING")
    assert problem["remaining"] == 90


def test_order_state_conflict_carries_machine_readable_conflicts(browser):
    problem = assert_problem(browser.get("/probe/problem/ORDER_STATE_CONFLICT/"), 409, "ORDER_STATE_CONFLICT")
    (conflict,) = problem["conflicts"]
    assert set(conflict) == {"id", "expected_status", "current_status", "provided_version", "current_version"}


def test_problem_extra_cannot_override_base_fields(rf):
    request = rf.get("/")
    request.request_id = "req"
    with pytest.raises(ValueError):
        problem_response(request, "INSUFFICIENT_STOCK", extra={"code": "OTHER"})
    with pytest.raises(ValueError):
        problem_response(request, "INSUFFICIENT_STOCK", extra={"errors": []})


# 조직 접근

def test_organization_access_requires_login_before_anything_else(browser, seeded):
    for target in (ORG_A_ID, str(uuid.uuid4()), "not-a-uuid"):
        assert_problem(browser.get(org_path(target)), 403, "AUTH_REQUIRED")


def test_active_member_reaches_view_with_org_and_membership(browser, seeded):
    login(browser, "sales-a")
    response = browser.get(org_path(ORG_A_ID))
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"organization_id": ORG_A_ID, "role": "SALES"}


def test_uppercase_org_id_in_path_is_accepted(browser, seeded):
    login(browser, "sales-a")
    assert browser.get(org_path(ORG_A_ID.upper())).status_code == 200


@pytest.mark.parametrize("target", ["not-a-uuid", "12345", "{" + ORG_A_ID + "}", ORG_A_ID.replace("-", "")])
def test_non_uuid_org_id_is_not_found(browser, seeded, target):
    login(browser, "admin-a")
    assert_problem(browser.get(org_path(target)), 404, "NOT_FOUND")


def test_other_org_and_missing_org_are_indistinguishable_but_a_revoked_membership_has_its_own_403(browser, seeded):
    login(browser, "multi")
    from organizations.models import Membership

    # 비활성은 이 조직의 소속만 끄고(D4) 본인이 한때 속했던 조직이라 404가 아니라 403 MEMBERSHIP_INACTIVE다.
    Membership.objects.filter(user__username="multi", org_id=ORG_B_ID).update(is_active=False)
    assert_problem(browser.get(org_path(ORG_B_ID)), 403, "MEMBERSHIP_INACTIVE")
    absent = assert_problem(browser.get(org_path(uuid.uuid4())), 404, "NOT_FOUND")

    outsider = Client(enforce_csrf_checks=True)
    login(outsider, "admin-b")
    other = assert_problem(outsider.get(org_path(ORG_A_ID)), 404, "NOT_FOUND")
    assert without_request_id(other) == without_request_id(absent)
    assert ORG_A_ID not in str(other)


def test_user_without_any_membership_is_not_found(browser, seeded):
    login(browser, "no-org")
    assert_problem(browser.get(org_path(ORG_A_ID)), 404, "NOT_FOUND")


def test_role_check_is_declared_per_view(browser, seeded):
    login(browser, "sales-a")
    assert browser.get(org_path(ORG_A_ID, "any")).status_code == 200
    assert_problem(browser.get(org_path(ORG_A_ID, "admin")), 403, "ROLE_REQUIRED")

    admin = Client(enforce_csrf_checks=True)
    login(admin, "admin-a")
    assert admin.get(org_path(ORG_A_ID, "admin")).json() == {"organization_id": ORG_A_ID}


def test_role_is_per_organization_for_multi_membership_user(browser, seeded):
    login(browser, "multi")
    assert browser.get(org_path(ORG_A_ID)).json()["role"] == "SALES"
    assert browser.get(org_path(ORG_B_ID)).json()["role"] == "WAREHOUSE"
    assert_problem(browser.get(org_path(ORG_B_ID, "admin")), 403, "ROLE_REQUIRED")


def test_inactive_membership_is_403_membership_inactive_before_any_role_check(browser, seeded):
    # 비활성 멤버십은 역할 검사까지 가지 않고 403 MEMBERSHIP_INACTIVE다(1.0 기능 5, D4). 역할이 맞아도 열리지 않는다.
    login(browser, "admin-a")
    from organizations.models import Membership

    Membership.objects.filter(user__username="admin-a").update(is_active=False)
    assert_problem(browser.get(org_path(ORG_A_ID, "admin")), 403, "MEMBERSHIP_INACTIVE")


def test_view_without_declared_roles_fails_closed(seeded):
    browser = Client(enforce_csrf_checks=True, raise_request_exception=True)
    login(browser, "admin-a")
    with pytest.raises(ImproperlyConfigured):
        browser.get(org_path(ORG_A_ID, "undeclared"))


# 메서드별 역할 R26

def sign_in_with_token(browser, username):
    assert login(browser, username).status_code == 200
    return csrf(browser)


def call(browser, token, method, view):
    return getattr(browser, method)(
        org_path(ORG_A_ID, view),
        content_type="application/json",
        headers={"X-CSRFToken": token, "Origin": "http://testserver"},
    )


def test_method_roles_apply_per_method(browser, seeded):
    token = sign_in_with_token(browser, "sales-a")
    assert call(browser, token, "get", "methods").json() == {"method": "GET"}
    assert_problem(call(browser, token, "post", "methods"), 403, "ROLE_REQUIRED")

    token = sign_in_with_token(browser, "admin-a")
    assert call(browser, token, "post", "methods").json() == {"method": "POST"}
    assert call(browser, token, "get", "methods").status_code == 200


def test_method_roles_keep_membership_and_authentication_checks(browser, seeded):
    token = csrf(browser)
    assert_problem(call(browser, token, "post", "methods"), 403, "AUTH_REQUIRED")
    token = sign_in_with_token(browser, "admin-a")
    response = browser.post(
        org_path(ORG_B_ID, "methods"),
        content_type="application/json",
        headers={"X-CSRFToken": token, "Origin": "http://testserver"},
    )
    assert_problem(response, 404, "NOT_FOUND")


def test_method_missing_from_method_roles_uses_allowed_roles_then_drf_decides(browser, seeded):
    token = sign_in_with_token(browser, "sales-a")
    # 목록에 없는 PUT은 allowed_roles(모든 역할)로 통과한 뒤 핸들러가 없으므로 405다.
    assert_problem(call(browser, token, "put", "methods"), 405, "METHOD_NOT_ALLOWED")
    # 목록에 없는 DELETE도 allowed_roles를 따른다.
    assert call(browser, token, "delete", "methods").json() == {"method": "DELETE"}
    # allowed_roles가 ADMIN뿐이면 목록에 없는 메서드는 SALES가 403이다.
    assert call(browser, token, "get", "fallback").status_code == 200
    assert_problem(call(browser, token, "delete", "fallback"), 403, "ROLE_REQUIRED")
    token = sign_in_with_token(browser, "admin-a")
    assert_problem(call(browser, token, "delete", "fallback"), 405, "METHOD_NOT_ALLOWED")


def test_view_without_method_roles_behaves_as_before(browser, seeded):
    token = sign_in_with_token(browser, "sales-a")
    assert call(browser, token, "get", "any").status_code == 200
    assert_problem(call(browser, token, "get", "admin"), 403, "ROLE_REQUIRED")


def test_view_missing_a_role_declaration_still_fails_closed_with_method_roles(seeded):
    browser = Client(enforce_csrf_checks=True, raise_request_exception=True)
    token = sign_in_with_token(browser, "admin-a")
    assert call(browser, token, "get", "methods-only").status_code == 200
    # method_roles에도 allowed_roles에도 없는 메서드는 열어 두지 않는다.
    with pytest.raises(ImproperlyConfigured):
        call(browser, token, "post", "methods-only")
    with pytest.raises(ImproperlyConfigured):
        browser.get(org_path(ORG_A_ID, "undeclared"))


# 키셋 페이지네이션(R7, 2026-12-09 cursor 계약)

@pytest.fixture
def many_users():
    User.objects.bulk_create([User(username=f"page-{index:03d}") for index in range(120)])


def page(browser, query=""):
    return browser.get(f"/probe/users/{query}")


def walk(browser, size, start=None, key="next_cursor"):
    """cursor를 따라 끝까지 읽어 (쪽 목록, 마지막 본문)을 돌려준다."""
    pages, cursor = [], start
    while True:
        query = f"?page_size={size}" + (f"&cursor={cursor}" if cursor else "")
        body = page(browser, query).json()
        pages.append(body["results"])
        cursor = body[key]
        if cursor is None:
            return pages, body


def test_defaults_to_first_page_with_fifty_rows(browser, many_users):
    body = page(browser).json()
    assert list(body) == ["count", "next_cursor", "previous_cursor", "results"]
    assert body["count"] == 120
    assert len(body["results"]) == 50
    assert body["previous_cursor"] is None
    assert body["next_cursor"]


def test_next_cursor_walks_every_row_once_and_ends_with_null(browser, many_users):
    pages, last = walk(browser, 30)
    assert [len(rows) for rows in pages] == [30, 30, 30, 30]
    flat = [name for rows in pages for name in rows]
    assert flat == sorted(flat) and len(set(flat)) == 120
    assert last["next_cursor"] is None and last["previous_cursor"]


def test_previous_cursor_walks_back_to_the_first_page(browser, many_users):
    pages, last = walk(browser, 30)
    back, first = walk(browser, 30, start=last["previous_cursor"], key="previous_cursor")
    # 뒤에서 앞으로 읽으면 쪽 안의 순서는 그대로이고 쪽 순서만 거꾸로다.
    assert back == [pages[2], pages[1], pages[0]]
    assert first["previous_cursor"] is None and first["next_cursor"]


def test_last_partial_page_and_page_size_100(browser, many_users):
    assert len(page(browser, "?page_size=100").json()["results"]) == 100
    body = page(browser, "?page_size=100").json()
    rest = page(browser, f"?page_size=100&cursor={body['next_cursor']}").json()
    assert len(rest["results"]) == 20 and rest["next_cursor"] is None


def test_empty_collection_returns_empty_page(browser):
    body = page(browser).json()
    assert body == {"count": 0, "next_cursor": None, "previous_cursor": None, "results": []}


def test_cursor_past_the_end_after_rows_vanish_is_empty_and_can_step_back(browser, many_users):
    body = page(browser, "?page_size=100").json()
    cursor = body["next_cursor"]
    User.objects.filter(username__gt="page-099").delete()
    gone = page(browser, f"?page_size=100&cursor={cursor}").json()
    assert gone["results"] == [] and gone["count"] == 100 and gone["next_cursor"] is None
    # 비어 있어도 되돌아갈 cursor가 있고, 경계였던 행(page-099)도 되살아난다.
    back = page(browser, f"?page_size=100&cursor={gone['previous_cursor']}").json()
    assert back["results"][-1] == "page-099" and len(back["results"]) == 100


@pytest.mark.parametrize(
    "query, field",
    [
        ("?page=1", "/page"),
        ("?page=0", "/page"),
        ("?page=abc", "/page"),
        ("?page=", "/page"),
        ("?page_size=0", "/page_size"),
        ("?page_size=101", "/page_size"),
        ("?page_size=-5", "/page_size"),
        ("?page_size=x", "/page_size"),
        ("?page_size=", "/page_size"),
        # int() 변환 길이 제한(4300자)을 넘는 숫자도 500이 아니라 400이다.
        ("?page_size=" + "9" * 5000, "/page_size"),
        ("?cursor=", "/cursor"),
        ("?cursor=abc", "/cursor"),
        ("?cursor=" + "A" * 5000, "/cursor"),
    ],
)
def test_invalid_page_page_size_or_cursor_is_400(browser, many_users, query, field):
    problem = assert_problem(page(browser, query), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == [field]
    assert all(error["message"] for error in problem["errors"])


def test_every_invalid_parameter_is_reported_together(browser, many_users):
    problem = assert_problem(page(browser, "?page=2&page_size=0&cursor=x"), 400, "INVALID_INPUT")
    assert [error["field"] for error in problem["errors"]] == ["/page_size", "/page", "/cursor"]


# 세션 user_id

def test_login_and_session_expose_user_id_as_string(browser, seeded):
    response = login(browser, "admin-a")
    expected = str(User.objects.get(username="admin-a").id)
    assert response.json()["user_id"] == expected
    assert isinstance(expected, str)
    assert browser.get("/api/v1/auth/session/").json()["user_id"] == expected


def test_user_id_is_present_even_without_organizations(browser, seeded):
    response = login(browser, "no-org")
    assert response.json() == {
        "user_id": str(User.objects.get(username="no-org").id),
        "user": {"display_name": "오유진"},
        "must_change_password": False,
        "organizations": [],
        "inactive_organization_ids": [],
    }
