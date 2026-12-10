import re
from io import StringIO

import pytest
from django.conf import settings
from django.core.management import call_command
from django.test import Client

from organizations.management.commands.seed_demo import DEMO_NAMES

pytestmark = pytest.mark.django_db

AUTH = "/api/v1/auth/"
ORG_A_ID = "a1000000-0000-4000-8000-000000000001"
ORG_B_ID = "b1000000-0000-4000-8000-000000000002"
PASSWORD = "LocalFixturesOnly-1482!"


@pytest.fixture
def browser():
    return Client(enforce_csrf_checks=True)


@pytest.fixture(autouse=True)
def fast_password_hashing(settings):
    settings.PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]


@pytest.fixture
def seeded(monkeypatch):
    monkeypatch.setenv("DEMO_PASSWORD", PASSWORD)
    call_command("seed_demo", stdout=StringIO())


def csrf(browser):
    response = browser.get(f"{AUTH}csrf/")
    assert response.status_code == 200
    return response.json()["csrf_token"]


def login(browser, username, password=PASSWORD, *, token=None):
    if token is None:
        token = csrf(browser)
    return browser.post(
        f"{AUTH}login/",
        {"username": username, "password": password},
        content_type="application/json",
        headers={"X-CSRFToken": token, "Origin": "http://testserver"},
    )


def assert_problem(response, status, code):
    assert response.status_code == status
    assert response.headers["Content-Type"] == "application/problem+json"
    assert response.headers["Cache-Control"] == "no-store"
    problem = response.json()
    assert problem["status"] == status
    assert problem["code"] == code
    assert problem["type"] == "urn:smartflow:problem:" + code.lower().replace("_", "-")
    assert problem["request_id"] == response.headers["X-Request-ID"]
    assert re.fullmatch(r"[0-9a-f-]{36}", problem["request_id"])
    assert all(problem[key] for key in ("title", "detail", "recovery"))
    return problem


def test_csrf_bootstrap_issues_no_store_token_and_cookie(browser):
    response = browser.get(f"{AUTH}csrf/")
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert set(response.json()) == {"csrf_token"}
    assert response.json()["csrf_token"]
    assert response.cookies[settings.CSRF_COOKIE_NAME]["samesite"] == "Lax"


def test_login_rejects_missing_csrf_before_authentication(browser, evidence):
    response = browser.post(
        f"{AUTH}login/",
        {"username": "admin-a", "password": PASSWORD},
        content_type="application/json",
    )
    problem = assert_problem(response, 403, "CSRF_FAILED")
    evidence(
        "A5",
        "CSRF 토큰 없는 로그인 요청은 인증 전에 거부된다",
        "403 CSRF_FAILED",
        f"{response.status_code} {problem['code']}",
    )


def test_login_rejects_untrusted_origin_with_valid_token(browser):
    token = csrf(browser)
    response = browser.post(
        f"{AUTH}login/",
        {"username": "admin-a", "password": PASSWORD},
        content_type="application/json",
        headers={"X-CSRFToken": token, "Origin": "http://untrusted.example"},
    )
    assert_problem(response, 403, "CSRF_FAILED")


def test_missing_session_has_sanitized_problem_and_unique_request_id(browser, evidence):
    response = browser.get(f"{AUTH}session/", headers={"X-Request-ID": "untrusted"})
    repeated = browser.get(f"{AUTH}session/")
    first = assert_problem(response, 403, "AUTH_REQUIRED")
    second = assert_problem(repeated, 403, "AUTH_REQUIRED")
    assert first["request_id"] != second["request_id"]
    assert first["request_id"] != "untrusted"
    evidence(
        "A5",
        "세션 없는 조회는 CSRF 실패와 다른 코드로 거부된다",
        "403 AUTH_REQUIRED",
        f"{response.status_code} {first['code']}",
    )


