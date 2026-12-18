"""Runs: creation, status/progress, record batches, cancellation, preview and export."""

from __future__ import annotations

import json
import re
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..core.entitlements import Entitlements
from ..core.errors import AppError, not_found
from ..core.security import Caller, get_caller, require_dashboard, require_extension
from ..models import ScrapedRecord, ScrapeRun, utcnow
from ..schemas import (
    TERMINAL_STATUSES,
    BatchResult,
    RecordBatch,
    RecordOut,
    RecordPage,
    RunCreate,
    RunOut,
    RunUpdate,
    origin_of,
)
from ..services import export as exporter
from ..services.records import normalize_record, record_key
from .deps import get_db, get_entitlements
from .projects import load_project

router = APIRouter(prefix="/api/runs")

STALE_AFTER = timedelta(seconds=30)  # a running run with no updates for this long has no live runner
ALLOWED_TRANSITIONS = {
    "queued": {"running", "cancelled", "failed"},
    "running": {"running", "completed", "cancelled", "failed", "partial"},
}


def run_out(r: ScrapeRun) -> RunOut:
    return RunOut(
        id=r.id,
        project_id=r.project_id,
        project_name=r.project.name,
        status=r.status,
        cancel_requested=r.cancel_requested,
        created_at=r.created_at,
        started_at=r.started_at,
        finished_at=r.finished_at,
        updated_at=r.updated_at,
        pages_visited=r.pages_visited,
        records_found=r.records_found,
        duplicates_skipped=r.duplicates_skipped,
        rows_dropped=r.rows_dropped,
        error_code=r.error_code,
        error_message=r.error_message,
        config=json.loads(r.run_config_json or "{}"),
    )


def load_run(db: Session, run_id: str) -> ScrapeRun:
    r = db.get(ScrapeRun, run_id)
    if r is None:
        raise not_found("run")
    return r


def finish(r: ScrapeRun, status: str) -> None:
    now = utcnow()
    if status == "completed" and r.records_found == 0:
        status = "failed"
        r.error_code = r.error_code or "no_records"
        r.error_message = r.error_message or "The run finished without extracting any records."
    r.status = status
    r.finished_at = now
    r.updated_at = now


def recover_interrupted_runs(db: Session) -> int:
    """At startup, runs left queued/running cannot still be progressing."""
    runs = db.scalars(select(ScrapeRun).where(ScrapeRun.status.in_(["queued", "running"]))).all()
    for r in runs:
        r.error_code = "interrupted"
        r.error_message = "The local API stopped while this run was in progress."
        finish(r, "partial" if r.records_found > 0 else "failed")
    db.commit()
    return len(runs)


@router.post("", response_model=RunOut, status_code=201)
def create_run(
    body: RunCreate,
    _: Caller = Depends(require_extension),
    db: Session = Depends(get_db),
    ent: Entitlements = Depends(get_entitlements),
) -> RunOut:
    p = load_project(db, body.project_id)
    if not p.fields:
        raise AppError(422, "schema_empty", "Add at least one field to the project before running.")
    if origin_of(body.start_url) != p.origin:
        raise AppError(
            422, "origin_mismatch", f"This project targets {p.origin}; the page is on {origin_of(body.start_url)}."
        )
    if body.max_pages > 1 and not ent.pagination_enabled:
        raise AppError(403, "entitlement_required", "Pagination is a Pro feature.")
    if body.max_pages > ent.max_pages_per_run:
        raise AppError(403, "entitlement_required", f"Your plan allows up to {ent.max_pages_per_run} pages per run.")
    if body.cleanup.is_advanced and not ent.advanced_cleanup_enabled:
        raise AppError(403, "entitlement_required", "Advanced cleanup is a Pro feature.")
    names = [f.name for f in p.fields]
    unknown = set(body.cleanup.required_fields) - set(names)
    if unknown:
        raise AppError(422, "unknown_field", f"Unknown required fields: {', '.join(sorted(unknown))}")

    active = db.scalars(
        select(ScrapeRun).where(ScrapeRun.project_id == p.id, ScrapeRun.status.in_(["queued", "running"]))
    ).all()
    for r in active:
        if utcnow() - r.updated_at < STALE_AFTER:
            raise AppError(409, "run_in_progress", "This project already has a run in progress.")
        r.error_code, r.error_message = "abandoned", "No progress was reported by the extension."
        finish(r, "partial" if r.records_found else "failed")

    pagination = json.loads(p.pagination_json or "{}")
    config = {
        "start_url": body.start_url,
        "max_pages": body.max_pages,
        "delay_ms": body.delay_ms,
        "cleanup": body.cleanup.model_dump(),
        "item_selector": p.item_selector,
        "record_key_field": p.record_key_field,
        "next_selector": pagination.get("next_selector"),
        "fields": [
            {"name": f.name, "field_type": f.field_type, "selector": f.selector, "relative_to_item": f.relative_to_item}
            for f in p.fields
        ],
    }
    now = utcnow()
    r = ScrapeRun(project_id=p.id, status="running", started_at=now, updated_at=now, run_config_json=json.dumps(config))
    db.add(r)
    db.commit()
    return run_out(r)


