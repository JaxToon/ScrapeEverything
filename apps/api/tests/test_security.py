import pytest
from pydantic import ValidationError

from app.core.config import Settings

from .conftest import DASH_ORIGIN, EXT_HEADERS, EXT_ORIGIN, create_project, start_run


def test_health_and_ready(client):
    assert client.get("/api/health").json()["status"] == "ok"
    assert client.get("/api/ready").json() == {"status": "ready"}


def test_settings_refuse_non_loopback_host():
    with pytest.raises(ValidationError):
        Settings(host="0.0.0.0")


def test_rejects_unknown_host_header(client):
    r = client.get("/api/health", headers={"Host": "evil.example:8765"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_host"


def test_rejects_foreign_origin(client):
    r = client.get("/api/projects", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "origin_not_allowed"


def test_rejects_cross_site_fetch_without_origin(client):
    r = client.get("/api/projects", headers={"Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403


def test_cors_preflight_allows_extension_origin_only(client):
    ok = client.options(
        "/api/runs",
        headers={
            "Origin": EXT_ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert ok.status_code == 200
    assert ok.headers["access-control-allow-origin"] == EXT_ORIGIN
    other = client.options(
        "/api/runs",
        headers={"Origin": "chrome-extension://someotherextensionidxxxxxxxxxxxxx", "Access-Control-Request-Method": "POST"},
    )
    assert other.status_code == 403


def test_payload_too_large(make_client):
    c = make_client(max_body_bytes=1000)
    r = c.post("/api/projects", content=b"x" * 2000, headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["error"]["code"] == "payload_too_large"


def test_extension_is_recognised_by_its_origin_without_pairing(client):
    r = client.get("/api/extension/whoami", headers=EXT_HEADERS)
    assert r.status_code == 200 and r.json()["connected"] is True
    # The extension can also read, e.g. to list projects in the side panel.
    assert client.get("/api/projects", headers=EXT_HEADERS).status_code == 200


def test_other_extensions_are_rejected(client):
    r = client.get("/api/extension/whoami", headers={"Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "origin_not_allowed"


def test_extension_write_endpoints_refuse_dashboard(client):
    p = create_project(client)
    for headers in ({}, {"Origin": DASH_ORIGIN}):
        r = start_run(client, headers, p["id"])
        assert r.status_code == 403 and r.json()["error"]["code"] == "extension_only"
        assert client.get("/api/extension/whoami", headers=headers).status_code == 403
    assert client.post("/api/runs/x/records:batch", json={"records": []}).status_code in (403, 422)
    assert client.patch("/api/runs/x", json={"status": "completed"}).status_code == 403


def test_pairing_endpoints_are_gone(client):
    assert client.post("/api/pairing/code").status_code in (404, 405)
    assert client.post("/api/extension/pair", json={"code": "ABCDEFGH"}, headers=EXT_HEADERS).status_code in (404, 405)


def test_migration_drops_old_pairing_token(make_client):
    from app.db import get_setting, set_setting

    c = make_client()
    with c.app.state.db.sessions() as s:  # simulate a database created by the pairing version
        set_setting(s, "extension_token_hash", "0" * 64)
        set_setting(s, "extension_paired_at", "2026-01-01T00:00:00+00:00")
        set_setting(s, "schema_version", "1")
        s.commit()
    c.__exit__(None, None, None)

    c2 = make_client()
    assert c2.get("/api/health").json()["schema_version"] == 2
    with c2.app.state.db.sessions() as s:
        assert get_setting(s, "extension_token_hash") is None
        assert get_setting(s, "extension_paired_at") is None


def test_dashboard_only_endpoints_refuse_extension(client):
    h = EXT_HEADERS
    assert client.get("/api/settings", headers=h).status_code == 403
    p = create_project(client)
    assert client.delete(f"/api/projects/{p['id']}", headers=h).status_code == 403


def test_errors_have_stable_shape(client):
    r = client.get("/api/projects/doesnotexist")
    assert r.status_code == 404
    assert r.json() == {"error": {"code": "project_not_found", "message": "The project does not exist."}}