def test_distinct_credential_failures_are_indistinguishable(browser, seeded):
    existing = assert_problem(login(browser, "admin-a", "incorrect"), 403, "AUTH_REQUIRED")
    unknown = assert_problem(login(browser, "account-absent", "incorrect"), 403, "AUTH_REQUIRED")
    existing.pop("request_id")
    unknown.pop("request_id")
    assert existing == unknown


@pytest.mark.parametrize("payload", [{"username": 123}, {"username": "", "password": 456}, []])
def test_login_reports_validation_fields_without_echoing_values(browser, payload):
    token = csrf(browser)
    response = browser.post(
        f"{AUTH}login/",
        payload,
        content_type="application/json",
        headers={"X-CSRFToken": token},
    )
    problem = assert_problem(response, 400, "INVALID_INPUT")
    expected_fields = {"/username", "/password"} if isinstance(payload, dict) else {""}
    assert {error["field"] for error in problem["errors"]} == expected_fields


def test_malformed_json_has_sanitized_problem(browser):
    token = csrf(browser)
    response = browser.post(
        f"{AUTH}login/",
        '{"password": "do-not-echo"',
        content_type="application/json",
        headers={"X-CSRFToken": token},
    )
    assert_problem(response, 400, "INVALID_INPUT")
    assert "do-not-echo" not in response.content.decode()


def test_login_rejects_unsupported_media_type_with_sanitized_problem(browser):
    response = browser.post(
        f"{AUTH}login/",
        "unsubmitted-secret",
        content_type="text/plain",
        headers={"X-CSRFToken": csrf(browser)},
    )
    assert_problem(response, 415, "UNSUPPORTED_MEDIA_TYPE")
    assert "unsubmitted-secret" not in response.content.decode()


@pytest.mark.parametrize(
    "username, expected",
    [
        ("admin-a", [{"id": ORG_A_ID, "name": "새봄유통", "role": "ADMIN"}]),
        ("sales-a", [{"id": ORG_A_ID, "name": "새봄유통", "role": "SALES"}]),
        ("warehouse-a", [{"id": ORG_A_ID, "name": "새봄유통", "role": "WAREHOUSE"}]),
        ("admin-b", [{"id": ORG_B_ID, "name": "한빛유통", "role": "ADMIN"}]),
        (
            "multi",
            [
                {"id": ORG_A_ID, "name": "새봄유통", "role": "SALES"},
                {"id": ORG_B_ID, "name": "한빛유통", "role": "WAREHOUSE"},
            ],
        ),
        ("no-org", []),
    ],
)
def test_login_and_session_show_only_active_memberships(
    browser, seeded, evidence, username, expected
):
    from organizations.models import User

    response = login(browser, username)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    user_id = str(User.objects.get(username=username).id)
    display_name = DEMO_NAMES[username]
    assert response.json() == {
        "user_id": user_id,
        "user": {"display_name": display_name},
        "must_change_password": False,
        "organizations": expected,
        "inactive_organization_ids": [],
    }
    session = browser.get(f"{AUTH}session/")
    assert session.status_code == 200
    assert session.headers["Cache-Control"] == "no-store"
    assert session.json() == {
        "user_id": user_id,
        "user": {"display_name": display_name},
        "must_change_password": False,
        "organizations": expected,
        "inactive_organization_ids": [],
    }
    outside = [
        org
        for answer in (response, session)
        for org in answer.json()["organizations"]
        if org not in expected
    ]
    evidence(
        "A5",
        "가상 계정마다 로그인과 세션 응답에 자기 활성 소속 조직만 나온다",
        "소속 밖 조직 0건",
        f"소속 밖 조직 {len(outside)}건",
    )


