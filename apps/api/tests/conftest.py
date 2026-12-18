from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import DEFAULT_EXTENSION_ID, Settings
from app.main import create_app

EXT_ORIGIN = f"chrome-extension://{DEFAULT_EXTENSION_ID}"
DASH_ORIGIN = "http://127.0.0.1:8765"


def make_settings(tmp_path, **overrides) -> Settings:
    base = dict(
        data_dir=tmp_path / "data",
        extra_allowed_hosts="testserver",
        dashboard_dist=tmp_path / "no-dist",
        entitlement_provider="development",
    )
    base.update(overrides)
    return Settings(_env_file=None, **base)  # ignore a developer's .env


@pytest.fixture
def make_client(tmp_path):
    clients = []

    def _make(**overrides) -> TestClient:
        c = TestClient(create_app(make_settings(tmp_path, **overrides)))
        c.__enter__()
        clients.append(c)
        return c

    yield _make
    for c in clients:
        try:
            c.__exit__(None, None, None)
        except RuntimeError:
            pass  # already closed by the test


@pytest.fixture
def client(make_client) -> TestClient:
    return make_client()


def pair(client: TestClient) -> dict[str, str]:
    code = client.post("/api/pairing/code", headers={"Origin": DASH_ORIGIN}).json()["code"]
    token = client.post("/api/extension/pair", json={"code": code}, headers={"Origin": EXT_ORIGIN}).json()["token"]
    return {"Authorization": f"Bearer {token}", "Origin": EXT_ORIGIN}


@pytest.fixture
def ext(client) -> dict[str, str]:
    return pair(client)


SCHEMA = {
    "item_selector": "article.product-card",
    "record_key_field": "url",
    "fields": [
        {"name": "title", "field_type": "text", "selector": "h2", "relative_to_item": True},
        {"name": "price", "field_type": "text", "selector": ".price", "relative_to_item": True},
        {"name": "url", "field_type": "link", "selector": "h2 a", "relative_to_item": True},
    ],
    "pagination": {"next_selector": "a[rel=next]", "max_pages": 5, "delay_ms": 1000},
}


def create_project(client: TestClient, schema: dict | None = SCHEMA, url: str = "http://localhost:8000/products.html"):
    p = client.post("/api/projects", json={"name": "Shop", "start_url": url}).json()
    if schema is not None:
        r = client.put(f"/api/projects/{p['id']}", json={"schema": schema})
        assert r.status_code == 200, r.text
        p = r.json()
    return p


def start_run(client: TestClient, headers: dict, project_id: str, **extra):
    body = {"project_id": project_id, "start_url": "http://localhost:8000/products.html", "max_pages": 1}
    body.update(extra)
    return client.post("/api/runs", json=body, headers=headers)
