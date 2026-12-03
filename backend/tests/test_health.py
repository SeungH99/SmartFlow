from django.db import OperationalError, connection


def test_liveness_returns_success_without_database_access(client):
    response = client.get("/api/v1/health/live/")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_readiness_checks_database(client, db):
    response = client.get("/api/v1/health/ready/")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_readiness_reports_outage_without_database_details(client, monkeypatch):
    def unavailable():
        raise OperationalError("private connection details")

    monkeypatch.setattr(connection, "cursor", unavailable)
    response = client.get("/api/v1/health/ready/")
    assert response.status_code == 503
    assert response.headers["Content-Type"] == "application/problem+json"
    assert response.json()["code"] == "STORAGE_BUSY"
    assert "private connection details" not in response.content.decode()