@router.get("", response_model=list[RunOut])
def list_runs(
    project_id: str | None = Query(default=None, max_length=64),
    _: Caller = Depends(get_caller),
    db: Session = Depends(get_db),
    ent: Entitlements = Depends(get_entitlements),
) -> list[RunOut]:
    q = select(ScrapeRun).order_by(ScrapeRun.created_at.desc())
    if project_id:
        q = q.where(ScrapeRun.project_id == project_id)
    runs = db.scalars(q.limit(500)).all()
    if not ent.run_history_enabled:  # keep only the latest run per project
        seen: set[str] = set()
        runs = [r for r in runs if not (r.project_id in seen or seen.add(r.project_id))]
    return [run_out(r) for r in runs]


@router.get("/{run_id}", response_model=RunOut)
def get_run(run_id: str, _: Caller = Depends(get_caller), db: Session = Depends(get_db)) -> RunOut:
    return run_out(load_run(db, run_id))


@router.patch("/{run_id}", response_model=RunOut)
def update_run(
    run_id: str, body: RunUpdate, _: Caller = Depends(require_extension), db: Session = Depends(get_db)
) -> RunOut:
    r = load_run(db, run_id)
    if r.status in TERMINAL_STATUSES:
        raise AppError(409, "run_not_active", f"The run is already {r.status}.")
    if body.pages_visited is not None:
        r.pages_visited = max(r.pages_visited, body.pages_visited)
    if body.error_code is not None:
        r.error_code = body.error_code
    if body.error_message is not None:
        r.error_message = body.error_message
    if body.status is not None and body.status != r.status:
        if body.status not in ALLOWED_TRANSITIONS.get(r.status, set()):
            raise AppError(409, "invalid_transition", f"Cannot move a {r.status} run to {body.status}.")
        if body.status in TERMINAL_STATUSES:
            finish(r, body.status)
        else:
            r.status = body.status
    r.updated_at = utcnow()
    db.commit()
    return run_out(r)


@router.post("/{run_id}/records:batch", response_model=BatchResult)
def append_records(
    run_id: str,
    body: RecordBatch,
    request: Request,
    _: Caller = Depends(require_extension),
    db: Session = Depends(get_db),
) -> BatchResult:
    limit = request.app.state.settings.max_batch_records
    if len(body.records) > limit:
        raise AppError(413, "batch_too_large", f"Send at most {limit} records per batch.")
    r = load_run(db, run_id)
    if r.status != "running":
        raise AppError(409, "run_not_active", f"The run is {r.status}; records are no longer accepted.")
    config = json.loads(r.run_config_json)
    fields = config["fields"]
    names = {f["name"] for f in fields}
    cleanup = config.get("cleanup", {})
    required = cleanup.get("required_fields", [])
    key_field = config.get("record_key_field")

    prepared: dict[str, tuple] = {}
    duplicates = dropped = 0
    for rec in body.records:
        unknown = set(rec.data) - names
        if unknown:
            raise AppError(422, "unknown_field", f"Unknown fields in record: {', '.join(sorted(unknown))}")
        data = normalize_record(rec.data, fields, cleanup.get("remove_tracking_params", False))
        if all(v is None for v in data.values()) or any(data.get(n) is None for n in required):
            dropped += 1
            continue
        key = record_key(data, key_field)
        if key in prepared:
            duplicates += 1
            continue
        prepared[key] = (rec, data)

    existing = set()
    if prepared:
        existing = set(
            db.scalars(
                select(ScrapedRecord.record_key).where(
                    ScrapedRecord.run_id == r.id, ScrapedRecord.record_key.in_(list(prepared))
                )
            ).all()
        )
    now = utcnow()
    accepted = 0
    for key, (rec, data) in prepared.items():
        if key in existing:
            duplicates += 1
            continue
        db.add(
            ScrapedRecord(
                run_id=r.id,
                record_key=key,
                source_url=rec.source_url,
                page_number=rec.page_number,
                scraped_at=now,
                data_json=json.dumps(data, ensure_ascii=False),
            )
        )
        accepted += 1
    r.records_found += accepted
    r.duplicates_skipped += duplicates
    r.rows_dropped += dropped
    r.updated_at = now
    db.commit()
    return BatchResult(
        accepted=accepted,
        duplicates=duplicates,
        dropped=dropped,
        records_found=r.records_found,
        cancel_requested=r.cancel_requested,
    )


