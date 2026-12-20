from datetime import timedelta

from app.models import ScrapeRun, utcnow

from .conftest import EXT_HEADERS, SCHEMA, create_project, start_run


def rec(title, url=None, price="Rp 10.000", page=1):
    return {
        "data": {"title": title, "price": price, "url": url},
        "source_url": "http://localhost:8000/products.html",
        "page_number": page,
    }


def test_run_lifecycle_with_normalization_and_dedup(client, ext):
    p = create_project(client)
    r = start_run(client, ext, p["id"])
    assert r.status_code == 201, r.text
    run = r.json()
    assert run["status"] == "running" and run["config"]["fields"][0]["name"] == "title"

    batch = [
        rec("  Blue\n  Mug ", "http://LOCALHOST:8000/p/1#reviews"),
        rec("Blue Mug again", "http://localhost:8000/p/1"),  # same canonical URL -> duplicate
        rec("Red Mug", "http://localhost:8000/p/2"),
        rec("", None, price="   "),  # all empty -> dropped
    ]
    b = client.post(f"/api/runs/{run['id']}/records:batch", json={"records": batch}, headers=ext).json()
    assert b == {"accepted": 2, "duplicates": 1, "dropped": 1, "records_found": 2, "cancel_requested": False}

    # cross-batch duplicate
    b2 = client.post(f"/api/runs/{run['id']}/records:batch", json={"records": [rec("x", "http://localhost:8000/p/2")]}, headers=ext)
    assert b2.json()["accepted"] == 0 and b2.json()["duplicates"] == 1

    done = client.patch(f"/api/runs/{run['id']}", json={"status": "completed", "pages_visited": 1}, headers=ext).json()
    assert done["status"] == "completed" and done["finished_at"] and done["duplicates_skipped"] == 2

    page = client.get(f"/api/runs/{run['id']}/records").json()
    assert page["total"] == 2 and page["columns"] == ["title", "price", "url"]
    first = page["items"][0]
    assert first["data"] == {"title": "Blue Mug", "price": "Rp 10.000", "url": "http://localhost:8000/p/1"}
    assert first["page_number"] == 1 and first["source_url"].startswith("http://localhost:8000")

    # terminal runs reject further writes
    late = client.post(f"/api/runs/{run['id']}/records:batch", json={"records": [rec("z", "http://localhost:8000/p/9")]}, headers=ext)
    assert late.status_code == 409
    assert client.patch(f"/api/runs/{run['id']}", json={"status": "running"}, headers=ext).status_code == 409


def test_hash_key_when_no_record_url(client, ext):
    p = create_project(client, schema={**SCHEMA, "record_key_field": None})
    run = start_run(client, ext, p["id"]).json()
    recs = [rec("A", "http://localhost:8000/c"), rec("B", "http://localhost:8000/c"), rec("A", "http://localhost:8000/c")]
    b = client.post(f"/api/runs/{run['id']}/records:batch", json={"records": recs}, headers=ext).json()
    assert b["accepted"] == 2 and b["duplicates"] == 1


def test_completed_with_zero_records_becomes_failed(client, ext):
    p = create_project(client)
    run = start_run(client, ext, p["id"]).json()
    r = client.patch(f"/api/runs/{run['id']}", json={"status": "completed"}, headers=ext).json()
    assert r["status"] == "failed" and r["error_code"] == "no_records"


def test_batch_validation(make_client):
    c = make_client(max_batch_records=2)
    h = dict(EXT_HEADERS)
    p = create_project(c)
    run = start_run(c, h, p["id"]).json()
    url = f"/api/runs/{run['id']}/records:batch"
    assert c.post(url, json={"records": [rec(str(i)) for i in range(3)]}, headers=h).status_code == 413
    unknown = {"data": {"nope": "x"}, "source_url": "http://localhost:8000/", "page_number": 1}
    r = c.post(url, json={"records": [unknown]}, headers=h)
    assert r.status_code == 422 and r.json()["error"]["code"] == "unknown_field"
    bad_url = {**rec("a"), "source_url": "chrome://settings"}
    assert c.post(url, json={"records": [bad_url]}, headers=h).status_code == 422
    huge = rec("x" * 10_001)
    assert c.post(url, json={"records": [huge]}, headers=h).status_code == 422


def test_run_creation_rules(client, ext):
    empty = create_project(client, schema=None)
    assert start_run(client, ext, empty["id"]).json()["error"]["code"] == "schema_empty"
    p = create_project(client)
    other = start_run(client, ext, p["id"], start_url="https://elsewhere.example/")
    assert other.status_code == 422 and other.json()["error"]["code"] == "origin_mismatch"
    assert start_run(client, ext, p["id"], max_pages=51).status_code == 422
    assert start_run(client, ext, "missing").status_code == 404

    first = start_run(client, ext, p["id"])
    assert first.status_code == 201
    second = start_run(client, ext, p["id"])
    assert second.status_code == 409 and second.json()["error"]["code"] == "run_in_progress"


