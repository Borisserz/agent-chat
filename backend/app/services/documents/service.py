"""Application service for document ingestion, lookup, deletion, and message binding."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import uuid
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.core.config import get_settings
from app.core.locks import chat_advisory_lock
from app.core.runtime import get_runtime
from app.models.chat import Chat
from app.models.document import Document
from app.models.message import Message
from app.models.token_usage import TokenUsage
from app.models.user import User
from app.schemas.document import (
    DocumentPublic,
    document_to_public,
    materialize_document_image_urls,
)
from app.services.documents.context import (
    _allocate_budgets,
    _format_document_xml,
    _image_token_budget,
    _truncate_text_to_tokens,
    build_document_context_block,
    build_vision_context_parts,
    effective_document_context_budget,
    estimate_pre_turn_document_tokens,
    find_document_image,
    select_vision_images,
)
from app.services.documents.errors import (
    _ERROR_MESSAGES_RU,
    MIME_BY_EXT,
    DocumentServiceError,
    derive_title_from_filename,
    is_image_filename,
    localize_parse_error,
    localize_warning,
    sanitize_display_filename,
)
from app.services.documents.image import (
    build_llm_jpeg_derivative,
    process_uploaded_image,
)
from app.services.documents.parser import parse_document
from app.services.documents.security import MACRO_EXTENSIONS
from app.services.documents.storage import DocumentStorage
from app.services.documents.tokens import (
    clean_markdown_for_llm,
    estimate_document_tokens,
)
from app.services.documents.types import ParseLimits
from app.services.model_context import effective_context_window
from app.services.usage import context_tokens_for_messages

logger = logging.getLogger(__name__)

_IMAGE_EXT_BY_MIME: dict[str, str] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
}

__all__ = [
    "MIME_BY_EXT",
    "DocumentServiceError",
    "_ERROR_MESSAGES_RU",
    "_allocate_budgets",
    "_format_document_xml",
    "_image_token_budget",
    "_persist_chat_artifact",
    "_truncate_text_to_tokens",
    "build_document_context_block",
    "build_vision_context_parts",
    "count_documents_by_chat_ids",
    "delete_user_document",
    "derive_title_from_filename",
    "effective_document_context_budget",
    "estimate_pre_turn_document_tokens",
    "find_document_image",
    "get_accessible_document",
    "get_user_document",
    "ingest_chat_document",
    "ingest_chat_image",
    "is_image_filename",
    "list_chat_documents",
    "load_chat_artifacts_summary",
    "localize_parse_error",
    "localize_warning",
    "purge_document",
    "sanitize_display_filename",
    "select_vision_images",
    "unbind_documents_from_seq",
    "validate_and_bind_documents",
]


async def _assert_chat_file_limit(
    db: AsyncSession, chat_id: uuid.UUID, max_files: int
) -> None:
    existing_count = await db.scalar(
        select(func.count(Document.id)).where(
            Document.chat_id == chat_id,
            Document.deleted_at.is_(None),
        )
    )
    if (existing_count or 0) >= max_files:
        raise DocumentServiceError(
            409,
            "chat_file_limit",
            f"Достигнут лимит файлов для чата ({max_files}).",
        )


def _rollback_stored_files_sync(
    storage: DocumentStorage, written_keys: list[str], doc_dir_prefix: str | None = None
) -> None:
    for key in written_keys:
        try:
            storage.delete(key)
        except Exception:
            logger.exception("Failed to roll back stored file %s", key)
    if doc_dir_prefix:
        try:
            storage.delete_prefix(doc_dir_prefix)
        except Exception:
            logger.exception("Failed to roll back stored directory %s", doc_dir_prefix)


async def _persist_chat_artifact(
    db: AsyncSession,
    *,
    chat_id: uuid.UUID,
    max_files: int,
    storage: DocumentStorage,
    files_to_write: list[tuple[str, bytes]],
    rollback_prefix: str | None,
    doc: Document,
) -> Document:
    written_keys: list[str] = []
    committed = False
    try:
        async with chat_advisory_lock(chat_id):
            live_chat_id = await db.scalar(
                select(Chat.id).where(Chat.id == chat_id, Chat.deleted_at.is_(None))
            )
            if live_chat_id is None:
                raise DocumentServiceError(
                    404,
                    "chat_not_found",
                    "Чат не найден.",
                )
            await _assert_chat_file_limit(db, chat_id, max_files)
            # Release the read txn before writing artifact bytes to disk.
            await db.rollback()

            for key, payload in files_to_write:
                written_keys.append(key)
                await asyncio.to_thread(storage.put, key, payload)

            db.add(doc)
            await db.commit()
            committed = True
            await db.refresh(doc)
            return doc
    except BaseException:
        if not committed:
            try:
                await asyncio.shield(
                    asyncio.to_thread(
                        _rollback_stored_files_sync, storage, written_keys, rollback_prefix
                    )
                )
            except BaseException:
                pass
            try:
                await asyncio.shield(db.rollback())
            except BaseException:
                pass
        raise


async def load_chat_artifacts_summary(
    db: AsyncSession,
    chat_id: uuid.UUID,
    stored_messages: list[Message],
    usage: TokenUsage | None,
    *,
    include_deleted: bool = False,
) -> tuple[list[DocumentPublic], dict[int, list[DocumentPublic]], int]:
    """Load chat documents, group attachments by message seq, and compute context tokens."""
    docs = await list_chat_documents(db, chat_id, include_deleted=include_deleted)
    public_docs = [document_to_public(doc) for doc in docs]
    docs_by_seq: dict[int, list[DocumentPublic]] = {}
    for doc_pub in public_docs:
        if doc_pub.message_seq is not None:
            docs_by_seq.setdefault(doc_pub.message_seq, []).append(doc_pub)
    context_tokens = context_tokens_for_messages(stored_messages, usage) or 0
    live_docs = [doc for doc in docs if doc.deleted_at is None]
    if not context_tokens and live_docs:
        context_tokens = estimate_pre_turn_document_tokens(
            live_docs,
            await asyncio.to_thread(effective_context_window, get_runtime()),
        )
    return public_docs, docs_by_seq, context_tokens


async def ingest_chat_document(
    db: AsyncSession,
    *,
    user: User,
    chat: Chat,
    filename: str,
    content_type: str | None,
    data: bytes,
    storage: DocumentStorage,
) -> Document:
    """Validate, parse, persist artifacts, and save a new Document record for a chat."""
    del content_type  # Do not trust client-supplied MIME types.
    settings = get_settings()
    chat_id = chat.id
    user_id = user.id
    display_name = sanitize_display_filename(filename)
    suffix = Path(display_name).suffix.lower()

    await _assert_chat_file_limit(db, chat_id, settings.upload_max_files_per_chat)
    # Release DB connection back to pool before parsing / LibreOffice conversion.
    await db.rollback()

    allowed_exts = set(settings.allowed_document_extensions)
    if ".md" in allowed_exts:
        allowed_exts.add(".markdown")
    if suffix not in MACRO_EXTENSIONS and suffix not in allowed_exts:
        raise DocumentServiceError(
            415,
            "unsupported_format",
            localize_parse_error("unsupported_format"),
        )

    limits = ParseLimits(
        max_file_bytes=settings.upload_max_file_bytes,
        max_pages=settings.upload_max_pages,
        max_excel_sheets=settings.excel_max_sheets,
        max_excel_rows=settings.excel_max_rows_per_sheet,
        max_excel_cols=settings.excel_max_cols_per_sheet,
        max_parsed_chars=settings.document_max_parsed_chars,
        parse_timeout_s=settings.document_parse_timeout_seconds,
        libreoffice_concurrency=settings.document_libreoffice_concurrency,
    )

    # Parse completely BEFORE writing anything to disk or DB.
    parsed = await parse_document(data, display_name, limits=limits)

    doc_id = uuid.uuid4()
    ext = suffix if suffix in MIME_BY_EXT else f".{parsed.format}"
    mime_type = MIME_BY_EXT.get(ext, "application/octet-stream")
    storage_key = f"{chat_id}/{doc_id}{ext}"
    doc_dir_prefix = f"{chat_id}/{doc_id}"

    final_markdown = materialize_document_image_urls(doc_id, parsed.markdown)
    token_estimate = estimate_document_tokens(clean_markdown_for_llm(final_markdown))
    sha256_hex = hashlib.sha256(data).hexdigest()
    warnings_payload = [localize_warning(w) for w in parsed.warnings]

    images_payload: list[dict[str, Any]] = []
    files_to_write: list[tuple[str, bytes]] = [(storage_key, data)]
    for img in parsed.images:
        img_ext = _IMAGE_EXT_BY_MIME.get(img.mime_type) or Path(img.filename).suffix.lower() or ".bin"
        img_key = f"{doc_dir_prefix}/images/{img.id}{img_ext}"
        files_to_write.append((img_key, img.data))
        entry: dict[str, Any] = {
            "id": img.id,
            "filename": sanitize_display_filename(img.filename),
            "mime_type": img.mime_type,
            "width": img.width,
            "height": img.height,
            "page": img.page,
            "alt": img.alt,
            "role": img.role,
            "storage_key": img_key,
        }
        derivative = await asyncio.to_thread(build_llm_jpeg_derivative, img.data)
        if derivative is not None:
            llm_bytes, llm_w, llm_h, llm_tokens = derivative
            llm_key = f"{doc_dir_prefix}/images/{img.id}.llm.jpg"
            files_to_write.append((llm_key, llm_bytes))
            entry["llm_storage_key"] = llm_key
            entry["llm_width"] = llm_w
            entry["llm_height"] = llm_h
            entry["llm_token_estimate"] = llm_tokens
        images_payload.append(entry)

    doc = Document(
        id=doc_id,
        chat_id=chat_id,
        user_id=user_id,
        message_seq=None,
        original_filename=display_name,
        ext=ext,
        mime_type=mime_type,
        size_bytes=len(data),
        sha256=sha256_hex,
        storage_key=storage_key,
        status="ready",
        kind="document",
        width=None,
        height=None,
        parsed_markdown=final_markdown,
        char_count=parsed.char_count,
        token_estimate=token_estimate,
        page_count=parsed.page_count if parsed.page_count > 0 else None,
        warnings=warnings_payload,
        images=images_payload,
        created_at=datetime.now(timezone.utc),
    )
    return await _persist_chat_artifact(
        db,
        chat_id=chat_id,
        max_files=settings.upload_max_files_per_chat,
        storage=storage,
        files_to_write=files_to_write,
        rollback_prefix=doc_dir_prefix if parsed.images else None,
        doc=doc,
    )


async def ingest_chat_image(
    db: AsyncSession,
    *,
    user: User,
    chat: Chat,
    filename: str,
    data: bytes,
    storage: DocumentStorage,
) -> Document:
    """Validate, strip metadata, generate LLM/thumb derivatives, and save an image Document."""
    settings = get_settings()
    chat_id = chat.id
    user_id = user.id
    display_name = sanitize_display_filename(filename)

    await _assert_chat_file_limit(db, chat_id, settings.upload_max_files_per_chat)
    # Release DB connection back to pool before Pillow processing.
    await db.rollback()

    try:
        processed = await asyncio.wait_for(
            asyncio.to_thread(
                process_uploaded_image,
                data,
                display_name,
                max_bytes=settings.upload_max_image_bytes,
            ),
            timeout=settings.document_parse_timeout_seconds,
        )
    except TimeoutError as exc:
        raise DocumentServiceError(
            504,
            "conversion_timeout",
            localize_parse_error("conversion_timeout"),
        ) from exc

    doc_id = uuid.uuid4()
    storage_key = f"{chat_id}/{doc_id}{processed.ext}"
    doc_dir_prefix = f"{chat_id}/{doc_id}"
    llm_key = f"{doc_dir_prefix}/llm.jpg"
    thumb_key = f"{doc_dir_prefix}/thumb.webp"
    sha256_hex = hashlib.sha256(processed.clean_bytes).hexdigest()
    warnings_payload = [localize_warning(w) for w in processed.warnings]

    images_payload: list[dict[str, Any]] = [
        {
            "id": "llm",
            "storage_key": llm_key,
            "mime_type": "image/jpeg",
            "width": processed.llm_width,
            "height": processed.llm_height,
        },
        {
            "id": "thumb",
            "storage_key": thumb_key,
            "mime_type": "image/webp",
        },
    ]
    files_to_write: list[tuple[str, bytes]] = [
        (storage_key, processed.clean_bytes),
        (llm_key, processed.llm_jpeg_bytes),
        (thumb_key, processed.thumb_webp_bytes),
    ]

    doc = Document(
        id=doc_id,
        chat_id=chat_id,
        user_id=user_id,
        message_seq=None,
        original_filename=display_name,
        ext=processed.ext,
        mime_type=processed.mime_type,
        size_bytes=len(processed.clean_bytes),
        sha256=sha256_hex,
        storage_key=storage_key,
        status="ready",
        kind="image",
        width=processed.width,
        height=processed.height,
        parsed_markdown="",
        char_count=0,
        token_estimate=processed.token_estimate,
        page_count=None,
        warnings=warnings_payload,
        images=images_payload,
        created_at=datetime.now(timezone.utc),
    )
    return await _persist_chat_artifact(
        db,
        chat_id=chat_id,
        max_files=settings.upload_max_files_per_chat,
        storage=storage,
        files_to_write=files_to_write,
        rollback_prefix=doc_dir_prefix,
        doc=doc,
    )


async def list_chat_documents(
    db: AsyncSession, chat_id: uuid.UUID, *, include_deleted: bool = False
) -> list[Document]:
    """Return documents attached to a chat ordered by upload time without markdown bodies."""
    stmt = (
        select(Document)
        .options(defer(Document.parsed_markdown))
        .where(Document.chat_id == chat_id)
        .order_by(Document.created_at.asc(), Document.id.asc())
    )
    if not include_deleted:
        stmt = stmt.where(Document.deleted_at.is_(None))
    return list(await db.scalars(stmt))


async def get_user_document(
    db: AsyncSession,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
    include_markdown: bool = True,
) -> Document | None:
    """Return a document owned by user_id whose chat is not soft-deleted."""
    stmt = (
        select(Document)
        .join(Chat, Chat.id == Document.chat_id)
        .where(
            Document.id == document_id,
            Document.user_id == user_id,
            Document.deleted_at.is_(None),
            Chat.deleted_at.is_(None),
        )
    )
    if not include_markdown:
        stmt = stmt.options(defer(Document.parsed_markdown))
    return await db.scalar(stmt)


async def get_accessible_document(
    db: AsyncSession,
    user: User,
    document_id: uuid.UUID,
    include_markdown: bool = True,
) -> Document | None:
    """Return a document visible to user: any document for admins, owner-only live chats otherwise."""
    if user.role == "admin":
        stmt = select(Document).where(Document.id == document_id)
        if not include_markdown:
            stmt = stmt.options(defer(Document.parsed_markdown))
        return await db.scalar(stmt)
    return await get_user_document(
        db, user.id, document_id, include_markdown=include_markdown
    )


async def count_documents_by_chat_ids(
    db: AsyncSession, chat_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """Return {chat_id: document_count} for the given chat IDs in a single query."""
    if not chat_ids:
        return {}
    result = await db.execute(
        select(Document.chat_id, func.count(Document.id))
        .where(Document.chat_id.in_(chat_ids))
        .group_by(Document.chat_id)
    )
    return {row[0]: int(row[1]) for row in result.all()}


async def delete_user_document(db: AsyncSession, doc: Document) -> None:
    """Hide a document from its owner while keeping it available to admins."""
    doc.deleted_at = datetime.now(timezone.utc)
    await db.commit()


async def purge_document(
    db: AsyncSession, doc: Document, storage: DocumentStorage
) -> None:
    """Delete a document row from DB and remove its original file and extracted images."""
    storage_key = doc.storage_key
    doc_dir_prefix = f"{doc.chat_id}/{doc.id}"
    image_keys: list[str] = []
    for img in doc.images or []:
        if not isinstance(img, dict):
            continue
        if img.get("storage_key"):
            image_keys.append(str(img["storage_key"]))
        if img.get("llm_storage_key"):
            image_keys.append(str(img["llm_storage_key"]))
    await db.delete(doc)
    await db.commit()

    try:
        await asyncio.to_thread(storage.delete, storage_key)
    except Exception:
        logger.exception("Failed to delete document file %s", storage_key)
    for img_key in image_keys:
        try:
            await asyncio.to_thread(storage.delete, img_key)
        except Exception:
            logger.exception("Failed to delete document image %s", img_key)
    try:
        await asyncio.to_thread(storage.delete_prefix, doc_dir_prefix)
    except Exception:
        logger.exception("Failed to delete document directory %s", doc_dir_prefix)


async def validate_and_bind_documents(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    chat_id: uuid.UUID,
    document_ids: list[uuid.UUID],
    message_seq: int | None = None,
    commit: bool = True,
) -> list[Document]:
    """Validate document ownership/readiness for (user_id, chat_id) and optionally bind to seq."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        return []
    rows = list(
        await db.scalars(
            select(Document)
            .options(defer(Document.parsed_markdown))
            .where(
                Document.id.in_(unique_ids),
                Document.user_id == user_id,
                Document.chat_id == chat_id,
                Document.deleted_at.is_(None),
            )
        )
    )
    by_id = {row.id: row for row in rows}
    if len(by_id) != len(unique_ids):
        raise DocumentServiceError(
            404,
            "document_not_found",
            localize_parse_error("document_not_found"),
        )
    ordered = [by_id[doc_id] for doc_id in unique_ids]
    for doc in ordered:
        if doc.status != "ready":
            raise DocumentServiceError(
                422,
                "document_not_ready",
                localize_parse_error("document_not_ready"),
            )
    if message_seq is not None:
        changed = False
        for doc in ordered:
            if doc.message_seq is None:
                doc.message_seq = message_seq
                changed = True
        if changed and commit:
            await db.commit()
    return ordered


async def unbind_documents_from_seq(
    db: AsyncSession,
    *,
    chat_id: uuid.UUID,
    document_ids: list[uuid.UUID],
    message_seq: int,
) -> None:
    """Reset message_seq back to NULL if generation fails before checkpoint advances."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        return
    await db.execute(
        update(Document)
        .where(
            Document.chat_id == chat_id,
            Document.id.in_(unique_ids),
            Document.message_seq == message_seq,
        )
        .values(message_seq=None)
    )
    await db.commit()