@router.post("/{run_id}/cancel", response_model=RunOut)
def cancel_run(run_id: str, _: Caller = Depends(get_caller), db: Session = Depends(get_db)) -> RunOut:
    r = load_run(db, run_id)
    if r.status in TERMINAL_STATUSES:
        return run_out(r)
    r.cancel_requested = True
    if r.status == "queued" or utcnow() - r.updated_at >= STALE_AFTER:
        r.error_code = r.error_code or "cancelled_by_user"
        finish(r, "cancelled")
    # Otherwise the extension sees cancel_requested and finalizes after its current step.
    db.commit()
    return run_out(r)


@router.delete("/{run_id}", status_code=204)
def delete_run(run_id: str, _: Caller = Depends(require_dashboard), db: Session = Depends(get_db)) -> None:
    r = load_run(db, run_id)
    if r.status in {"queued", "running"}:
        raise AppError(409, "run_not_finished", "Cancel the run before deleting it.")
    db.delete(r)
    db.commit()


def _records(db: Session, run_id: str, offset: int = 0, limit: int | None = None) -> list[ScrapedRecord]:
    q = select(ScrapedRecord).where(ScrapedRecord.run_id == run_id).order_by(ScrapedRecord.id).offset(offset)
    if limit is not None:
        q = q.limit(limit)
    return list(db.scalars(q).all())


@router.get("/{run_id}/records", response_model=RecordPage)
def list_records(
    run_id: str,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=500),
    _: Caller = Depends(get_caller),
    db: Session = Depends(get_db),
) -> RecordPage:
    r = load_run(db, run_id)
    total = db.scalar(select(func.count()).select_from(ScrapedRecord).where(ScrapedRecord.run_id == r.id)) or 0
    columns = [f["name"] for f in json.loads(r.run_config_json).get("fields", [])]
    items = [
        RecordOut(
            id=x.id,
            record_key=x.record_key,
            source_url=x.source_url,
            page_number=x.page_number,
            scraped_at=x.scraped_at,
            data=json.loads(x.data_json),
        )
        for x in _records(db, r.id, offset, limit)
    ]
    return RecordPage(total=total, offset=offset, limit=limit, columns=columns, items=items)


@router.get("/{run_id}/export")
def export_run(
    run_id: str,
    format: Literal["csv", "xlsx", "json"] = Query(...),
    _: Caller = Depends(get_caller),
    db: Session = Depends(get_db),
    ent: Entitlements = Depends(get_entitlements),
) -> Response:
    if format == "xlsx" and not ent.xlsx_export_enabled:
        raise AppError(403, "entitlement_required", "XLSX export is a Pro feature.")
    r = load_run(db, run_id)
    names = [f["name"] for f in json.loads(r.run_config_json).get("fields", [])]
    records = [
        {
            "data": json.loads(x.data_json),
            "source_url": x.source_url,
            "page_number": x.page_number,
            "scraped_at": x.scraped_at.isoformat(),
        }
        for x in _records(db, r.id)
    ]
    slug = re.sub(r"[^a-z0-9]+", "-", r.project.name.lower()).strip("-")[:40] or "project"
    filename = f"scoutscrape-{slug}-{r.id[:8]}.{format}"
    if format == "csv":
        content, media = exporter.to_csv(names, records), "text/csv; charset=utf-8"
    elif format == "xlsx":
        content = exporter.to_xlsx(names, records)
        media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        meta = {"run_id": r.id, "project": r.project.name, "status": r.status, "exported_at": utcnow().isoformat()}
        content, media = exporter.to_json(meta, names, records), "application/json"
    return Response(
        content, media_type=media, headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )
