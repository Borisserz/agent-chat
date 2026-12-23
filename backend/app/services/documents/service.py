"""Application service for document ingestion, lookup, deletion, binding, and LLM context."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import html
import logging
import re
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
from app.services.documents.image import process_uploaded_image
from app.services.documents.parser import parse_document
from app.services.documents.storage import DocumentStorage
from app.services.documents.tokens import clean_markdown_for_llm, estimate_document_tokens
from app.services.documents.types import ParseLimits, ParseWarning
from app.services.usage import context_tokens_for_messages

logger = logging.getLogger(__name__)

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")
_SPLIT_DIRS_RE = re.compile(r"[\\/]")

_MIN_TRUNCATED_BODY_TOKENS = 16
_TRUNCATION_SUFFIX = "\n...[содержимое обрезано под лимит контекста]"
_CONTEXT_HEADER = (
    "В этом чате прикреплены документы. "
    "Используй их содержимое как источник фактов при ответе пользователю."
)

MIME_BY_EXT: dict[str, str] = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xls": "application/vnd.ms-excel",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
}

_IMAGE_EXT_BY_MIME: dict[str, str] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
}

_ERROR_MESSAGES_RU: dict[str, str] = {
    "file_too_large": "Файл превышает допустимый размер.",
    "unsupported_format": "Формат файла не поддерживается. Разрешены PDF, DOCX, DOC, XLSX, XLS, TXT, MD, PNG, JPG, WEBP и GIF.",
    "macro_blocked": "Документы с макросами (.docm, .xlsm, .xlsb или VBA) запрещены из соображений безопасности.",
    "too_many_pages": "В документе слишком много страниц.",
    "excel_too_large": "Слишком большой файл, измените его или дайте другой.",
    "scanned_pdf": "PDF содержит только сканы без текстового слоя. Загрузите PDF с текстом или DOCX.",
    "encrypted_pdf": "Файл защищён паролем или зашифрован.",
    "archive_limit": "Структура файла не прошла проверку безопасности (превышены лимиты архива или XML).",
    "empty_document": "Документ пуст или не содержит извлекаемого текста.",
    "invalid_encoding": "Не удалось определить корректную текстовую кодировку файла.",
    "parse_failed": "Не удалось разобрать документ. Возможно, файл повреждён.",
    "converter_unavailable": "Конвертация .doc временно недоступна (LibreOffice не найден).",
    "conversion_timeout": "Превышено время обработки документа.",
    "chat_file_limit": "Достигнут лимит прикреплённых файлов для этого чата.",
    "document_not_found": "Документ не найден.",
    "document_not_ready": "Один из документов ещё не готов к использованию.",
}


class DocumentServiceError(Exception):
    """Typed service-level document error mapped directly to an HTTP JSON response."""

    def __init__(self, http_status: int, code: str, message: str) -> None:
        self.http_status = http_status
        self.code = code
        self.message = message
        super().__init__(message)


def effective_document_context_budget(configured_max: int, model_context_window: int) -> int:
    """Clamp configured document context budget to 60% of the active model context window."""
    return min(configured_max, max(0, int(model_context_window * 0.6)))


def localize_parse_error(code: str, fallback: str = "") -> str:
    """Return a user-facing Russian error message for a document error code."""
    return _ERROR_MESSAGES_RU.get(code) or fallback or _ERROR_MESSAGES_RU["parse_failed"]


def _format_pages(pages: tuple[int, ...] | list[int]) -> str:
    return ", ".join(str(p) for p in pages)


def localize_warning(warning: ParseWarning) -> dict[str, Any]:
    """Convert a ParseWarning into a serialized dict with a localized Russian message."""
    pages = list(warning.pages)
    if warning.code == "partial_scan":
        if pages:
            message = f"Пропущены страницы-сканы без текстового слоя: {_format_pages(pages)}."
        else:
            message = "Часть страниц является сканами без текстового слоя и была пропущена."
    elif warning.code == "hybrid_ocr_layer":
        if pages:
            message = f"На страницах обнаружен OCR-слой поверх скана (возможны опечатки): {_format_pages(pages)}."
        else:
            message = "В документе обнаружен OCR-слой поверх скана; возможны неточности распознавания."
    elif warning.code == "content_truncated":
        message = "Текст документа был обрезан до максимального допустимого объёма."
    elif warning.code == "vector_only":
        if pages:
            message = f"Страницы содержат векторную графику без текста: {_format_pages(pages)}."
        else:
            message = "Документ содержит векторную графику, текст из неё не извлекался."
    elif warning.code == "images_limit_reached":
        message = "Достигнут лимит извлечённых изображений; лишние изображения пропущены."
    elif warning.code == "animated_gif_first_frame":
        message = "Анимированный GIF: сохранён и анализируется только первый кадр."
    else:
        message = warning.message
    return {"code": warning.code, "message": message, "pages": pages}


def is_image_filename(filename: str, allowed_image_exts: Sequence[str]) -> bool:
    """Return True if filename suffix is one of the configured image extensions."""
    suffix = Path(sanitize_display_filename(filename)).suffix.lower()
    if not suffix:
        return False
    return suffix in {ext.lower() for ext in allowed_image_exts}


def sanitize_display_filename(name: str) -> str:
    """Strip paths and control characters from an uploaded filename and cap length at 255."""
    raw = (name or "").replace("\x00", "")
    parts = [part for part in _SPLIT_DIRS_RE.split(raw) if part]
    base = parts[-1] if parts else ""
    base = _CONTROL_CHARS_RE.sub("", base).strip()
    base = base.strip(".") if base in {".", ".."} else base
    if not base:
        return "document"
    if len(base) <= 255:
        return base
    suffix = Path(base).suffix
    if 0 < len(suffix) < 32:
        stem = base[: 255 - len(suffix)].rstrip()
        return f"{stem}{suffix}" if stem else base[:255]
    return base[:255]


def derive_title_from_filename(filename: str) -> str:
    """Build a human-friendly chat title seed from a document filename."""
    clean = sanitize_display_filename(filename)
    stem = Path(clean).stem.strip()
    return stem or clean


async def _assert_chat_file_limit(
    db: AsyncSession, chat_id: uuid.UUID, max_files: int
) -> None:
    existing_count = await db.scalar(
        select(func.count(Document.id)).where(Document.chat_id == chat_id)
    )
    if (existing_count or 0) >= max_files:
        raise DocumentServiceError(
            409,
            "chat_file_limit",
            f"Достигнут лимит файлов для чата ({max_files}).",
        )


async def _rollback_stored_files(
    storage: DocumentStorage, written_keys: list[str], doc_dir_prefix: str | None = None
) -> None:
    for key in written_keys:
        try:
            await asyncio.to_thread(storage.delete, key)
        except Exception:
            logger.exception("Failed to roll back stored file %s", key)
    if doc_dir_prefix:
        try:
            await asyncio.to_thread(storage.delete_prefix, doc_dir_prefix)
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
    try:
        for key, payload in files_to_write:
            await asyncio.to_thread(storage.put, key, payload)
            written_keys.append(key)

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
            db.add(doc)
            await db.commit()
            await db.refresh(doc)
            return doc
    except Exception:
        await db.rollback()
        await _rollback_stored_files(storage, written_keys, rollback_prefix)
        raise


def find_document_image(doc: Document, image_id: str) -> dict[str, Any] | None:
    """Return the metadata dict for an image entry matching image_id, or None."""
    return next(
        (
            entry
            for entry in (doc.images or [])
            if isinstance(entry, dict) and str(entry.get("id")) == image_id
        ),
        None,
    )


async def load_chat_artifacts_summary(
    db: AsyncSession,
    chat_id: uuid.UUID,
    stored_messages: list[Message],
    usage: TokenUsage | None,
) -> tuple[list[DocumentPublic], dict[int, list[DocumentPublic]], int]:
    """Load chat documents, group attachments by message seq, and compute context tokens."""
    docs = await list_chat_documents(db, chat_id)
    public_docs = [document_to_public(doc) for doc in docs]
    docs_by_seq: dict[int, list[DocumentPublic]] = {}
    for doc_pub in public_docs:
        if doc_pub.message_seq is not None:
            docs_by_seq.setdefault(doc_pub.message_seq, []).append(doc_pub)
    context_tokens = context_tokens_for_messages(stored_messages, usage) or 0
    if not context_tokens and docs:
        context_tokens = estimate_pre_turn_document_tokens(
            docs,
            get_runtime().model_context_window,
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
    display_name = sanitize_display_filename(filename)
    suffix = Path(display_name).suffix.lower()

    await _assert_chat_file_limit(db, chat.id, settings.upload_max_files_per_chat)

    allowed_exts = set(settings.allowed_document_extensions)
    if ".md" in allowed_exts:
        allowed_exts.add(".markdown")
    if suffix not in {".docm", ".xlsm", ".xlsb"} and suffix not in allowed_exts:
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
    storage_key = f"{chat.id}/{doc_id}{ext}"
    doc_dir_prefix = f"{chat.id}/{doc_id}"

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
        images_payload.append(
            {
                "id": img.id,
                "filename": sanitize_display_filename(img.filename),
                "mime_type": img.mime_type,
                "width": img.width,
                "height": img.height,
                "page": img.page,
                "alt": img.alt,
                "storage_key": img_key,
            }
        )

    doc = Document(
        id=doc_id,
        chat_id=chat.id,
        user_id=user.id,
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
        chat_id=chat.id,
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
    display_name = sanitize_display_filename(filename)

    await _assert_chat_file_limit(db, chat.id, settings.upload_max_files_per_chat)

    processed = await asyncio.to_thread(
        process_uploaded_image,
        data,
        display_name,
        max_bytes=settings.upload_max_image_bytes,
    )

    doc_id = uuid.uuid4()
    storage_key = f"{chat.id}/{doc_id}{processed.ext}"
    doc_dir_prefix = f"{chat.id}/{doc_id}"
    llm_key = f"{doc_dir_prefix}/llm.jpg"
    thumb_key = f"{doc_dir_prefix}/thumb.webp"
    sha256_hex = hashlib.sha256(data).hexdigest()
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
        chat_id=chat.id,
        user_id=user.id,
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
        chat_id=chat.id,
        max_files=settings.upload_max_files_per_chat,
        storage=storage,
        files_to_write=files_to_write,
        rollback_prefix=doc_dir_prefix,
        doc=doc,
    )


async def list_chat_documents(db: AsyncSession, chat_id: uuid.UUID) -> list[Document]:
    """Return all documents attached to a chat ordered by upload time without markdown bodies."""
    result = await db.scalars(
        select(Document)
        .options(defer(Document.parsed_markdown))
        .where(Document.chat_id == chat_id)
        .order_by(Document.created_at.asc(), Document.id.asc())
    )
    return list(result)


async def get_user_document(
    db: AsyncSession, user_id: uuid.UUID, document_id: uuid.UUID
) -> Document | None:
    """Return a document owned by user_id whose chat is not soft-deleted."""
    return await db.scalar(
        select(Document)
        .join(Chat, Chat.id == Document.chat_id)
        .where(
            Document.id == document_id,
            Document.user_id == user_id,
            Chat.deleted_at.is_(None),
        )
    )


async def get_accessible_document(
    db: AsyncSession, user: User, document_id: uuid.UUID
) -> Document | None:
    """Return a document visible to user: any document for admins, owner-only live chats otherwise."""
    if user.role == "admin":
        return await db.scalar(select(Document).where(Document.id == document_id))
    return await get_user_document(db, user.id, document_id)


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


def estimate_pre_turn_document_tokens(
    docs: Sequence[Document], model_context_window: int
) -> int:
    """Estimate document + vision token footprint before the first chat turn."""
    if not docs:
        return 0
    base = get_settings()
    doc_budget = effective_document_context_budget(
        base.document_context_max_tokens,
        model_context_window,
    )
    ready_docs = [doc for doc in docs if doc.status == "ready"]
    text_tokens = sum(doc.token_estimate for doc in ready_docs if doc.kind != "image")
    image_docs = [doc for doc in ready_docs if doc.kind == "image"]
    image_budget = (
        max(0, doc_budget - min(1000, doc_budget // 3))
        if text_tokens > 0 and doc_budget > 0
        else doc_budget
    )
    selected_images, _ = select_vision_images(
        image_docs,
        base.vision_max_images_per_turn,
        max_tokens=image_budget,
    )
    image_tokens = sum(doc.token_estimate for doc in selected_images)
    return min(text_tokens + image_tokens, doc_budget)


async def delete_user_document(
    db: AsyncSession, doc: Document, storage: DocumentStorage
) -> None:
    """Delete a document row from DB and remove its original file and extracted images."""
    storage_key = doc.storage_key
    doc_dir_prefix = f"{doc.chat_id}/{doc.id}"
    image_keys = [
        str(img["storage_key"])
        for img in (doc.images or [])
        if isinstance(img, dict) and img.get("storage_key")
    ]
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
) -> list[Document]:
    """Validate document ownership/readiness for (user_id, chat_id) and optionally bind to seq."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        return []
    rows = list(
        await db.scalars(
            select(Document).where(
                Document.id.in_(unique_ids),
                Document.user_id == user_id,
                Document.chat_id == chat_id,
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
        if changed:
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


def _truncate_text_to_tokens(text: str, max_tokens: int) -> str:
    if max_tokens <= 0 or not text:
        return ""
    current_tokens = estimate_document_tokens(text)
    if current_tokens <= max_tokens:
        return text
    # Fast O(1) linear char-ratio slice with at most two small corrections.
    cut = max(1, int(len(text) * (max_tokens / current_tokens)))
    candidate = text[:cut].rstrip()
    for _ in range(2):
        est = estimate_document_tokens(candidate)
        if est <= max_tokens or len(candidate) <= 1:
            break
        cut = max(1, int(len(candidate) * (max_tokens / est)) - 1)
        candidate = candidate[:cut].rstrip()
    return candidate


def _allocate_budgets(
    needs: list[int],
    min_needs: list[int],
    total_budget: int,
) -> list[int]:
    """Allocate tokens fairly across priority-ordered docs with surplus redistribution."""
    if not needs or total_budget <= 0:
        return [0] * len(needs)

    keep = list(range(len(needs)))
    while keep and sum(min_needs[i] for i in keep) + max(0, len(keep) - 1) > total_budget:
        keep.pop()
    if not keep:
        return [0] * len(needs)

    alloc = [0] * len(needs)
    pool = total_budget - max(0, len(keep) - 1)
    active = list(keep)
    while active:
        share = pool // len(active)
        if share <= 0:
            break
        fitted = [i for i in active if needs[i] <= share]
        if not fitted:
            rem = pool - share * len(active)
            for pos, idx in enumerate(active):
                alloc[idx] = share + (1 if pos < rem else 0)
            break
        for idx in fitted:
            alloc[idx] = needs[idx]
            pool -= needs[idx]
        fitted_set = set(fitted)
        active = [i for i in active if i not in fitted_set]
    return alloc


def _format_document_xml(
    *,
    name: str,
    doc_type: str,
    pages: int | None,
    images: int,
    truncated: bool,
    body: str,
) -> str:
    safe_name = html.escape(name, quote=True)
    safe_type = html.escape(doc_type, quote=True)
    truncated_attr = "true" if truncated else "false"
    if doc_type in {"xlsx", "xls"} and pages is not None:
        count_attr = f'sheets="{pages}"'
    else:
        pages_attr = str(pages) if pages is not None else ""
        count_attr = f'pages="{pages_attr}"'
    return (
        f'<document name="{safe_name}" type="{safe_type}" '
        f'{count_attr} images="{images}" truncated="{truncated_attr}">\n'
        f"{body}\n"
        f"</document>"
    )


async def build_document_context_block(
    db: AsyncSession,
    chat_id: uuid.UUID,
    max_tokens: int,
    *,
    priority_document_ids: list[uuid.UUID] | tuple[uuid.UUID, ...] | set[uuid.UUID] | None = None,
) -> tuple[str, int]:
    """Pack ready chat documents into an XML-delimited LLM system context block."""
    if max_tokens <= 0:
        return "", 0
    rows = list(
        await db.scalars(
            select(Document)
            .where(
                Document.chat_id == chat_id,
                Document.status == "ready",
                Document.kind == "document",
            )
            .order_by(Document.created_at.asc(), Document.id.asc())
        )
    )
    if not rows:
        return "", 0

    header_tokens = estimate_document_tokens(_CONTEXT_HEADER)
    remaining = max_tokens - header_tokens
    if remaining <= 0:
        return "", 0

    priority_set = set(priority_document_ids or ())
    ordered_rows = [
        doc
        for _, doc in sorted(
            enumerate(rows),
            key=lambda item: (0 if item[1].id in priority_set else 1, item[0]),
        )
    ]

    prepared: list[tuple[Document, str, str, int, str, int, int]] = []
    for doc in ordered_rows:
        clean_body = clean_markdown_for_llm(doc.parsed_markdown or "").strip()
        if not clean_body:
            continue
        doc_type = doc.ext.lstrip(".").lower()
        image_count = len(doc.images or [])
        full_block = _format_document_xml(
            name=doc.original_filename,
            doc_type=doc_type,
            pages=doc.page_count,
            images=image_count,
            truncated=False,
            body=clean_body,
        )
        full_tokens = estimate_document_tokens(full_block)
        empty_truncated_block = _format_document_xml(
            name=doc.original_filename,
            doc_type=doc_type,
            pages=doc.page_count,
            images=image_count,
            truncated=True,
            body=_TRUNCATION_SUFFIX.lstrip("\n"),
        )
        trunc_overhead = estimate_document_tokens(empty_truncated_block) + 4
        prepared.append(
            (doc, clean_body, doc_type, image_count, full_block, full_tokens, trunc_overhead)
        )

    if not prepared:
        return "", 0

    needs = [item[5] for item in prepared]
    min_needs = [min(item[5], item[6] + _MIN_TRUNCATED_BODY_TOKENS) for item in prepared]
    allocations = _allocate_budgets(needs, min_needs, remaining)

    blocks: list[str] = []
    for item, budget in zip(prepared, allocations):
        if budget <= 0:
            continue
        doc, clean_body, doc_type, image_count, full_block, full_tokens, trunc_overhead = item
        if full_tokens <= budget:
            blocks.append(full_block)
            continue
        body_budget = budget - trunc_overhead
        if body_budget < _MIN_TRUNCATED_BODY_TOKENS:
            continue
        trimmed = _truncate_text_to_tokens(clean_body, body_budget)
        if not trimmed:
            continue
        blocks.append(
            _format_document_xml(
                name=doc.original_filename,
                doc_type=doc_type,
                pages=doc.page_count,
                images=image_count,
                truncated=True,
                body=f"{trimmed}{_TRUNCATION_SUFFIX}",
            )
        )

    if not blocks:
        return "", 0
    combined = "\n\n".join([_CONTEXT_HEADER, *blocks])
    return combined, estimate_document_tokens(combined)


def select_vision_images(
    docs: Sequence[Document],
    max_images: int,
    priority_document_ids: Sequence[uuid.UUID] | set[uuid.UUID] | None = None,
    *,
    max_tokens: int | None = None,
) -> tuple[list[Document], list[Document]]:
    """Select up to max_images (priority first, then most recent), respecting max_tokens if given."""
    if not docs or max_images <= 0 or (max_tokens is not None and max_tokens <= 0):
        return [], list(docs)
    priority_set = set(priority_document_ids or ())
    priority_docs = [doc for doc in docs if doc.id in priority_set]
    other_docs = [doc for doc in docs if doc.id not in priority_set]

    candidates = [*priority_docs, *reversed(other_docs)]
    selected_ids: set[uuid.UUID] = set()
    used_tokens = 0
    for doc in candidates:
        if len(selected_ids) >= max_images:
            break
        cost = max(0, doc.token_estimate)
        if max_tokens is not None and selected_ids and used_tokens + cost > max_tokens:
            continue
        selected_ids.add(doc.id)
        used_tokens += cost

    selected = [doc for doc in docs if doc.id in selected_ids]
    omitted = [doc for doc in docs if doc.id not in selected_ids]
    return selected, omitted


async def build_vision_context_parts(
    db: AsyncSession,
    chat_id: uuid.UUID,
    storage: DocumentStorage,
    *,
    max_images: int = 4,
    priority_document_ids: Sequence[uuid.UUID] | None = None,
    max_tokens: int | None = None,
) -> tuple[tuple[dict[str, Any], ...], int, str]:
    """Load cached LLM JPEG derivatives and build OpenAI-compatible multimodal content parts."""
    rows = list(
        await db.scalars(
            select(Document)
            .where(
                Document.chat_id == chat_id,
                Document.status == "ready",
                Document.kind == "image",
            )
            .order_by(Document.created_at.asc(), Document.id.asc())
        )
    )
    if not rows:
        return (), 0, ""

    image_budget = max_tokens
    if max_tokens is not None and max_tokens > 0:
        has_text_docs = bool(
            await db.scalar(
                select(func.count(Document.id)).where(
                    Document.chat_id == chat_id,
                    Document.status == "ready",
                    Document.kind == "document",
                )
            )
        )
        if has_text_docs:
            image_budget = max(0, max_tokens - min(1000, max_tokens // 3))

    priority_set = set(priority_document_ids or ())
    selected, omitted = select_vision_images(
        rows,
        max_images,
        priority_set,
        max_tokens=image_budget,
    )
    overflow_note = ""
    if omitted:
        names = ", ".join(doc.original_filename for doc in omitted)
        if max_tokens is not None and len(selected) < max_images:
            overflow_note = (
                f"Часть изображений пропущена из-за лимита окна ({max_images} шт. / бюджет контекста): {names}."
            )
        else:
            overflow_note = (
                f"В чате есть более ранние изображения вне окна последних {max_images}: {names}."
            )

    parts: list[dict[str, Any]] = []
    total_tokens = 0
    for doc in selected:
        llm_meta = find_document_image(doc, "llm")
        llm_key = str(llm_meta.get("storage_key") or "") if llm_meta else ""
        if not llm_key:
            logger.warning("Missing llm derivative metadata for image document %s", doc.id)
            continue
        try:
            raw_bytes = await asyncio.to_thread(storage.get, llm_key)
        except (FileNotFoundError, OSError, ValueError):
            logger.warning("Failed to read llm derivative %s for image document %s", llm_key, doc.id)
            continue
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        turn_suffix = " (текущее сообщение)" if doc.id in priority_set else ""
        parts.append({"type": "text", "text": f"[Изображение: {doc.original_filename}{turn_suffix}]"})
        parts.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})
        total_tokens += max(0, doc.token_estimate)

    return tuple(parts), total_tokens, overflow_note
