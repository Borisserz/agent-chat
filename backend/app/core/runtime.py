"""In-memory overlay of admin-managed settings on top of environment defaults."""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.secrets import decrypt_secret, encrypt_secret
from app.models.app_setting import AppSetting

RUNTIME_KEYS = (
    "model_api_key",
    "model_name",
    "model_path",
    "signup_enabled",
    "deleted_chat_retention_days",
    "system_prompt",
    "model_context_window",
    "model_temperature",
)
GRAPH_KEYS = {"model_api_key", "model_name", "model_path", "system_prompt", "model_temperature"}
SECRET_KEYS = {"model_api_key"}

_overrides: dict[str, str] = {}
_loaded_stamp: datetime | None = None
_last_sync_check: float = 0.0


def mark_runtime_sync_checked(now: float | None = None) -> None:
    """Record that runtime settings were synced with the database."""
    global _last_sync_check
    _last_sync_check = time.monotonic() if now is None else now


def invalidate_runtime_sync_ttl() -> None:
    """Force the next middleware check to hit the database."""
    global _last_sync_check
    _last_sync_check = 0.0


def runtime_sync_due(ttl_seconds: float, now: float | None = None) -> bool:
    """Return True when the runtime sync TTL has elapsed or been invalidated."""
    current = time.monotonic() if now is None else now
    return _last_sync_check <= 0.0 or (current - _last_sync_check) >= ttl_seconds


@dataclass(frozen=True)
class RuntimeSettings:
    model_api_key: str
    model_name: str
    model_path: str
    model_health_timeout_seconds: float
    signup_enabled: bool
    deleted_chat_retention_days: int
    deleted_chat_purge_interval_seconds: int
    message_max_length: int
    search_query_max_length: int
    chat_title_max_length: int
    folder_name_max_length: int
    generation_poll_interval_seconds: float
    stream_persist_interval_seconds: float
    system_prompt: str
    model_context_window: int
    model_temperature: float


def _as_bool(value: str, fallback: bool) -> bool:
    raw = value.strip().lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    return fallback


def _as_int(value: str, fallback: int) -> int:
    try:
        return max(1, int(value))
    except ValueError:
        return fallback


def _as_temperature(value: str, fallback: float) -> float:
    try:
        parsed = float(value)
    except ValueError:
        return fallback
    if parsed < 0 or parsed > 2:
        return fallback
    return parsed


def get_runtime() -> RuntimeSettings:
    """Return env settings merged with persisted admin overrides."""
    base = get_settings()
    retention = base.deleted_chat_retention_days
    if "deleted_chat_retention_days" in _overrides:
        retention = _as_int(_overrides["deleted_chat_retention_days"], retention)
    context_window = base.model_context_window
    if "model_context_window" in _overrides:
        context_window = _as_int(_overrides["model_context_window"], context_window)
    temperature = base.model_temperature
    if "model_temperature" in _overrides:
        temperature = _as_temperature(_overrides["model_temperature"], temperature)
    return RuntimeSettings(
        model_api_key=_overrides.get("model_api_key", base.model_api_key),
        model_name=_overrides.get("model_name", base.model_name),
        model_path=_overrides.get("model_path", base.model_path),
        model_health_timeout_seconds=base.model_health_timeout_seconds,
        signup_enabled=_as_bool(
            _overrides["signup_enabled"],
            base.signup_enabled,
        )
        if "signup_enabled" in _overrides
        else base.signup_enabled,
        deleted_chat_retention_days=retention,
        deleted_chat_purge_interval_seconds=base.deleted_chat_purge_interval_seconds,
        message_max_length=base.message_max_length,
        search_query_max_length=base.search_query_max_length,
        chat_title_max_length=base.chat_title_max_length,
        folder_name_max_length=base.folder_name_max_length,
        generation_poll_interval_seconds=base.generation_poll_interval_seconds,
        stream_persist_interval_seconds=base.stream_persist_interval_seconds,
        system_prompt=_overrides.get("system_prompt", base.system_prompt),
        model_context_window=context_window,
        model_temperature=temperature,
    )


def mask_api_key(value: str) -> str:
    key = value.strip()
    if not key:
        return ""
    if len(key) <= 8:
        return "••••"
    return f"{key[:4]}…{key[-4:]}"


def _decode_override(key: str, value: str) -> str:
    if key in SECRET_KEYS:
        return decrypt_secret(value)
    return value


def _encode_override(key: str, value: str) -> str:
    if key in SECRET_KEYS:
        return encrypt_secret(value)
    return value


async def _settings_stamp(db: AsyncSession) -> datetime | None:
    return await db.scalar(select(func.max(AppSetting.updated_at)))


async def load_runtime_overrides(db: AsyncSession) -> None:
    """Load persisted overrides into process memory."""
    global _loaded_stamp
    rows = list(await db.scalars(select(AppSetting)))
    _overrides.clear()
    dirty = False
    for row in rows:
        if row.key not in RUNTIME_KEYS:
            continue
        decoded = _decode_override(row.key, row.value)
        _overrides[row.key] = decoded
        if row.key in SECRET_KEYS and row.value and not row.value.startswith("fernet:"):
            row.value = encrypt_secret(decoded)
            dirty = True
    if dirty:
        await db.commit()
    _loaded_stamp = await _settings_stamp(db)


async def refresh_runtime_if_stale(db: AsyncSession) -> bool:
    """Reload overrides when another worker persisted a newer revision."""
    stamp = await _settings_stamp(db)
    if stamp == _loaded_stamp:
        return False
    await load_runtime_overrides(db)
    return True


async def save_runtime_overrides(db: AsyncSession, updates: dict[str, Any]) -> RuntimeSettings:
    """Persist selected overrides and refresh the in-memory overlay."""
    now = datetime.now(timezone.utc)
    pending_overrides: dict[str, str] = {}
    for key, value in updates.items():
        if key not in RUNTIME_KEYS:
            continue
        stored = "" if value is None else str(value)
        encoded = _encode_override(key, stored)
        row = await db.get(AppSetting, key)
        if row is None:
            db.add(AppSetting(key=key, value=encoded, updated_at=now))
        else:
            row.value = encoded
            row.updated_at = now
        pending_overrides[key] = stored
    await db.commit()
    _overrides.update(pending_overrides)
    invalidate_runtime_sync_ttl()
    global _loaded_stamp
    _loaded_stamp = await _settings_stamp(db)
    return get_runtime()
