"""Record normalization and deterministic deduplication keys."""

from __future__ import annotations

import hashlib
import json
import re
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

_WS = re.compile(r"\s+")
_INVISIBLE = re.compile("[​‌‍⁠﻿]")
TRACKING_PARAMS = {"fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid", "igshid", "yclid"}


def normalize_value(value: str | None) -> str | None:
    """Collapse whitespace, drop zero-width characters; empty becomes None."""
    if value is None:
        return None
    cleaned = _WS.sub(" ", _INVISIBLE.sub("", value)).strip()
    return cleaned or None


def canonical_url(url: str | None, remove_tracking: bool = False) -> str | None:
    """Lower-case scheme/host, drop default ports and fragments, optionally tracking params."""
    if not url:
        return None
    parts = urlsplit(url.strip())
    if parts.scheme.lower() not in {"http", "https"} or not parts.hostname:
        return url.strip() or None
    scheme = parts.scheme.lower()
    host = parts.hostname.lower()
    port = parts.port
    netloc = host if port is None or (scheme, port) in {("http", 80), ("https", 443)} else f"{host}:{port}"
    query = parts.query
    if remove_tracking:
        kept = [
            (k, v)
            for k, v in parse_qsl(query, keep_blank_values=True)
            if not k.lower().startswith("utm_") and k.lower() not in TRACKING_PARAMS
        ]
        query = urlencode(kept)
    return urlunsplit((scheme, netloc, parts.path or "/", query, ""))


def normalize_record(
    data: dict[str, str | None], fields: list[dict], remove_tracking: bool = False
) -> dict[str, str | None]:
    """Return a record with every schema field present, in schema order."""
    out: dict[str, str | None] = {}
    for f in fields:
        value = normalize_value(data.get(f["name"]))
        if value is not None and f["field_type"] in {"link", "image"}:
            value = canonical_url(value, remove_tracking)
        out[f["name"]] = value
    return out


def record_key(data: dict[str, str | None], key_field: str | None) -> str:
    """Canonical record URL when the schema names one and it is present, else a stable hash."""
    if key_field and data.get(key_field):
        url = data[key_field]
        if len(url) <= 100:
            return f"url:{url}"
        return "url#" + hashlib.sha256(url.encode()).hexdigest()
    payload = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return "hash:" + hashlib.sha256(payload.encode()).hexdigest()
