"""In-memory overlay of admin-managed settings on top of environment defaults."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.app_setting import AppSetting

RUNTIME_KEYS = (
    "model_api_key",
    "model_name",
    "model_path",
    "signup_enabled",
    "deleted_chat_retention_days",
)

_overrides: dict[str, str] = {}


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


def _as_bool(value: str, fallback: bool) -> bool:
    raw = value.strip().lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    return fallback


def get_runtime() -> RuntimeSettings:
    """Return env settings merged with persisted admin overrides."""
    base = get_settings()
    retention = base.deleted_chat_retention_days
    if "deleted_chat_retention_days" in _overrides:
        try:
            retention = max(1, int(_overrides["deleted_chat_retention_days"]))
        except ValueError:
            retention = base.deleted_chat_retention_days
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
    )


def mask_api_key(value: str) -> str:
    key = value.strip()
    if not key:
        return ""
    if len(key) <= 8:
        return "••••"
    return f"{key[:4]}…{key[-4:]}"


async def load_runtime_overrides(db: AsyncSession) -> None:
    """Load persisted overrides into process memory."""
    rows = await db.scalars(select(AppSetting))
    _overrides.clear()
    for row in rows:
        if row.key in RUNTIME_KEYS:
            _overrides[row.key] = row.value


async def save_runtime_overrides(db: AsyncSession, updates: dict[str, Any]) -> RuntimeSettings:
    """Persist selected overrides and refresh the in-memory overlay."""
    from datetime import datetime, timezone

    now = datetime.now(timezone.utc)
    for key, value in updates.items():
        if key not in RUNTIME_KEYS:
            continue
        stored = "" if value is None else str(value)
        row = await db.get(AppSetting, key)
        if row is None:
            db.add(AppSetting(key=key, value=stored, updated_at=now))
        else:
            row.value = stored
            row.updated_at = now
        _overrides[key] = stored
    await db.commit()
    return get_runtime()
