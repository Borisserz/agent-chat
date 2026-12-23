"""Token estimation and LLM Markdown sanitization for attached documents."""

from __future__ import annotations

import math
import re

_INTERNAL_IMAGE_RE = re.compile(
    r"!\[([^\]]*)\]\((?:/api/documents/[^)\s]+/images/[^)\s]+|doc-image://[^)\s]+)\)"
)
_PAGE_MARKER_RE = re.compile(r"<!--\s*page:(\d+)\s*-->")
_SLIDE_MARKER_RE = re.compile(r"<!--\s*slide:(\d+)\s*-->")
_SHEET_MARKER_RE = re.compile(r"<!--\s*sheet:\s*(.*?)\s*-->")


def estimate_document_tokens(text: str) -> int:
    """Estimate token count using Cyrillic-aware ratios matching frontend contextEstimate.ts."""
    compact = text.strip()
    if not compact:
        return 0
    cyrillic = sum(1 for ch in compact if "\u0400" <= ch <= "\u052F")
    other = len(compact) - cyrillic
    return max(1, math.ceil(other / 4.0 + cyrillic / 2.6))


def clean_markdown_for_llm(markdown: str) -> str:
    """Convert internal image links and page/slide/sheet comments into plain LLM markers."""

    def _replace_image(match: re.Match[str]) -> str:
        alt = match.group(1).strip() or "изображение"
        return f"[Изображение: {alt}]"

    cleaned = _INTERNAL_IMAGE_RE.sub(_replace_image, markdown)
    cleaned = _PAGE_MARKER_RE.sub(r"[Страница \1]", cleaned)
    cleaned = _SLIDE_MARKER_RE.sub(r"[Слайд \1]", cleaned)
    cleaned = _SHEET_MARKER_RE.sub(lambda m: f"[Лист: {m.group(1).strip()}]", cleaned)
    return cleaned
