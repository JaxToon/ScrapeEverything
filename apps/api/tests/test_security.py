import pytest
from pydantic import ValidationError

from app.core.config import Settings

from .conftest import DASH_ORIGIN, EXT_ORIGIN, create_project, pair, start_run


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


def test_extension_write_endpoints_require_token(client):
    p = create_project(client)
    assert start_run(client, {}, p["id"]).status_code == 401
    assert start_run(client, {"Authorization": "Bearer wrong"}, p["id"]).status_code == 401
    assert client.post("/api/runs/x/records:batch", json={"records": []}).status_code in (401, 422)
    assert client.patch("/api/runs/x", json={"status": "completed"}).status_code == 401


def test_extension_origin_needs_token_even_for_reads(client):
    r = client.get("/api/projects", headers={"Origin": EXT_ORIGIN})
    assert r.status_code == 401


def test_pairing_flow_single_use_and_revocation(client):
    code = client.post("/api/pairing/code", headers={"Origin": DASH_ORIGIN}).json()["code"]
    assert len(code) == 8
    first = client.post("/api/extension/pair", json={"code": code.lower()})
    assert first.status_code == 200
    token = first.json()["token"]
    again = client.post("/api/extension/pair", json={"code": code})
    assert again.status_code == 400 and again.json()["error"]["code"] == "invalid_pairing_code"

    h = {"Authorization": f"Bearer {token}", "Origin": EXT_ORIGIN}
    assert client.get("/api/extension/whoami", headers=h).status_code == 200
    assert client.get("/api/pairing/status").json()["paired"] is True

    assert client.delete("/api/pairing", headers={"Origin": DASH_ORIGIN}).status_code == 204
    assert client.get("/api/extension/whoami", headers=h).status_code == 401


def test_pairing_code_invalidated_after_failed_attempts(client):
    code = client.post("/api/pairing/code").json()["code"]
    for _ in range(5):
        assert client.post("/api/extension/pair", json={"code": "WRONGCODE"}).status_code == 400
    assert client.post("/api/extension/pair", json={"code": code}).status_code == 400


def test_pairing_code_expires(make_client):
    c = make_client(pairing_code_ttl_seconds=0)
    code = c.post("/api/pairing/code").json()["code"]
    import time

    time.sleep(0.01)
    assert c.post("/api/extension/pair", json={"code": code}).status_code == 400


def test_dashboard_only_endpoints_refuse_extension(client):
    h = pair(client)
    assert client.post("/api/pairing/code", headers=h).status_code == 403
    assert client.get("/api/settings", headers=h).status_code == 403
    p = create_project(client)
    assert client.delete(f"/api/projects/{p['id']}", headers=h).status_code == 403


def test_errors_have_stable_shape(client):
    r = client.get("/api/projects/doesnotexist")
    assert r.status_code == 404
    assert r.json() == {"error": {"code": "project_not_found", "message": "The project does not exist."}}
