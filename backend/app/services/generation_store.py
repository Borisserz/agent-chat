"""Postgres-backed generation registry shared across backend workers."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionLocal
from app.models.chat_generation import ChatGeneration, ChatGenerationEvent

STALE_AFTER = timedelta(seconds=90)
RUNNING = "running"
DONE = "done"
ERROR = "error"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _is_fresh(row: ChatGeneration) -> bool:
    stamp = row.updated_at
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return row.status == RUNNING and _now() - stamp <= STALE_AFTER


async def claim_generation(
    db: AsyncSession,
    *,
    chat_id: uuid.UUID,
    user_id: uuid.UUID,
    worker_id: str,
) -> bool:
    now = _now()
    stale_cutoff = now - STALE_AFTER
    values = dict(
        chat_id=chat_id,
        user_id=user_id,
        worker_id=worker_id,
        status=RUNNING,
        reply="",
        error=None,
        cancel_requested=False,
        prompt_tokens=None,
        completion_tokens=None,
        total_tokens=None,
        started_at=now,
        updated_at=now,
    )
    stmt = (
        insert(ChatGeneration)
        .values(**values)
        .on_conflict_do_update(
            index_elements=[ChatGeneration.chat_id],
            set_={key: value for key, value in values.items() if key != "chat_id"},
            where=or_(
                ChatGeneration.status != RUNNING,
                ChatGeneration.updated_at < stale_cutoff,
            ),
        )
        .returning(ChatGeneration.worker_id)
    )
    returned_worker = await db.scalar(stmt)
    if returned_worker != worker_id:
        await db.rollback()
        return False
    await db.execute(
        delete(ChatGenerationEvent).where(ChatGenerationEvent.chat_id == chat_id)
    )
    await db.commit()
    return True


async def is_generation_running(chat_id: uuid.UUID) -> bool:
    async with AsyncSessionLocal() as db:
        row = await db.get(ChatGeneration, chat_id)
        return bool(row and _is_fresh(row))


async def request_generation_cancel(chat_id: uuid.UUID) -> bool:
    async with AsyncSessionLocal() as db:
        row = await db.get(ChatGeneration, chat_id)
        if row is None or not _is_fresh(row):
            return False
        row.cancel_requested = True
        row.updated_at = _now()
        await db.commit()
        return True


async def generation_cancel_requested(chat_id: uuid.UUID) -> bool:
    async with AsyncSessionLocal() as db:
        row = await db.get(ChatGeneration, chat_id)
        return bool(row and row.cancel_requested)


async def heartbeat_generation(
    chat_id: uuid.UUID,
    *,
    reply: str | None = None,
    worker_id: str | None = None,
) -> None:
    values: dict[str, object] = {"updated_at": _now()}
    if reply is not None:
        values["reply"] = reply
    stmt = (
        update(ChatGeneration)
        .where(ChatGeneration.chat_id == chat_id, ChatGeneration.status == RUNNING)
        .values(**values)
    )
    if worker_id is not None:
        stmt = stmt.where(ChatGeneration.worker_id == worker_id)
    async with AsyncSessionLocal() as db:
        await db.execute(stmt)
        await db.commit()


async def finish_generation(
    chat_id: uuid.UUID,
    *,
    status: str,
    reply: str = "",
    error: str | None = None,
    usage: tuple[int, int, int] | None = None,
    worker_id: str | None = None,
) -> None:
    prompt = completion = total = None
    if usage is not None:
        prompt, completion, total = usage
    stmt = (
        update(ChatGeneration)
        .where(ChatGeneration.chat_id == chat_id)
        .values(
            status=status,
            reply=reply,
            error=error,
            prompt_tokens=prompt,
            completion_tokens=completion,
            total_tokens=total,
            updated_at=_now(),
        )
    )
    if worker_id is not None:
        stmt = stmt.where(ChatGeneration.worker_id == worker_id)
    async with AsyncSessionLocal() as db:
        await db.execute(stmt)
        await db.commit()


async def append_generation_event(chat_id: uuid.UUID, payload: str) -> None:
    async with AsyncSessionLocal() as db:
        db.add(
            ChatGenerationEvent(
                chat_id=chat_id,
                payload=payload,
                created_at=_now(),
            )
        )
        await db.commit()


async def list_generation_events(
    chat_id: uuid.UUID,
    after_id: int = 0,
) -> list[ChatGenerationEvent]:
    async with AsyncSessionLocal() as db:
        result = await db.scalars(
            select(ChatGenerationEvent)
            .where(
                ChatGenerationEvent.chat_id == chat_id,
                ChatGenerationEvent.id > after_id,
            )
            .order_by(ChatGenerationEvent.id.asc())
        )
        return list(result)
