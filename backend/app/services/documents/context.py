"""Token budget allocation and LLM context builders for chat documents and images."""

from __future__ import annotations

import asyncio
import base64
import html
import logging
import uuid
from collections.abc import Sequence
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.document import Document
from app.services.documents.storage import DocumentStorage
from app.services.documents.tokens import clean_markdown_for_llm, estimate_document_tokens

logger = logging.getLogger(__name__)

_MIN_TRUNCATED_BODY_TOKENS = 16
_MAX_OVERFLOW_FILENAMES = 5
_TRUNCATION_SUFFIX = "\n...[содержимое обрезано под лимит контекста]"
_CONTEXT_HEADER = (
    "В этом чате прикреплены документы. "
    "Используй их содержимое как источник фактов при ответе пользователю."
)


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


def effective_document_context_budget(configured_max: int, model_context_window: int) -> int:
    """Clamp configured document context budget to 60% of the active model context window."""
    return min(configured_max, max(0, int(model_context_window * 0.6)))


def _image_token_budget(doc_budget: int, has_text_docs: bool) -> int:
    if has_text_docs and doc_budget > 0:
        return max(0, doc_budget - min(1000, doc_budget // 3))
    return doc_budget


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
    image_budget = _image_token_budget(doc_budget, text_tokens > 0)
    selected_images, _ = select_vision_images(
        image_docs,
        base.vision_max_images_per_turn,
        max_tokens=image_budget,
    )
    image_tokens = sum(doc.token_estimate for doc in selected_images)
    return min(text_tokens + image_tokens, doc_budget)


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
    for idx in keep:
        reserved = min(needs[idx], min_needs[idx])
        alloc[idx] = reserved
        pool -= reserved

    extra_needs = [max(0, needs[i] - alloc[i]) for i in range(len(needs))]
    active = [i for i in keep if extra_needs[i] > 0]
    while active and pool > 0:
        share = pool // len(active)
        if share <= 0:
            for idx in active[:pool]:
                alloc[idx] += 1
            break
        fitted = [i for i in active if extra_needs[i] <= share]
        if not fitted:
            rem = pool - share * len(active)
            for pos, idx in enumerate(active):
                alloc[idx] += share + (1 if pos < rem else 0)
            break
        for idx in fitted:
            alloc[idx] += extra_needs[idx]
            pool -= extra_needs[idx]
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
        image_budget = _image_token_budget(max_tokens, has_text_docs)

    priority_set = set(priority_document_ids or ())
    selected, omitted = select_vision_images(
        rows,
        max_images,
        priority_set,
        max_tokens=image_budget,
    )
    overflow_note = ""
    if omitted:
        shown = [doc.original_filename for doc in omitted[:_MAX_OVERFLOW_FILENAMES]]
        extra = len(omitted) - len(shown)
        names = ", ".join(shown)
        if extra > 0:
            names = f"{names} и ещё {extra}"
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
