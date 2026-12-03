import re
from io import StringIO

import pytest
from django.conf import settings
from django.core.management import call_command
from django.test import Client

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


def test_login_rejects_missing_csrf_before_authentication(browser):
    response = browser.post(
        f"{AUTH}login/",
        {"username": "admin-a", "password": PASSWORD},
        content_type="application/json",
    )
    assert_problem(response, 403, "CSRF_FAILED")


def test_login_rejects_untrusted_origin_with_valid_token(browser):
    token = csrf(browser)
    response = browser.post(
        f"{AUTH}login/",
        {"username": "admin-a", "password": PASSWORD},
        content_type="application/json",
        headers={"X-CSRFToken": token, "Origin": "http://untrusted.example"},
    )
    assert_problem(response, 403, "CSRF_FAILED")


def test_missing_session_has_sanitized_problem_and_unique_request_id(browser):
    response = browser.get(f"{AUTH}session/", headers={"X-Request-ID": "untrusted"})
    repeated = browser.get(f"{AUTH}session/")
    first = assert_problem(response, 403, "AUTH_REQUIRED")
    second = assert_problem(repeated, 403, "AUTH_REQUIRED")
    assert first["request_id"] != second["request_id"]
    assert first["request_id"] != "untrusted"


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
def test_login_and_session_show_only_active_memberships(browser, seeded, username, expected):
    response = login(browser, username)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"organizations": expected}
    session = browser.get(f"{AUTH}session/")
    assert session.status_code == 200
    assert session.headers["Cache-Control"] == "no-store"
    assert session.json() == {"organizations": expected}


def test_revoked_membership_disappears_during_an_existing_session(browser, seeded):
    from organizations.models import Membership

    assert login(browser, "multi").status_code == 200
    Membership.objects.filter(user__username="multi", org_id=ORG_B_ID).update(is_active=False)
    response = browser.get(f"{AUTH}session/")
    assert response.status_code == 200
    assert response.json() == {
        "organizations": [{"id": ORG_A_ID, "name": "새봄유통", "role": "SALES"}]
    }


def test_login_rotates_session_and_csrf_and_logout_rejects_stale_token(browser, seeded):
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
    assert_problem(browser.get(f"{AUTH}session/"), 403, "AUTH_REQUIRED")
    assert_problem(
        browser.post(f"{AUTH}logout/", headers={"X-CSRFToken": fresh_token}),
        403,
        "AUTH_REQUIRED",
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
        "organizations": [{"id": ORG_A_ID, "name": "편집한 회사 이름", "role": "ADMIN"}]
    }
