"""Tri-state vision capability detection for the active chat model."""

from __future__ import annotations

import http.client
import json
import logging
import threading
import time
import urllib.error
from typing import Any

from app.core.config import get_settings
from app.core.runtime import RuntimeSettings
from app.services.provider import fetch_provider_models_raw

logger = logging.getLogger(__name__)

_CACHE_TTL_SECONDS = 600.0
_ERROR_CACHE_TTL_SECONDS = 60.0
_DISCOVERY_TIMEOUT_SECONDS = 3.0
_MAX_CACHE_ENTRIES = 256

_cache_lock = threading.Lock()
_cache: dict[tuple[str, str], tuple[bool | None, float]] = {}


def clear_vision_support_cache() -> None:
    """Clear cached provider vision-capability lookups."""
    with _cache_lock:
        _cache.clear()


def _extract_input_modalities(item: dict[str, Any]) -> list[str] | None:
    candidates: list[Any] = []
    architecture = item.get("architecture")
    if isinstance(architecture, dict):
        candidates.append(architecture.get("input_modalities"))
    candidates.append(item.get("input_modalities"))
    modalities = item.get("modalities")
    if isinstance(modalities, dict):
        candidates.append(modalities.get("input"))

    for raw in candidates:
        if not isinstance(raw, (list, tuple, set)):
            continue
        cleaned = [
            entry.strip().lower()
            for entry in raw
            if isinstance(entry, str) and entry.strip()
        ]
        if cleaned:
            return cleaned
    return None


def _match_model_entry(rows: list[Any], model_name: str) -> dict[str, Any] | None:
    lowered = model_name.lower()
    case_match: dict[str, Any] | None = None
    for item in rows:
        if not isinstance(item, dict):
            continue
        model_id = str(item.get("id") or item.get("name") or "").strip()
        if not model_id:
            continue
        if model_id == model_name:
            return item
        if case_match is None and model_id.lower() == lowered:
            case_match = item
    return case_match


def _detect_from_models_rows(rows: list[Any], model_name: str) -> bool | None:
    entry = _match_model_entry(rows, model_name)
    if entry is None:
        return None
    modalities = _extract_input_modalities(entry)
    if modalities is None:
        return None
    return "image" in modalities


def _store_cache(key: tuple[str, str], value: bool | None, ttl: float) -> None:
    expires_at = time.monotonic() + ttl
    with _cache_lock:
        if len(_cache) >= _MAX_CACHE_ENTRIES and key not in _cache:
            now = time.monotonic()
            expired = [k for k, (_, exp) in _cache.items() if exp <= now]
            for k in expired:
                _cache.pop(k, None)
            if len(_cache) >= _MAX_CACHE_ENTRIES:
                _cache.pop(next(iter(_cache)), None)
        _cache[key] = (value, expires_at)


def model_supports_vision(runtime: RuntimeSettings) -> bool | None:
    """Return True if the active model accepts image inputs, False if text-only, None if unknown."""
    override = get_settings().model_supports_vision
    if override == "true":
        return True
    if override == "false":
        return False

    model_path = runtime.model_path.strip()
    model_name = runtime.model_name.strip()
    if not model_path or not model_name:
        return None

    cache_key = (model_path, model_name)
    now = time.monotonic()
    with _cache_lock:
        cached = _cache.get(cache_key)
        if cached is not None and now < cached[1]:
            return cached[0]

    timeout = min(_DISCOVERY_TIMEOUT_SECONDS, max(1.0, runtime.model_health_timeout_seconds))
    try:
        rows = fetch_provider_models_raw(runtime, timeout=timeout)
    except (
        urllib.error.URLError,
        http.client.HTTPException,
        TimeoutError,
        ValueError,
        json.JSONDecodeError,
        OSError,
    ) as exc:
        logger.debug(
            "Could not detect vision capability for model %s (%s)",
            model_name,
            type(exc).__name__,
        )
        _store_cache(cache_key, None, _ERROR_CACHE_TTL_SECONDS)
        return None

    result = _detect_from_models_rows(rows, model_name)
    _store_cache(cache_key, result, _CACHE_TTL_SECONDS)
    return result
