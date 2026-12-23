"""Token budget allocation, structured truncation, and XML context builder for chat documents."""

from __future__ import annotations

import html
import math
import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.document import Document
from app.services.documents.tokens import (
    clean_markdown_for_llm,
    estimate_document_tokens,
)
from app.services.documents.vision_context import (
    _MAX_OVERFLOW_FILENAMES,
    VisionCandidate,
    _collect_vision_candidates,
    _format_number_ranges,
    _image_token_budget,
    build_vision_context_parts,
    find_document_image,
    select_vision_candidates,
    select_vision_images,
)

__all__ = [
    "VisionCandidate",
    "_allocate_budgets",
    "_format_document_xml",
    "_image_token_budget",
    "_truncate_structured_to_tokens",
    "_truncate_text_to_tokens",
    "build_document_context_block",
    "build_vision_context_parts",
    "effective_document_context_budget",
    "estimate_pre_turn_document_tokens",
    "find_document_image",
    "select_vision_candidates",
    "select_vision_images",
]

_MIN_TRUNCATED_BODY_TOKENS = 16
_TRUNCATION_SUFFIX = "\n...[содержимое обрезано под лимит контекста]"
_CONTEXT_HEADER = (
    "В этом чате прикреплены документы. "
    "Используй их содержимое как источник фактов при ответе пользователю."
)
_SECTION_MARKER_RE = re.compile(
    r"(?m)^(?:"
    r"<!--\s*(?P<raw_kind>page|slide|sheet)\s*:\s*(?P<raw_label>[^>]+?)\s*-->"
    r"|\[(?P<ru_kind>Страница|Слайд)\s+(?P<ru_num>\d+)\]"
    r"|\[Лист:\s*(?P<ru_sheet>[^\]]+?)\]"
    r"|##\s+Slide\s+(?P<md_slide>\d+)(?::[^\n]*)?"
    r")[ \t]*$"
)
_TRAILING_HR_RE = re.compile(r"(?:\n+[ \t]*---[ \t]*)+\Z")


@dataclass(frozen=True)
class _DocSection:
    kind: Literal["page", "slide", "sheet"]
    label: str
    content: str


def effective_document_context_budget(configured_max: int, model_context_window: int) -> int:
    """Clamp configured document context budget to 60% of the active model context window."""
    return min(configured_max, max(0, int(model_context_window * 0.6)))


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
    if base.model_supports_vision == "false":
        return min(text_tokens, doc_budget)
    image_budget = _image_token_budget(doc_budget, text_tokens > 0)
    candidates = _collect_vision_candidates(ready_docs)
    selected_candidates, _ = select_vision_candidates(
        candidates,
        base.vision_max_images_per_turn,
        max_tokens=image_budget,
    )
    image_tokens = sum(cand.token_estimate for cand in selected_candidates)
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


def _section_kind_and_label(match: re.Match[str]) -> tuple[Literal["page", "slide", "sheet"], str]:
    raw_kind = match.group("raw_kind")
    if raw_kind:
        return raw_kind, match.group("raw_label").strip()  # type: ignore[return-value]
    ru_kind = match.group("ru_kind")
    if ru_kind:
        kind: Literal["page", "slide"] = "page" if ru_kind == "Страница" else "slide"
        return kind, match.group("ru_num").strip()
    ru_sheet = match.group("ru_sheet")
    if ru_sheet is not None:
        return "sheet", ru_sheet.strip()
    return "slide", match.group("md_slide").strip()


def _split_structured_sections(text: str) -> tuple[str, list[_DocSection]]:
    matches = list(_SECTION_MARKER_RE.finditer(text))
    if len(matches) < 2:
        return text, []
    preamble = text[: matches[0].start()].strip()
    sections: list[_DocSection] = []
    idx = 0
    while idx < len(matches):
        m = matches[idx]
        kind, label = _section_kind_and_label(m)
        start = m.start()
        end_idx = idx + 1
        while end_idx < len(matches):
            between = text[m.end() : matches[end_idx].start()].strip()
            next_kind, next_label = _section_kind_and_label(matches[end_idx])
            if not between and next_kind == kind and next_label == label:
                m = matches[end_idx]
                end_idx += 1
            else:
                break
        end = matches[end_idx].start() if end_idx < len(matches) else len(text)
        sections.append(_DocSection(kind=kind, label=label, content=text[start:end].strip()))
        idx = end_idx
    return preamble, sections


