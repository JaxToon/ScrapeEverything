"""Project CRUD. A project stores the extraction schema built in the extension."""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..core.entitlements import Entitlements
from ..core.errors import AppError, not_found
from ..core.security import Caller, get_caller, require_dashboard
from ..models import Project, ProjectField, ScrapeRun, utcnow
from ..schemas import ExtractionSchema, PaginationConfig, ProjectCreate, ProjectOut, ProjectUpdate, origin_of
from .deps import get_db, get_entitlements

router = APIRouter(prefix="/api/projects")


def project_schema(p: Project) -> ExtractionSchema:
    return ExtractionSchema(
        item_selector=p.item_selector,
        record_key_field=p.record_key_field,
        pagination=PaginationConfig(**json.loads(p.pagination_json or "{}")),
        fields=[
            {
                "name": f.name,
                "field_type": f.field_type,
                "selector": f.selector,
                "relative_to_item": f.relative_to_item,
                "explanation": f.explanation,
            }
            for f in p.fields
        ],
    )


def project_out(p: Project, run_count: int = 0) -> ProjectOut:
    return ProjectOut(
        id=p.id,
        name=p.name,
        start_url=p.start_url,
        origin=p.origin,
        description=p.description,
        created_at=p.created_at,
        updated_at=p.updated_at,
        schema_=project_schema(p),
        run_count=run_count,
    )


def load_project(db: Session, project_id: str) -> Project:
    p = db.get(Project, project_id)
    if p is None:
        raise not_found("project")
    return p


@router.get("", response_model=list[ProjectOut], response_model_by_alias=True)
def list_projects(_: Caller = Depends(get_caller), db: Session = Depends(get_db)) -> list[ProjectOut]:
    counts = dict(db.execute(select(ScrapeRun.project_id, func.count()).group_by(ScrapeRun.project_id)).all())
    projects = db.scalars(select(Project).order_by(Project.updated_at.desc())).all()
    return [project_out(p, counts.get(p.id, 0)) for p in projects]


@router.post("", response_model=ProjectOut, status_code=201, response_model_by_alias=True)
def create_project(
    body: ProjectCreate,
    _: Caller = Depends(get_caller),
    db: Session = Depends(get_db),
    ent: Entitlements = Depends(get_entitlements),
) -> ProjectOut:
    if ent.max_saved_projects is not None:
        count = db.scalar(select(func.count()).select_from(Project)) or 0
        if count >= ent.max_saved_projects:
            raise AppError(
                403,
                "entitlement_required",
                f"Your plan allows {ent.max_saved_projects} saved projects. Delete one or upgrade to Pro.",
            )
    p = Project(name=body.name, start_url=body.start_url, origin=origin_of(body.start_url), description=body.description)
    db.add(p)
    db.commit()
    return project_out(p)


@router.get("/{project_id}", response_model=ProjectOut, response_model_by_alias=True)
def get_project(project_id: str, _: Caller = Depends(get_caller), db: Session = Depends(get_db)) -> ProjectOut:
    p = load_project(db, project_id)
    count = db.scalar(select(func.count()).select_from(ScrapeRun).where(ScrapeRun.project_id == p.id)) or 0
    return project_out(p, count)


@router.put("/{project_id}", response_model=ProjectOut, response_model_by_alias=True)
def update_project(
    project_id: str, body: ProjectUpdate, _: Caller = Depends(get_caller), db: Session = Depends(get_db)
) -> ProjectOut:
    p = load_project(db, project_id)
    if body.name is not None:
        p.name = body.name
    if body.start_url is not None:
        p.start_url = body.start_url
        p.origin = origin_of(body.start_url)
    if body.description is not None:
        p.description = body.description or None
    if body.extraction_schema is not None:
        s = body.extraction_schema
        p.item_selector = s.item_selector
        p.record_key_field = s.record_key_field
        p.pagination_json = s.pagination.model_dump_json()
        p.fields.clear()
        db.flush()
        for i, f in enumerate(s.fields):
            p.fields.append(
                ProjectField(
                    name=f.name,
                    field_type=f.field_type,
                    selector=f.selector,
                    relative_to_item=f.relative_to_item,
                    explanation=f.explanation,
                    position=i,
                )
            )
    p.updated_at = utcnow()
    db.commit()
    db.refresh(p)
    return project_out(p)


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, _: Caller = Depends(require_dashboard), db: Session = Depends(get_db)) -> None:
    db.delete(load_project(db, project_id))
    db.commit()
