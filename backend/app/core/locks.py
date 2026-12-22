import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import text

from app.core.database import engine


def _lock_keys(chat_id: uuid.UUID) -> tuple[int, int]:
    raw = chat_id.bytes
    first = int.from_bytes(raw[:4], "big", signed=True)
    second = int.from_bytes(raw[4:8], "big", signed=True)
    return first, second


@asynccontextmanager
async def chat_advisory_lock(chat_id: uuid.UUID) -> AsyncIterator[None]:
    """Hold a Postgres advisory lock for one chat across workers and reloads."""
    key1, key2 = _lock_keys(chat_id)
    async with engine.connect() as conn:
        await conn.execute(text("SELECT pg_advisory_lock(:k1, :k2)"), {"k1": key1, "k2": key2})
        await conn.commit()
        try:
            yield
        finally:
            await conn.execute(text("SELECT pg_advisory_unlock(:k1, :k2)"), {"k1": key1, "k2": key2})
            await conn.commit()


@asynccontextmanager
async def try_chat_advisory_lock(chat_id: uuid.UUID) -> AsyncIterator[bool]:
    """Try to take the chat lock without waiting for an in-flight generation."""
    key1, key2 = _lock_keys(chat_id)
    async with engine.connect() as conn:
        acquired = bool(
            await conn.scalar(
                text("SELECT pg_try_advisory_lock(:k1, :k2)"),
                {"k1": key1, "k2": key2},
            )
        )
        await conn.commit()
        try:
            yield acquired
        finally:
            if acquired:
                await conn.execute(
                    text("SELECT pg_advisory_unlock(:k1, :k2)"),
                    {"k1": key1, "k2": key2},
                )
                await conn.commit()