def _format_omitted_sections_note(omitted: Sequence[_DocSection]) -> str:
    if not omitted:
        return _TRUNCATION_SUFFIX
    kinds = {sec.kind for sec in omitted}
    if len(kinds) == 1:
        kind = next(iter(kinds))
        if kind in ("page", "slide") and all(sec.label.isdigit() for sec in omitted):
            formatted = _format_number_ranges([int(sec.label) for sec in omitted])
            if kind == "page":
                prefix = "пропущена стр.:" if len(omitted) == 1 else "пропущены стр.:"
            else:
                prefix = "пропущен слайд:" if len(omitted) == 1 else "пропущены слайды:"
            return f"\n...[содержимое обрезано под лимит контекста; {prefix} {formatted}]"
        if kind == "sheet":
            labels = [sec.label for sec in omitted]
            shown = labels[:_MAX_OVERFLOW_FILENAMES]
            extra = len(labels) - len(shown)
            joined = ", ".join(shown)
            if extra > 0:
                joined = f"{joined} и ещё {extra}"
            prefix = "пропущен лист:" if len(omitted) == 1 else "пропущены листы:"
            return f"\n...[содержимое обрезано под лимит контекста; {prefix} {joined}]"
    return f"\n...[содержимое обрезано под лимит контекста; пропущено разделов: {len(omitted)}]"


def _strip_trailing_hr(text: str) -> str:
    return _TRAILING_HR_RE.sub("", text).rstrip()


def _count_token_units(text: str) -> tuple[int, int]:
    """Return (other_chars, cyrillic_chars) matching estimate_document_tokens."""
    cyrillic = sum(1 for ch in text if "\u0400" <= ch <= "\u052F")
    return len(text) - cyrillic, cyrillic


def _tokens_from_units(other: int, cyrillic: int) -> int:
    if other <= 0 and cyrillic <= 0:
        return 0
    return max(1, math.ceil(other / 4.0 + cyrillic / 2.6))


def _fit_note_to_budget(note: str, max_tokens: int) -> str:
    if max_tokens <= 0:
        return ""
    if estimate_document_tokens(note) <= max_tokens:
        return note
    if estimate_document_tokens(_TRUNCATION_SUFFIX) <= max_tokens:
        return _TRUNCATION_SUFFIX
    return _truncate_text_to_tokens(note, max_tokens)