def test_revoked_membership_disappears_during_an_existing_session(browser, seeded, evidence):
    from organizations.models import Membership

    signed_in = login(browser, "multi")
    assert signed_in.status_code == 200
    Membership.objects.filter(user__username="multi", org_id=ORG_B_ID).update(is_active=False)
    response = browser.get(f"{AUTH}session/")
    assert response.status_code == 200
    assert response.json() == {
        "user_id": signed_in.json()["user_id"],
        "user": {"display_name": "정민서"},
        "must_change_password": False,
        "organizations": [{"id": ORG_A_ID, "name": "새봄유통", "role": "SALES"}],
        # 비활성이 된 한빛유통은 조직 목록에서 빠지고 id만 따로 알린다(화면이 접근 불가와 조직 없음을 가른다).
        "inactive_organization_ids": [ORG_B_ID],
    }
    evidence(
        "A5",
        "소속을 비활성화하면 이미 로그인한 세션에서도 그 조직이 바로 사라진다",
        "조직 2개 → 1개",
        f"조직 {len(signed_in.json()['organizations'])}개"
        f" → {len(response.json()['organizations'])}개",
    )


def test_login_rotates_session_and_csrf_and_logout_rejects_stale_token(browser, seeded, evidence):
    original_session = browser.session.session_key
    old_token = csrf(browser)
    old_cookie = browser.cookies[settings.CSRF_COOKIE_NAME].value
    response = login(browser, "admin-a", token=old_token)
    assert response.status_code == 200
    session_cookie = response.cookies[settings.SESSION_COOKIE_NAME]
    assert session_cookie.value != original_session
    assert session_cookie["httponly"]
    assert session_cookie["samesite"] == "Lax"
    assert response.cookies[settings.CSRF_COOKIE_NAME].value != old_cookie

    stale = browser.post(f"{AUTH}logout/", headers={"X-CSRFToken": old_token})
    assert_problem(stale, 403, "CSRF_FAILED")
    assert browser.get(f"{AUTH}session/").status_code == 200

    fresh_token = csrf(browser)
    logged_out = browser.post(f"{AUTH}logout/", headers={"X-CSRFToken": fresh_token})
    assert logged_out.status_code == 204
    assert logged_out.content == b""
    assert logged_out.cookies[settings.SESSION_COOKIE_NAME]["max-age"] == 0
    after_logout = browser.get(f"{AUTH}session/")
    refused = assert_problem(after_logout, 403, "AUTH_REQUIRED")
    assert_problem(
        browser.post(f"{AUTH}logout/", headers={"X-CSRFToken": fresh_token}),
        403,
        "AUTH_REQUIRED",
    )
    evidence(
        "A5",
        "로그인하면 세션과 CSRF 토큰이 바뀌고, 로그아웃한 세션은 다시 쓸 수 없다",
        "세션 교체 · CSRF 토큰 교체 · 로그아웃 204 · 이후 조회 403 AUTH_REQUIRED",
        " · ".join(
            [
                "세션 교체" if session_cookie.value != original_session else "세션 유지",
                "CSRF 토큰 교체"
                if response.cookies[settings.CSRF_COOKIE_NAME].value != old_cookie
                else "CSRF 토큰 유지",
                f"로그아웃 {logged_out.status_code}",
                f"이후 조회 {after_logout.status_code} {refused['code']}",
            ]
        ),
    )


def test_reauthenticating_current_user_rotates_existing_session(browser, seeded):
    initial = login(browser, "admin-a")
    repeat = login(browser, "admin-a")
    assert initial.status_code == repeat.status_code == 200
    assert initial.cookies[settings.SESSION_COOKIE_NAME].value != repeat.cookies[
        settings.SESSION_COOKIE_NAME
    ].value


def test_seed_rerun_preserves_existing_accounts_and_roles(browser, seeded, monkeypatch):
    from organizations.models import Membership, Organization, User

    Membership.objects.filter(user__username="multi", org_id=ORG_A_ID).update(role="ADMIN")
    Membership.objects.filter(user__username="multi", org_id=ORG_B_ID).update(is_active=False)
    Organization.objects.filter(pk=ORG_A_ID).update(name="편집한 회사 이름")
    monkeypatch.setenv("DEMO_PASSWORD", "DifferentLocalFixture-925!")
    call_command("seed_demo", stdout=StringIO())

    assert User.objects.count() == 6
    assert Organization.objects.count() == 2
    assert Membership.objects.count() == 6
    response = login(browser, "multi")
    assert response.status_code == 200
    assert response.json() == {
        "user_id": str(User.objects.get(username="multi").id),
        "user": {"display_name": "정민서"},
        "must_change_password": False,
        "organizations": [{"id": ORG_A_ID, "name": "편집한 회사 이름", "role": "ADMIN"}],
        "inactive_organization_ids": [ORG_B_ID],
    }


