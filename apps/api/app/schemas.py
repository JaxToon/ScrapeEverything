"""Pydantic request/response models. Mirrors packages/contracts/src/api.ts."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from .core.entitlements import HARD_MAX_PAGES

FieldType = Literal["text", "link", "image"]
RunStatus = Literal["queued", "running", "completed", "cancelled", "failed", "partial"]
TERMINAL_STATUSES = {"completed", "cancelled", "failed", "partial"}
FIELD_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _\-]{0,63}$")
MAX_VALUE_CHARS = 10_000


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


def validate_http_url(v: str) -> str:
    parts = urlsplit(v)
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        raise ValueError("must be an http(s) URL")
    return v


HttpUrlStr = Annotated[str, AfterValidator(validate_http_url)]


def origin_of(url: str) -> str:
    p = urlsplit(url)
    return f"{p.scheme}://{p.netloc}".lower()


# ---------- projects ----------


class FieldDef(Strict):
    name: str = Field(min_length=1, max_length=64)
    field_type: FieldType
    selector: str = Field(min_length=1, max_length=2000)
    relative_to_item: bool = True
    explanation: str | None = Field(default=None, max_length=1000)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not FIELD_NAME_RE.match(v):
            raise ValueError("letters, digits, space, '_' or '-'; must not start with '_'")
        return v


class PaginationConfig(Strict):
    next_selector: str | None = Field(default=None, max_length=2000)
    max_pages: int = Field(default=5, ge=1, le=HARD_MAX_PAGES)
    delay_ms: int = Field(default=1500, ge=500, le=30_000)


class ExtractionSchema(Strict):
    item_selector: str | None = Field(default=None, max_length=2000)
    fields: list[FieldDef] = Field(default_factory=list, max_length=50)
    record_key_field: str | None = None
    pagination: PaginationConfig = Field(default_factory=PaginationConfig)

    @model_validator(mode="after")
    def _consistent(self) -> ExtractionSchema:
        names = [f.name.lower() for f in self.fields]
        if len(names) != len(set(names)):
            raise ValueError("field names must be unique")
        if self.record_key_field is not None:
            match = [f for f in self.fields if f.name == self.record_key_field]
            if not match or match[0].field_type != "link":
                raise ValueError("record_key_field must name a link field")
        if self.item_selector is None and any(f.relative_to_item for f in self.fields):
            raise ValueError("relative fields require an item_selector")
        return self


class ProjectCreate(Strict):
    name: str = Field(min_length=1, max_length=120)
    start_url: HttpUrlStr = Field(max_length=2000)
    description: str | None = Field(default=None, max_length=2000)


class ProjectUpdate(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    start_url: HttpUrlStr | None = Field(default=None, max_length=2000)
    description: str | None = Field(default=None, max_length=2000)
    extraction_schema: ExtractionSchema | None = Field(default=None, alias="schema")

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, populate_by_name=True)


class ProjectOut(BaseModel):
    id: str
    name: str
    start_url: str
    origin: str
    description: str | None
    created_at: datetime
    updated_at: datetime
    schema_: ExtractionSchema = Field(serialization_alias="schema")
    run_count: int = 0


# ---------- pairing ----------


class PairingCodeOut(BaseModel):
    code: str
    expires_at: datetime


class PairRequest(Strict):
    code: str = Field(min_length=4, max_length=32)


class PairResponse(BaseModel):
    token: str


class PairingStatus(BaseModel):
    paired: bool
    paired_at: datetime | None


# ---------- runs ----------


class CleanupOptions(Strict):
    remove_tracking_params: bool = False
    required_fields: list[str] = Field(default_factory=list, max_length=50)

    @property
    def is_advanced(self) -> bool:
        return self.remove_tracking_params or bool(self.required_fields)


class RunCreate(Strict):
    project_id: str = Field(min_length=1, max_length=64)
    max_pages: int = Field(default=1, ge=1, le=HARD_MAX_PAGES)
    delay_ms: int = Field(default=1500, ge=500, le=30_000)
    start_url: HttpUrlStr = Field(max_length=4000)
    cleanup: CleanupOptions = Field(default_factory=CleanupOptions)


class RunUpdate(Strict):
    status: RunStatus | None = None
    pages_visited: int | None = Field(default=None, ge=0, le=10_000)
    error_code: str | None = Field(default=None, max_length=64)
    error_message: str | None = Field(default=None, max_length=2000)


class RunOut(BaseModel):
    id: str
    project_id: str
    project_name: str
    status: RunStatus
    cancel_requested: bool
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    updated_at: datetime
    pages_visited: int
    records_found: int
    duplicates_skipped: int
    rows_dropped: int
    error_code: str | None
    error_message: str | None
    config: dict


class RecordIn(Strict):
    data: dict[str, str | None] = Field(max_length=50)
    source_url: HttpUrlStr = Field(max_length=4000)
    page_number: int = Field(ge=1, le=10_000)

    @field_validator("data")
    @classmethod
    def _values(cls, v: dict[str, str | None]) -> dict[str, str | None]:
        for value in v.values():
            if value is not None and len(value) > MAX_VALUE_CHARS:
                raise ValueError(f"values are limited to {MAX_VALUE_CHARS} characters")
        return v


class RecordBatch(Strict):
    records: list[RecordIn] = Field(min_length=1)


class BatchResult(BaseModel):
    accepted: int
    duplicates: int
    dropped: int
    records_found: int
    cancel_requested: bool


class RecordOut(BaseModel):
    id: int
    record_key: str
    source_url: str
    page_number: int
    scraped_at: datetime
    data: dict[str, str | None]


class RecordPage(BaseModel):
    total: int
    offset: int
    limit: int
    columns: list[str]
    items: list[RecordOut]
