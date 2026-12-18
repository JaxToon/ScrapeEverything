from .conftest import SCHEMA, create_project


def test_project_crud(client):
    p = create_project(client, schema=None, url="https://Example.com/list?page=1")
    assert p["origin"] == "https://example.com"
    assert p["schema"]["fields"] == []
    assert client.get("/api/projects").json()[0]["id"] == p["id"]

    r = client.put(f"/api/projects/{p['id']}", json={"name": "Renamed", "schema": SCHEMA})
    assert r.status_code == 200
    body = r.json()
    assert body["name"] == "Renamed"
    assert [f["name"] for f in body["schema"]["fields"]] == ["title", "price", "url"]
    assert body["schema"]["pagination"]["max_pages"] == 5

    # replacing the schema replaces the fields
    smaller = {**SCHEMA, "fields": SCHEMA["fields"][:1], "record_key_field": None}
    assert len(client.put(f"/api/projects/{p['id']}", json={"schema": smaller}).json()["schema"]["fields"]) == 1

    assert client.delete(f"/api/projects/{p['id']}").status_code == 204
    assert client.get(f"/api/projects/{p['id']}").status_code == 404


def test_project_validation(client):
    bad_url = client.post("/api/projects", json={"name": "x", "start_url": "javascript:alert(1)"})
    assert bad_url.status_code == 422 and bad_url.json()["error"]["code"] == "validation_error"
    assert client.post("/api/projects", json={"name": "x", "start_url": "file:///c:/x"}).status_code == 422
    assert client.post("/api/projects", json={"name": "", "start_url": "https://a.com"}).status_code == 422
    assert client.post("/api/projects", json={"name": "x", "start_url": "https://a.com", "evil": 1}).status_code == 422

    p = create_project(client, schema=None)
    dup = {**SCHEMA, "fields": [SCHEMA["fields"][0], {**SCHEMA["fields"][0], "name": "TITLE"}], "record_key_field": None}
    assert client.put(f"/api/projects/{p['id']}", json={"schema": dup}).status_code == 422
    no_item = {**SCHEMA, "item_selector": None}
    assert client.put(f"/api/projects/{p['id']}", json={"schema": no_item}).status_code == 422
    bad_key = {**SCHEMA, "record_key_field": "title"}
    assert client.put(f"/api/projects/{p['id']}", json={"schema": bad_key}).status_code == 422
    reserved = {**SCHEMA, "fields": [{**SCHEMA["fields"][0], "name": "_source_url"}], "record_key_field": None}
    assert client.put(f"/api/projects/{p['id']}", json={"schema": reserved}).status_code == 422
    too_many_pages = {**SCHEMA, "pagination": {"max_pages": 51}}
    assert client.put(f"/api/projects/{p['id']}", json={"schema": too_many_pages}).status_code == 422


def test_entitlements_development_unlocks_everything(client):
    e = client.get("/api/entitlements").json()
    assert e["plan"] == "development" and e["max_saved_projects"] is None
    assert e["xlsx_export_enabled"] and e["pagination_enabled"]


def test_free_plan_limits_saved_projects(make_client):
    c = make_client(entitlement_provider="free")
    assert c.get("/api/entitlements").json()["max_saved_projects"] == 3
    for i in range(3):
        assert c.post("/api/projects", json={"name": f"p{i}", "start_url": "https://a.com"}).status_code == 201
    r = c.post("/api/projects", json={"name": "p4", "start_url": "https://a.com"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "entitlement_required"