def test_abandoned_run_is_closed_when_new_run_starts(client, ext):
    p = create_project(client)
    old = start_run(client, ext, p["id"]).json()
    with client.app.state.db.sessions.begin() as s:
        s.get(ScrapeRun, old["id"]).updated_at = utcnow() - timedelta(minutes=5)
    assert start_run(client, ext, p["id"]).status_code == 201
    assert client.get(f"/api/runs/{old['id']}").json()["error_code"] == "abandoned"


def test_cancel_running_run_is_signalled_to_extension(client, ext):
    p = create_project(client)
    run = start_run(client, ext, p["id"]).json()
    c = client.post(f"/api/runs/{run['id']}/cancel").json()
    assert c["status"] == "running" and c["cancel_requested"] is True
    b = client.post(f"/api/runs/{run['id']}/records:batch", json={"records": [rec("A", "http://localhost:8000/1")]}, headers=ext)
    assert b.json()["cancel_requested"] is True
    final = client.patch(f"/api/runs/{run['id']}", json={"status": "cancelled"}, headers=ext).json()
    assert final["status"] == "cancelled" and final["records_found"] == 1


def test_cancel_stale_run_finalizes_immediately(client, ext):
    p = create_project(client)
    run = start_run(client, ext, p["id"]).json()
    with client.app.state.db.sessions.begin() as s:
        s.get(ScrapeRun, run["id"]).updated_at = utcnow() - timedelta(minutes=1)
    c = client.post(f"/api/runs/{run['id']}/cancel").json()
    assert c["status"] == "cancelled"


def test_free_plan_gates_pagination_cleanup_history_xlsx(make_client):
    c = make_client(entitlement_provider="free")
    h = dict(EXT_HEADERS)
    p = create_project(c)
    r = start_run(c, h, p["id"], max_pages=3)
    assert r.status_code == 403 and r.json()["error"]["code"] == "entitlement_required"
    r = start_run(c, h, p["id"], cleanup={"remove_tracking_params": True})
    assert r.status_code == 403
    run1 = start_run(c, h, p["id"]).json()
    c.post(f"/api/runs/{run1['id']}/records:batch", json={"records": [rec("A", "http://localhost:8000/1")]}, headers=h)
    c.patch(f"/api/runs/{run1['id']}", json={"status": "completed"}, headers=h)
    run2 = start_run(c, h, p["id"]).json()
    runs = c.get("/api/runs").json()
    assert [x["id"] for x in runs] == [run2["id"]]
    assert c.get(f"/api/runs/{run1['id']}/export?format=xlsx").status_code == 403
    assert c.get(f"/api/runs/{run1['id']}/export?format=csv").status_code == 200


def test_advanced_cleanup(client, ext):
    p = create_project(client)
    run = start_run(
        client, ext, p["id"], cleanup={"remove_tracking_params": True, "required_fields": ["price"]}
    ).json()
    recs = [
        rec("A", "http://localhost:8000/p/1?utm_source=x&id=7"),
        rec("B", "http://localhost:8000/p/1?id=7&fbclid=abc"),  # same after cleanup -> duplicate
        rec("C", "http://localhost:8000/p/3", price=None),  # missing required -> dropped
    ]
    b = client.post(f"/api/runs/{run['id']}/records:batch", json={"records": recs}, headers=ext).json()
    assert (b["accepted"], b["duplicates"], b["dropped"]) == (1, 1, 1)
    item = client.get(f"/api/runs/{run['id']}/records").json()["items"][0]
    assert item["data"]["url"] == "http://localhost:8000/p/1?id=7"


def test_data_persists_across_restart_and_interrupted_runs_recover(make_client):
    c1 = make_client()
    h = dict(EXT_HEADERS)
    p = create_project(c1)
    done = start_run(c1, h, p["id"]).json()
    c1.post(f"/api/runs/{done['id']}/records:batch", json={"records": [rec("A", "http://localhost:8000/1")]}, headers=h)
    c1.patch(f"/api/runs/{done['id']}", json={"status": "completed"}, headers=h)
    p2 = create_project(c1)
    live = start_run(c1, h, p2["id"]).json()
    c1.post(f"/api/runs/{live['id']}/records:batch", json={"records": [rec("B", "http://localhost:8000/2")]}, headers=h)
    c1.__exit__(None, None, None)

    c2 = make_client()  # same data dir -> same database
    assert {x["id"] for x in c2.get("/api/projects").json()} == {p["id"], p2["id"]}
    assert c2.get(f"/api/runs/{done['id']}/records").json()["total"] == 1
    recovered = c2.get(f"/api/runs/{live['id']}").json()
    assert recovered["status"] == "partial" and recovered["error_code"] == "interrupted"
    # the extension is still recognised after a restart, with no setup step
    assert c2.get("/api/extension/whoami", headers=h).status_code == 200
