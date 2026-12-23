import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.database import engine


def _lock_keys(chat_id: uuid.UUID) -> tuple[int, int]:
    raw = chat_id.bytes
    first = int.from_bytes(raw[:4], "big", signed=True)
    second = int.from_bytes(raw[4:8], "big", signed=True)
    return first, second


async def _unlock(conn: AsyncConnection, key1: int, key2: int) -> None:
    await conn.execute(text("SELECT pg_advisory_unlock(:k1, :k2)"), {"k1": key1, "k2": key2})
    await conn.commit()


async def _release_lock(conn: AsyncConnection, key1: int, key2: int) -> None:
    try:
        await asyncio.shield(_unlock(conn, key1, key2))
    except BaseException:
        try:
            await asyncio.shield(conn.invalidate())
        except BaseException:
            pass
        raise


@asynccontextmanager
async def chat_advisory_lock(chat_id: uuid.UUID) -> AsyncIterator[None]:
    """Hold a Postgres advisory lock for one chat across workers and reloads."""
    key1, key2 = _lock_keys(chat_id)
    async with engine.connect() as conn:
        acquired = False
        try:
            await conn.execute(text("SELECT pg_advisory_lock(:k1, :k2)"), {"k1": key1, "k2": key2})
            acquired = True
            await conn.commit()
            yield
        finally:
            if acquired:
                await _release_lock(conn, key1, key2)


@asynccontextmanager
async def try_chat_advisory_lock(chat_id: uuid.UUID) -> AsyncIterator[bool]:
    """Try to take the chat lock without waiting for an in-flight generation."""
    key1, key2 = _lock_keys(chat_id)
    async with engine.connect() as conn:
        acquired = False
        try:
            acquired = bool(
                await conn.scalar(
                    text("SELECT pg_try_advisory_lock(:k1, :k2)"),
                    {"k1": key1, "k2": key2},
                )
            )
            await conn.commit()
            yield acquired
        finally:
            if acquired:
                await _release_lock(conn, key1, key2)
