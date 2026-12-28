from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import defer

from app.core.database import AsyncSessionLocal
from app.core.locks import chat_advisory_lock
from app.core.runtime import get_runtime
from app.models.chat import Chat
from app.models.document import Document
from app.services.chats import delete_user_chat, list_expired_deleted_chats
from app.services.documents.service import purge_document
from app.services.documents.storage import get_document_storage

logger = logging.getLogger(__name__)


async def _purge_chat_artifacts(chat_id: uuid.UUID, checkpointer: Any | None) -> None:
    try:
        await asyncio.to_thread(get_document_storage().delete_prefix, str(chat_id))
    except Exception:
        logger.exception("Failed to delete uploaded documents for purged chat %s", chat_id)
    if checkpointer is not None and hasattr(checkpointer, "adelete_thread"):
        try:
            await checkpointer.adelete_thread(str(chat_id))
        except Exception:
            logger.exception("Failed to delete checkpoints for purged chat %s", chat_id)


async def purge_chat(chat_id: uuid.UUID, checkpointer: Any | None = None) -> bool:
    """Permanently delete a chat with its messages, files, and checkpoints."""
    async with chat_advisory_lock(chat_id):
        async with AsyncSessionLocal() as db:
            chat = await db.get(Chat, chat_id)
            if chat is None:
                return False
            await delete_user_chat(db, chat)
        await _purge_chat_artifacts(chat_id, checkpointer)
    return True


async def purge_expired_deleted_chats(checkpointer: Any | None = None) -> int:
    settings = get_runtime()
    cutoff = datetime.now(timezone.utc) - timedelta(days=settings.deleted_chat_retention_days)
    async with AsyncSessionLocal() as db:
        expired = await list_expired_deleted_chats(db, cutoff)
        chat_ids = [chat.id for chat in expired]

    purged = 0
    for chat_id in chat_ids:
        async with chat_advisory_lock(chat_id):
            async with AsyncSessionLocal() as db:
                chat = await db.get(Chat, chat_id)
                if chat is None or chat.deleted_at is None or chat.deleted_at >= cutoff:
                    continue
                await delete_user_chat(db, chat)
            await _purge_chat_artifacts(chat_id, checkpointer)
            purged += 1
    return purged


async def purge_expired_deleted_documents() -> int:
    settings = get_runtime()
    cutoff = datetime.now(timezone.utc) - timedelta(days=settings.deleted_chat_retention_days)
    async with AsyncSessionLocal() as db:
        expired = (
            await db.execute(
                select(Document.id, Document.chat_id).where(
                    Document.deleted_at.is_not(None),
                    Document.deleted_at < cutoff,
                )
            )
        ).all()

    purged = 0
    for doc_id, chat_id in expired:
        async with chat_advisory_lock(chat_id):
            async with AsyncSessionLocal() as db:
                doc = await db.get(Document, doc_id, options=[defer(Document.parsed_markdown)])
                if doc is None or doc.deleted_at is None or doc.deleted_at >= cutoff:
                    continue
                await purge_document(db, doc, get_document_storage())
                purged += 1
    return purged


async def run_retention_loop(checkpointer: Any | None = None) -> None:
    while True:
        settings = get_runtime()
        try:
            purged = await purge_expired_deleted_chats(checkpointer)
            if purged:
                logger.info("Purged %s expired deleted chats", purged)
            purged_docs = await purge_expired_deleted_documents()
            if purged_docs:
                logger.info("Purged %s expired deleted documents", purged_docs)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Deleted chat purge failed")
        await asyncio.sleep(settings.deleted_chat_purge_interval_seconds)
