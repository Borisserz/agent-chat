"""Admin catalog of models and exclusive enable for the live runtime."""

from __future__ import annotations

import uuid

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.runtime import get_runtime, save_runtime_overrides
from app.models.saved_model import SavedModel

DEFAULT_CONTEXT_WINDOW = 40000
DEFAULT_TEMPERATURE = 0.7


def _normalize_name(value: str) -> str:
    name = value.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Укажите имя модели")
    if len(name) > 200:
        raise HTTPException(status_code=422, detail="Имя модели слишком длинное")
    return name


def _normalize_context(value: int | None) -> int:
    window = DEFAULT_CONTEXT_WINDOW if value is None else value
    if window < 1 or window > 2_000_000:
        raise HTTPException(status_code=422, detail="Укажите размер окна контекста")
    return window


def _normalize_temperature(value: float | None) -> float:
    temperature = DEFAULT_TEMPERATURE if value is None else float(value)
    if temperature < 0 or temperature > 2:
        raise HTTPException(status_code=422, detail="Температура должна быть от 0 до 2")
    return round(temperature, 2)


async def list_saved_models(db: AsyncSession) -> list[SavedModel]:
    rows = list(await db.scalars(select(SavedModel).order_by(SavedModel.created_at.asc())))
    return rows


async def get_saved_model(db: AsyncSession, model_id: uuid.UUID) -> SavedModel:
    row = await db.get(SavedModel, model_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Модель не найдена")
    return row


async def _enabled_model(db: AsyncSession) -> SavedModel | None:
    return await db.scalar(select(SavedModel).where(SavedModel.enabled.is_(True)))


async def _apply_enabled_runtime(db: AsyncSession, row: SavedModel) -> None:
    await save_runtime_overrides(
        db,
        {
            "model_name": row.name,
            "model_context_window": str(row.context_window),
            "model_temperature": str(row.temperature),
        },
    )


async def enable_saved_model(db: AsyncSession, model_id: uuid.UUID) -> SavedModel:
    rows = list(
        await db.scalars(select(SavedModel).order_by(SavedModel.id.asc()).with_for_update())
    )
    row = next((item for item in rows if item.id == model_id), None)
    if row is None:
        raise HTTPException(status_code=404, detail="Модель не найдена")
    await db.execute(
        update(SavedModel)
        .where(SavedModel.id != row.id, SavedModel.enabled.is_(True))
        .values(enabled=False)
    )
    await db.flush()
    row.enabled = True
    await db.flush()
    await _apply_enabled_runtime(db, row)
    await db.refresh(row)
    return row


async def add_saved_model(
    db: AsyncSession,
    *,
    name: str,
    context_window: int | None = None,
    temperature: float | None = None,
    enabled: bool = False,
) -> SavedModel:
    normalized = _normalize_name(name)
    existing = await db.scalar(select(SavedModel).where(SavedModel.name == normalized))
    if existing is not None:
        raise HTTPException(status_code=409, detail="Такая модель уже добавлена")
    current_enabled = await _enabled_model(db)
    should_enable = enabled or current_enabled is None
    row = SavedModel(
        name=normalized,
        context_window=_normalize_context(context_window),
        temperature=_normalize_temperature(temperature),
        enabled=False,
    )
    db.add(row)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        if await db.scalar(select(SavedModel).where(SavedModel.name == normalized)) is not None:
            raise HTTPException(status_code=409, detail="Такая модель уже добавлена") from exc
        raise
    if should_enable:
        return await enable_saved_model(db, row.id)
    await db.commit()
    await db.refresh(row)
    return row


async def update_saved_model(
    db: AsyncSession,
    model_id: uuid.UUID,
    *,
    enabled: bool | None = None,
    context_window: int | None = None,
    temperature: float | None = None,
) -> SavedModel:
    row = await get_saved_model(db, model_id)
    if enabled is False and row.enabled:
        raise HTTPException(
            status_code=409,
            detail="Сначала включите другую модель",
        )
    params_changed = False
    if context_window is not None:
        row.context_window = _normalize_context(context_window)
        params_changed = True
    if temperature is not None:
        row.temperature = _normalize_temperature(temperature)
        params_changed = True
    if params_changed:
        await db.flush()
        if row.enabled:
            await _apply_enabled_runtime(db, row)
            await db.refresh(row)
            return row
        await db.commit()
        await db.refresh(row)
    if enabled is True:
        return await enable_saved_model(db, model_id)
    return row


async def delete_saved_model(db: AsyncSession, model_id: uuid.UUID) -> None:
    row = await get_saved_model(db, model_id)
    remaining = list(
        await db.scalars(
            select(SavedModel)
            .where(SavedModel.id != model_id)
            .order_by(SavedModel.created_at.asc())
        )
    )
    if row.enabled and not remaining:
        raise HTTPException(status_code=409, detail="Нельзя удалить последнюю модель")
    was_enabled = row.enabled
    await db.delete(row)
    await db.flush()
    if was_enabled:
        await enable_saved_model(db, remaining[0].id)
        return
    await db.commit()


async def ensure_saved_models(db: AsyncSession) -> None:
    """Seed the catalog from the current runtime model when the table is empty."""
    rows = await list_saved_models(db)
    runtime = get_runtime()
    runtime_name = runtime.model_name.strip()
    if not rows:
        if not runtime_name:
            return
        db.add(
            SavedModel(
                name=runtime_name,
                context_window=runtime.model_context_window or DEFAULT_CONTEXT_WINDOW,
                temperature=runtime.model_temperature,
                enabled=True,
            )
        )
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()
        return

    enabled = next((row for row in rows if row.enabled), None)
    if enabled is None:
        match = next((row for row in rows if row.name == runtime_name), rows[0])
        await enable_saved_model(db, match.id)
        return

    if runtime_name and enabled.name != runtime_name:
        match = next((row for row in rows if row.name == runtime_name), None)
        if match is None:
            try:
                async with db.begin_nested():
                    db.add(
                        SavedModel(
                            name=runtime_name,
                            context_window=runtime.model_context_window or DEFAULT_CONTEXT_WINDOW,
                            temperature=runtime.model_temperature,
                            enabled=False,
                        )
                    )
                    await db.flush()
            except IntegrityError:
                pass
            match = await db.scalar(select(SavedModel).where(SavedModel.name == runtime_name))
        if match is not None:
            await enable_saved_model(db, match.id)
            return

    enabled = await _enabled_model(db)
    if enabled is None:
        return
    runtime = get_runtime()
    if (
        runtime.model_name != enabled.name
        or runtime.model_context_window != enabled.context_window
        or runtime.model_temperature != enabled.temperature
    ):
        await _apply_enabled_runtime(db, enabled)


async def sync_catalog_from_runtime(
    db: AsyncSession,
    *,
    model_name: str | None = None,
    context_window: int | None = None,
    temperature: float | None = None,
) -> None:
    """Keep the catalog aligned when settings still patch the active model."""
    await ensure_saved_models(db)
    if model_name is None and context_window is None and temperature is None:
        return
    runtime = get_runtime()
    name = _normalize_name(model_name) if model_name is not None else runtime.model_name.strip()
    if not name:
        return
    row = await db.scalar(select(SavedModel).where(SavedModel.name == name))
    if row is None:
        await add_saved_model(
            db,
            name=name,
            context_window=(
                context_window
                if context_window is not None
                else (runtime.model_context_window or DEFAULT_CONTEXT_WINDOW)
            ),
            temperature=(
                temperature if temperature is not None else runtime.model_temperature
            ),
            enabled=True,
        )
        return
    changed = False
    if context_window is not None:
        normalized_context = _normalize_context(context_window)
        if row.context_window != normalized_context:
            row.context_window = normalized_context
            changed = True
    if temperature is not None:
        normalized_temp = _normalize_temperature(temperature)
        if row.temperature != normalized_temp:
            row.temperature = normalized_temp
            changed = True
    if not row.enabled:
        if changed:
            await db.flush()
        await enable_saved_model(db, row.id)
        return
    if not changed:
        return
    runtime = get_runtime()
    if (
        runtime.model_name != row.name
        or runtime.model_context_window != row.context_window
        or runtime.model_temperature != row.temperature
    ):
        await db.flush()
        await _apply_enabled_runtime(db, row)
        return
    await db.commit()