# Generated by /gstack-ship test coverage audit (extension of this file).
# Value: protects=unknown path, wrong method, unsupported Accept and untrusted Host each
#   return the sanitized problem document with request ID and no-store;
#   fails_when=a handler (handler404, DRF code map, DisallowedHost guard) is removed or
#   starts returning Django's default HTML or debug page;
#   why_new=existing problem tests reach only 400/403/415 through the login and session
#   views; seam=none;
#   no_claim=nginx or browser behavior for these requests (Django test client only).
@pytest.mark.parametrize(
    "path, headers, status, code",
    [
        (f"{AUTH}absent/", {}, 404, "NOT_FOUND"),
        (f"{AUTH}login/", {}, 405, "METHOD_NOT_ALLOWED"),
        (f"{AUTH}csrf/", {"Accept": "text/html"}, 406, "NOT_ACCEPTABLE"),
        ("/api/v1/health/live/", {"Host": "untrusted.example"}, 400, "INVALID_INPUT"),
    ],
)
def test_requests_rejected_outside_a_view_keep_the_problem_contract(browser, path, headers, status, code):
    response = browser.get(path, headers=headers)
    assert_problem(response, status, code)
    assert "untrusted.example" not in response.content.decode()
    if status == 405:
        assert "POST" in response.headers["Allow"]


# Generated by /gstack-ship test coverage audit (extension of this file).
# Value: protects=a database outage during login returns 503 STORAGE_BUSY as a problem
#   document without driver or connection text;
#   fails_when=the OperationalError branch of the DRF exception handler is removed, so
#   login answers with an unhandled 500;
#   why_new=test_health.py covers the outage only through the plain Django readiness view;
#   seam=none;
#   no_claim=real PostgreSQL outage behavior (connection.cursor is patched to raise).
def test_login_reports_database_outage_without_connection_details(browser, monkeypatch):
    from django.db import OperationalError, connection

    def unavailable():
        raise OperationalError("private connection details")

    token = csrf(browser)
    with monkeypatch.context() as outage:
        outage.setattr(connection, "cursor", unavailable)
        response = login(browser, "admin-a", token=token)
    assert_problem(response, 503, "STORAGE_BUSY")
    assert "private connection details" not in response.content.decode()


# Generated by /gstack-ship test coverage audit (extension of this file).
# Value: protects=seed_demo refuses to run without a non-blank DEMO_PASSWORD and writes
#   no account or organization;
#   fails_when=the password guard is removed or stops stripping whitespace, so demo
#   accounts get an empty or blank password;
#   why_new=the seeded fixture and the rerun test always set DEMO_PASSWORD; seam=none;
#   no_claim=none beyond protects.
@pytest.mark.parametrize("password", [None, "", "   "])
def test_seed_refuses_missing_or_blank_demo_password(monkeypatch, password):
    from django.core.management.base import CommandError

    from organizations.models import Organization, User

    if password is None:
        monkeypatch.delenv("DEMO_PASSWORD", raising=False)
    else:
        monkeypatch.setenv("DEMO_PASSWORD", password)
    with pytest.raises(CommandError):
        call_command("seed_demo", stdout=StringIO())
    assert not User.objects.exists()
    assert not Organization.objects.exists()


