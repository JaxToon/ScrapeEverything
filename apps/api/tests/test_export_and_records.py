import csv
import io
import json

from openpyxl import load_workbook

from app.services.export import safe_cell
from app.services.records import canonical_url, normalize_value, record_key

from .conftest import create_project, start_run

RECORDS = [
    {"data": {"title": "Café “Kopi” 東京", "price": "Rp 25.000", "url": "http://localhost:8000/p/1"}},
    {"data": {"title": "=HYPERLINK(\"http://x\")", "price": "-5", "url": "http://localhost:8000/p/2"}},
    {"data": {"title": "Plain", "price": None, "url": "http://localhost:8000/p/3"}},
]


def _run_with_records(client, ext):
    p = create_project(client)
    run = start_run(client, ext, p["id"]).json()
    batch = [{**r, "source_url": "http://localhost:8000/products.html", "page_number": 1} for r in RECORDS]
    client.post(f"/api/runs/{run['id']}/records:batch", json={"records": batch}, headers=ext)
    client.patch(f"/api/runs/{run['id']}", json={"status": "completed", "pages_visited": 1}, headers=ext)
    return run["id"]


def test_csv_export(client, ext):
    run_id = _run_with_records(client, ext)
    r = client.get(f"/api/runs/{run_id}/export?format=csv")
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]
    assert r.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"))))
    assert rows[0] == ["title", "price", "url", "_source_url", "_page_number", "_scraped_at"]
    assert rows[1][:3] == ["Café “Kopi” 東京", "Rp 25.000", "http://localhost:8000/p/1"]
    assert rows[2][0].startswith("'=")  # formula neutralised
    assert rows[2][1] == "-5"  # negative numbers untouched
    assert rows[3][1] == ""


def test_json_export(client, ext):
    run_id = _run_with_records(client, ext)
    body = json.loads(client.get(f"/api/runs/{run_id}/export?format=json").content)
    assert body["fields"] == ["title", "price", "url"] and body["status"] == "completed"
    assert len(body["records"]) == 3
    assert body["records"][0]["data"]["title"] == "Café “Kopi” 東京"
    assert body["records"][1]["data"]["title"].startswith("=")  # JSON keeps raw values


def test_xlsx_export(client, ext):
    run_id = _run_with_records(client, ext)
    r = client.get(f"/api/runs/{run_id}/export?format=xlsx")
    assert r.status_code == 200
    ws = load_workbook(io.BytesIO(r.content)).active
    rows = list(ws.iter_rows(values_only=True))
    assert rows[0][:3] == ("title", "price", "url")
    assert rows[1][0] == "Café “Kopi” 東京"
    assert rows[2][0].startswith("'=")
    assert len(rows) == 4


def test_export_rejects_unknown_format(client, ext):
    run_id = _run_with_records(client, ext)
    assert client.get(f"/api/runs/{run_id}/export?format=pdf").status_code == 422


def test_normalize_value():
    assert normalize_value("  a\n\t b ​ ") == "a b"
    assert normalize_value("   ") is None
    assert normalize_value(None) is None


def test_canonical_url():
    assert canonical_url("HTTPS://Example.COM:443/a?b=1#frag") == "https://example.com/a?b=1"
    assert canonical_url("http://example.com") == "http://example.com/"
    assert canonical_url("http://example.com:8080/x") == "http://example.com:8080/x"
    assert canonical_url("https://e.com/x?utm_source=a&gclid=2&q=1", remove_tracking=True) == "https://e.com/x?q=1"
    assert canonical_url("mailto:a@b.c") == "mailto:a@b.c"


def test_record_key_is_stable_and_order_independent():
    a = record_key({"x": "1", "y": "2"}, None)
    b = record_key({"y": "2", "x": "1"}, None)
    assert a == b and a.startswith("hash:")
    assert record_key({"u": "https://e.com/1"}, "u") == "url:https://e.com/1"
    assert record_key({"u": None, "t": "a"}, "u").startswith("hash:")
    assert len(record_key({"u": "https://e.com/" + "x" * 200}, "u")) <= 128


def test_safe_cell():
    assert safe_cell("=1+1") == "'=1+1"
    assert safe_cell("+62 812") == "'+62 812"
    assert safe_cell("@SUM") == "'@SUM"
    assert safe_cell("-12.5") == "-12.5"
    assert safe_cell("-x") == "'-x"
    assert safe_cell("normal") == "normal"
    assert safe_cell(3) == 3
