"""Multimodal vision candidate selection and OpenAI-compatible content builders."""

from __future__ import annotations

import asyncio
import base64
import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.models.document import Document
from app.services.documents.image import (
    _MAX_LLM_SIDE,
    _MIN_IMAGE_TOKENS,
    _estimate_image_tokens,
    build_llm_jpeg_derivative,
)
from app.services.documents.storage import DocumentStorage

logger = logging.getLogger(__name__)

_MAX_OVERFLOW_FILENAMES = 5
_RENDER_ROLES = frozenset({"slide_render", "page_render"})


@dataclass(frozen=True)
class VisionCandidate:
    doc: Document
    kind: Literal["image", "document"]
    role: str
    storage_key: str
    token_estimate: int
    page: int | None = None
    alt: str = ""
    image_id: str = "llm"
    is_llm_derivative: bool = True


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


def _image_token_budget(doc_budget: int, has_text_docs: bool) -> int:
    if has_text_docs and doc_budget > 0:
        return max(0, doc_budget - min(1000, doc_budget // 3))
    return doc_budget


def _format_number_ranges(nums: Sequence[int]) -> str:
    unique = sorted(set(nums))
    if not unique:
        return ""
    ranges: list[str] = []
    start = prev = unique[0]
    for num in unique[1:]:
        if num == prev + 1:
            prev = num
            continue
        ranges.append(str(start) if start == prev else f"{start}–{prev}")
        start = prev = num
    ranges.append(str(start) if start == prev else f"{start}–{prev}")
    return ", ".join(ranges)


def _estimate_doc_image_tokens(entry: dict[str, Any]) -> int:
    raw_est = entry.get("llm_token_estimate")
    if isinstance(raw_est, int) and raw_est > 0:
        return raw_est
    width = entry.get("llm_width") or entry.get("width")
    height = entry.get("llm_height") or entry.get("height")
    if isinstance(width, int) and isinstance(height, int) and width > 0 and height > 0:
        scale = min(1.0, _MAX_LLM_SIDE / max(width, height))
        return _estimate_image_tokens(max(1, int(width * scale)), max(1, int(height * scale)))
    return _MIN_IMAGE_TOKENS


def _collect_vision_candidates(docs: Sequence[Document]) -> list[VisionCandidate]:
    """Flatten ready standalone images and extracted document images into ordered candidates."""
    candidates: list[VisionCandidate] = []
    for doc in docs:
        if doc.kind == "image":
            llm_meta = find_document_image(doc, "llm")
            llm_key = str(llm_meta.get("storage_key") or "") if llm_meta else ""
            candidates.append(
                VisionCandidate(
                    doc=doc,
                    kind="image",
                    role="standalone",
                    storage_key=llm_key,
                    token_estimate=max(0, doc.token_estimate),
                    image_id="llm",
                    is_llm_derivative=True,
                )
            )
            continue

        for entry in doc.images or []:
            if not isinstance(entry, dict):
                continue
            llm_key = str(entry.get("llm_storage_key") or "")
            orig_key = str(entry.get("storage_key") or "")
            storage_key = llm_key or orig_key
            if not storage_key:
                continue
            page = entry.get("page")
            candidates.append(
                VisionCandidate(
                    doc=doc,
                    kind="document",
                    role=str(entry.get("role") or "embedded"),
                    storage_key=storage_key,
                    token_estimate=_estimate_doc_image_tokens(entry),
                    page=page if isinstance(page, int) else None,
                    alt=str(entry.get("alt") or "").strip(),
                    image_id=str(entry.get("id") or ""),
                    is_llm_derivative=bool(llm_key),
                )
            )
    return candidates


def _candidate_role_rank(role: str) -> int:
    if role in _RENDER_ROLES:
        return 0
    if role == "chart":
        return 1
    return 2


def select_vision_candidates(
    candidates: Sequence[VisionCandidate],
    max_images: int,
    priority_document_ids: Sequence[uuid.UUID] | set[uuid.UUID] | None = None,
    *,
    max_tokens: int | None = None,
) -> tuple[list[VisionCandidate], list[VisionCandidate]]:
    """Rank and select standalone + document vision candidates respecting count and token caps."""
    if not candidates or max_images <= 0 or (max_tokens is not None and max_tokens <= 0):
        return [], list(candidates)

    priority_set = set(priority_document_ids or ())
    doc_order: dict[uuid.UUID, int] = {}
    indexed: list[tuple[tuple[int, int, int, int], int]] = []
    for idx, cand in enumerate(candidates):
        doc_idx = doc_order.setdefault(cand.doc.id, len(doc_order))
        if cand.doc.id in priority_set:
            if cand.kind == "image":
                rank_key = (0, 0, doc_idx, idx)
            elif cand.role in _RENDER_ROLES:
                rank_key = (1, 0, doc_idx, idx)
            else:
                rank_key = (2, _candidate_role_rank(cand.role), doc_idx, idx)
        else:
            non_prio_role = 0 if cand.kind == "image" else _candidate_role_rank(cand.role)
            rank_key = (3, -doc_idx, non_prio_role, idx)
        indexed.append((rank_key, idx))

    indexed.sort(key=lambda item: item[0])

    selected_indices: set[int] = set()
    used_tokens = 0
    for _, orig_idx in indexed:
        if len(selected_indices) >= max_images:
            break
        cost = max(0, candidates[orig_idx].token_estimate)
        if max_tokens is not None and selected_indices and used_tokens + cost > max_tokens:
            continue
        selected_indices.add(orig_idx)
        used_tokens += cost

    selected = [cand for idx, cand in enumerate(candidates) if idx in selected_indices]
    omitted = [cand for idx, cand in enumerate(candidates) if idx not in selected_indices]
    return selected, omitted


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


def _format_vision_label(cand: VisionCandidate, *, is_priority: bool) -> str:
    if cand.kind == "image":
        turn_suffix = " (текущее сообщение)" if is_priority else ""
        return f"[Изображение: {cand.doc.original_filename}{turn_suffix}]"

    name = cand.doc.original_filename
    loc = ""
    if cand.page is not None:
        is_slide = cand.doc.ext.lower() == ".pptx" or cand.role == "slide_render"
        loc = f"слайд {cand.page}" if is_slide else f"стр. {cand.page}"
    alt = cand.alt.strip()
    if loc and alt:
        return f"[Документ: {name}, {loc} — {alt}]"
    if loc:
        return f"[Документ: {name}, {loc}]"
    if alt:
        return f"[Документ: {name} — {alt}]"
    return f"[Документ: {name}]"


def _format_vision_overflow_note(
    omitted: Sequence[VisionCandidate],
    *,
    selected_count: int,
    max_images: int,
    max_tokens: int | None,
) -> str:
    if not omitted:
        return ""
    notes: list[str] = []

    omitted_standalone = [c for c in omitted if c.kind == "image"]
    if omitted_standalone:
        shown = [c.doc.original_filename for c in omitted_standalone[:_MAX_OVERFLOW_FILENAMES]]
        extra = len(omitted_standalone) - len(shown)
        names = ", ".join(shown)
        if extra > 0:
            names = f"{names} и ещё {extra}"
        if max_tokens is not None and selected_count < max_images:
            notes.append(
                f"Часть изображений пропущена из-за лимита окна ({max_images} шт. / бюджет контекста): {names}."
            )
        else:
            notes.append(
                f"В чате есть более ранние изображения вне окна последних {max_images}: {names}."
            )

    omitted_doc = [c for c in omitted if c.kind == "document"]
    if omitted_doc:
        by_doc: dict[uuid.UUID, list[VisionCandidate]] = {}
        for cand in omitted_doc:
            by_doc.setdefault(cand.doc.id, []).append(cand)
        doc_entries: list[str] = []
        for group in list(by_doc.values())[:_MAX_OVERFLOW_FILENAMES]:
            doc = group[0].doc
            is_slides = doc.ext.lower() == ".pptx" or any(c.role == "slide_render" for c in group)
            pages = [c.page for c in group if c.page is not None]
            if pages:
                ranges = _format_number_ranges(pages)
                unit = "слайд" if len(set(pages)) == 1 else "слайды"
                if not is_slides:
                    unit = "стр."
                doc_entries.append(f"{doc.original_filename} ({unit} {ranges})")
            else:
                doc_entries.append(f"{doc.original_filename} ({len(group)} изобр.)")
        extra_docs = len(by_doc) - len(doc_entries)
        summary = ", ".join(doc_entries)
        if extra_docs > 0:
            summary = f"{summary} и ещё {extra_docs}"
        notes.append(
            f"Часть изображений из документов не передана из-за лимита ({max_images} шт. / бюджет контекста): "
            f"{summary}. При необходимости пользователь может запросить конкретные страницы или слайды."
        )

    return "\n".join(notes)


async def build_vision_context_parts(
    db: AsyncSession,
    chat_id: uuid.UUID,
    storage: DocumentStorage,
    *,
    max_images: int = 4,
    priority_document_ids: Sequence[uuid.UUID] | None = None,
    max_tokens: int | None = None,
) -> tuple[tuple[dict[str, Any], ...], int, str]:
    """Load cached LLM JPEG derivatives for standalone and document images as multimodal parts."""
    rows = list(
        await db.scalars(
            select(Document)
            .options(defer(Document.parsed_markdown))
            .where(
                Document.chat_id == chat_id,
                Document.deleted_at.is_(None),
                Document.status == "ready",
            )
            .order_by(Document.created_at.asc(), Document.id.asc())
        )
    )
    if not rows:
        return (), 0, ""

    candidates = _collect_vision_candidates(rows)
    if not candidates:
        return (), 0, ""

    image_budget = max_tokens
    if max_tokens is not None and max_tokens > 0:
        has_text_docs = any(
            doc.kind != "image" and (doc.token_estimate or 0) > 0 for doc in rows
        )
        image_budget = _image_token_budget(max_tokens, has_text_docs)

    priority_set = set(priority_document_ids or ())
    selected, omitted = select_vision_candidates(
        candidates,
        max_images,
        priority_set,
        max_tokens=image_budget,
    )
    overflow_note = _format_vision_overflow_note(
        omitted,
        selected_count=len(selected),
        max_images=max_images,
        max_tokens=max_tokens,
    )

    parts: list[dict[str, Any]] = []
    total_tokens = 0
    for cand in selected:
        if not cand.storage_key:
            logger.warning("Missing llm derivative metadata for document %s", cand.doc.id)
            continue
        try:
            raw_bytes = await asyncio.to_thread(storage.get, cand.storage_key)
        except (FileNotFoundError, OSError, ValueError):
            logger.warning(
                "Failed to read vision image %s for document %s", cand.storage_key, cand.doc.id
            )
            continue

        if cand.is_llm_derivative:
            jpeg_bytes = raw_bytes
            tokens = max(0, cand.token_estimate)
        else:
            derivative = await asyncio.to_thread(build_llm_jpeg_derivative, raw_bytes)
            if derivative is None:
                logger.warning(
                    "Failed to build fallback llm derivative from %s for document %s",
                    cand.storage_key,
                    cand.doc.id,
                )
                continue
            jpeg_bytes, _w, _h, tokens = derivative

        b64 = base64.b64encode(jpeg_bytes).decode("ascii")
        label = _format_vision_label(cand, is_priority=cand.doc.id in priority_set)
        parts.append({"type": "text", "text": label})
        parts.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})
        total_tokens += tokens

    return tuple(parts), total_tokens, overflow_note