# Generated by /gstack-ship test coverage audit (extension of this file, pass 2).
# Value: protects=an unexpected exception inside a view returns the 500 INTERNAL_ERROR
#   problem document with request ID and no exception text or traceback;
#   fails_when=handler500 is removed or the exception handler starts exposing the error
#   message or Django's debug page;
#   why_new=no existing test raises an error the exception handler does not map;
#   seam=none;
#   no_claim=real crash causes (organization_projection is patched to raise) and the
#   server log content.
def test_unexpected_error_returns_internal_error_problem_without_details(seeded, monkeypatch):
    def broken(user):
        raise RuntimeError("private failure detail")

    monkeypatch.setattr("organizations.views.organization_projection", broken)
    browser = Client(enforce_csrf_checks=True, raise_request_exception=False)
    response = login(browser, "admin-a")
    assert_problem(response, 500, "INTERNAL_ERROR")
    body = response.content.decode()
    assert "private failure detail" not in body
    assert "Traceback" not in body
    assert "RuntimeError" not in body


# Generated by /gstack-ship test coverage audit (extension of this file, pass 2).
# Value: protects=a membership cannot be stored with a role outside ADMIN, SALES,
#   WAREHOUSE, and a user or organization that still has memberships cannot be deleted;
#   fails_when=the valid_membership_role constraint is dropped from the model or
#   migration, or a foreign key changes from PROTECT to CASCADE;
#   why_new=existing tests only read and update memberships with valid roles; seam=none;
#   no_claim=deletes issued by raw SQL outside the ORM (PROTECT is checked through
#   Django's delete).
def test_database_rejects_unknown_role_and_deleting_rows_with_memberships(seeded):
    from django.db import IntegrityError, transaction
    from django.db.models import ProtectedError

    from organizations.models import Membership, Organization, User

    organization = Organization.objects.get(pk=ORG_A_ID)
    with pytest.raises(IntegrityError), transaction.atomic():
        Membership.objects.create(
            org=organization, user=User.objects.get(username="no-org"), role="OWNER"
        )
    with pytest.raises(IntegrityError), transaction.atomic():
        Membership.objects.filter(user__username="admin-a").update(role="OWNER")

    with pytest.raises(ProtectedError):
        User.objects.get(username="admin-a").delete()
    with pytest.raises(ProtectedError):
        organization.delete()

    assert User.objects.count() == 6
    assert Organization.objects.count() == 2
    assert Membership.objects.count() == 6
    assert not Membership.objects.filter(role="OWNER").exists()


def test_session_display_name_is_the_full_name_or_the_username_when_the_name_is_empty(browser, seeded):
    from organizations.models import User

    login(browser, "admin-a")
    assert browser.get(f"{AUTH}session/").json()["user"] == {"display_name": "김서연"}

    # get_full_name()은 이름과 성을 공백으로 잇는다. 한쪽만 있어도 앞뒤 공백 없이 나온다.
    User.objects.filter(username="admin-a").update(first_name="Seoyeon", last_name="Kim")
    assert browser.get(f"{AUTH}session/").json()["user"] == {"display_name": "Seoyeon Kim"}
    User.objects.filter(username="admin-a").update(first_name="", last_name="Kim")
    assert browser.get(f"{AUTH}session/").json()["user"] == {"display_name": "Kim"}

    # 이름이 비어 있거나 공백뿐이면 username이다. 로그인 응답도 같은 값을 쓴다.
    User.objects.filter(username="admin-a").update(first_name="", last_name="")
    assert browser.get(f"{AUTH}session/").json()["user"] == {"display_name": "admin-a"}
    User.objects.filter(username="admin-a").update(first_name="  ", last_name=" ")
    assert browser.get(f"{AUTH}session/").json()["user"] == {"display_name": "admin-a"}
    again = Client(enforce_csrf_checks=True)
    assert login(again, "admin-a").json()["user"] == {"display_name": "admin-a"}


def test_seed_fills_names_only_for_accounts_without_one(seeded):
    from organizations.models import User

    User.objects.filter(username="sales-a").update(first_name="", last_name="")
    User.objects.filter(username="admin-a").update(first_name="고친이름")
    call_command("seed_demo", stdout=StringIO())
    assert User.objects.get(username="sales-a").get_full_name() == DEMO_NAMES["sales-a"]
    assert User.objects.get(username="admin-a").get_full_name() == "고친이름"
