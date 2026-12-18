"""CSV / XLSX / JSON export. Cells that a spreadsheet would treat as formulas are escaped."""

from __future__ import annotations

import csv
import io
import json
import re
from collections.abc import Iterable

from openpyxl import Workbook

META_COLUMNS = ["_source_url", "_page_number", "_scraped_at"]
_FORMULA = re.compile(r"^(?:[=+@\t\r]|-(?![\d.]))")


def safe_cell(value):
    """Prefix values that start like a formula (=, +, @, tab, CR, or '-' not followed by a number)."""
    if isinstance(value, str) and _FORMULA.match(value):
        return "'" + value
    return value


def rows_for_export(field_names: list[str], records: Iterable[dict]) -> Iterable[list]:
    for r in records:
        data = r["data"]
        yield [data.get(n) for n in field_names] + [r["source_url"], r["page_number"], r["scraped_at"]]


def to_csv(field_names: list[str], records: Iterable[dict]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(field_names + META_COLUMNS)
    for row in rows_for_export(field_names, records):
        writer.writerow(["" if v is None else safe_cell(v) for v in row])
    return ("﻿" + buf.getvalue()).encode("utf-8")  # BOM so Excel detects UTF-8


def to_xlsx(field_names: list[str], records: Iterable[dict]) -> bytes:
    wb = Workbook(write_only=True)
    ws = wb.create_sheet("Records")
    ws.append(field_names + META_COLUMNS)
    for row in rows_for_export(field_names, records):
        ws.append([safe_cell(v) for v in row])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def to_json(meta: dict, field_names: list[str], records: Iterable[dict]) -> bytes:
    items = [
        {
            "data": {n: r["data"].get(n) for n in field_names},
            "source_url": r["source_url"],
            "page_number": r["page_number"],
            "scraped_at": r["scraped_at"],
        }
        for r in records
    ]
    return json.dumps({**meta, "fields": field_names, "records": items}, ensure_ascii=False, indent=2).encode()