def _truncate_structured_to_tokens(text: str, max_tokens: int) -> str:
    """Truncate text to max_tokens in O(N), preserving page/slide/sheet boundaries when present."""
    if max_tokens <= 0 or not text:
        return ""
    if estimate_document_tokens(text) <= max_tokens:
        return text

    preamble, sections = _split_structured_sections(text)
    if len(sections) < 2:
        suffix = _fit_note_to_budget(_TRUNCATION_SUFFIX, max_tokens)
        suffix_tokens = estimate_document_tokens(suffix)
        body_budget = max_tokens - suffix_tokens
        if body_budget <= 0:
            return suffix if suffix_tokens <= max_tokens else ""
        trimmed = _truncate_text_to_tokens(text, body_budget)
        if not trimmed:
            return suffix if suffix_tokens <= max_tokens else ""
        candidate = f"{trimmed}{suffix}"
        while estimate_document_tokens(candidate) > max_tokens and trimmed:
            trimmed = trimmed[: max(0, len(trimmed) - 4)].rstrip()
            candidate = f"{trimmed}{suffix}" if trimmed else suffix
        return candidate if estimate_document_tokens(candidate) <= max_tokens else ""

    # Precompute cumulative (other, cyrillic) units once in O(total_chars).
    has_preamble = bool(preamble)
    base_other, base_cyr = _count_token_units(preamble) if has_preamble else (0, 0)
    stripped_units: list[tuple[int, int]] = []
    cum_other, cum_cyr = base_other, base_cyr
    for idx, sec in enumerate(sections):
        sep_other = 2 if (has_preamble or idx > 0) else 0
        s_other, s_cyr = _count_token_units(sec.content)
        stripped = _strip_trailing_hr(sec.content)
        st_other, st_cyr = _count_token_units(stripped) if stripped != sec.content else (s_other, s_cyr)
        stripped_units.append((cum_other + sep_other + st_other, cum_cyr + st_cyr))
        cum_other += sep_other + s_other
        cum_cyr += s_cyr

    # Find highest section index whose body alone (without omission note) fits max_tokens.
    max_fit_idx = -1
    for idx in range(len(sections)):
        st_other, st_cyr = stripped_units[idx]
        if _tokens_from_units(st_other, st_cyr) <= max_tokens:
            max_fit_idx = idx
        else:
            break

    # Step backward from max_fit_idx only if the omission note pushes total over max_tokens.
    for idx in range(max_fit_idx, -1, -1):
        omitted = sections[idx + 1 :]
        note = _format_omitted_sections_note(omitted) if omitted else ""
        n_other, n_cyr = _count_token_units(note) if note else (0, 0)
        st_other, st_cyr = stripped_units[idx]
        if _tokens_from_units(st_other + n_other, st_cyr + n_cyr) <= max_tokens:
            kept = [preamble] if has_preamble else []
            kept.extend(sec.content for sec in sections[: idx + 1])
            joined = _strip_trailing_hr("\n\n".join(kept))
            candidate = f"{joined}{note}"
            if estimate_document_tokens(candidate) <= max_tokens:
                return candidate

    # First section alone exceeds budget -> fall back to token-ratio slicing on the first section.
    first_parts = [preamble, sections[0].content] if has_preamble else [sections[0].content]
    first_text = _strip_trailing_hr("\n\n".join(first_parts))
    note = _fit_note_to_budget(_format_omitted_sections_note(sections[1:]), max_tokens)
    note_tokens = estimate_document_tokens(note)
    body_budget = max_tokens - note_tokens
    if body_budget <= 0:
        return note if note_tokens <= max_tokens else ""
    trimmed = _truncate_text_to_tokens(first_text, body_budget)
    if not trimmed:
        return note if note_tokens <= max_tokens else ""
    candidate = f"{trimmed}{note}"
    while estimate_document_tokens(candidate) > max_tokens and trimmed:
        trimmed = trimmed[: max(0, len(trimmed) - 4)].rstrip()
        candidate = f"{trimmed}{note}" if trimmed else note
    return candidate if estimate_document_tokens(candidate) <= max_tokens else ""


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
    elif doc_type == "pptx" and pages is not None:
        count_attr = f'slides="{pages}"'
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

    suffix_tokens = estimate_document_tokens(_TRUNCATION_SUFFIX)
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
        empty_xml = _format_document_xml(
            name=doc.original_filename,
            doc_type=doc_type,
            pages=doc.page_count,
            images=image_count,
            truncated=True,
            body="",
        )
        xml_overhead = estimate_document_tokens(empty_xml) + 4
        prepared.append(
            (doc, clean_body, doc_type, image_count, full_block, full_tokens, xml_overhead)
        )

    if not prepared:
        return "", 0

    needs = [item[5] for item in prepared]
    min_needs = [
        min(item[5], item[6] + suffix_tokens + _MIN_TRUNCATED_BODY_TOKENS) for item in prepared
    ]
    allocations = _allocate_budgets(needs, min_needs, remaining)

    blocks: list[str] = []
    for item, budget in zip(prepared, allocations, strict=True):
        if budget <= 0:
            continue
        doc, clean_body, doc_type, image_count, full_block, full_tokens, xml_overhead = item
        if full_tokens <= budget:
            blocks.append(full_block)
            continue
        body_budget = budget - xml_overhead
        if body_budget < suffix_tokens + _MIN_TRUNCATED_BODY_TOKENS:
            continue
        trimmed = _truncate_structured_to_tokens(clean_body, body_budget)
        if not trimmed:
            continue
        blocks.append(
            _format_document_xml(
                name=doc.original_filename,
                doc_type=doc_type,
                pages=doc.page_count,
                images=image_count,
                truncated=True,
                body=trimmed,
            )
        )

    if not blocks:
        return "", 0
    combined = "\n\n".join([_CONTEXT_HEADER, *blocks])
    return combined, estimate_document_tokens(combined)
