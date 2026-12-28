"""Token estimation and LLM Markdown sanitization for attached documents."""

from __future__ import annotations

import re

_INTERNAL_IMAGE_RE = re.compile(
    r"!\[([^\]]*)\]\((?:/api/documents/[^)\s]+/images/[^)\s]+|doc-image://[^)\s]+)\)"
)
_PAGE_MARKER_RE = re.compile(r"<!--\s*page:(\d+)\s*-->")
_SLIDE_MARKER_RE = re.compile(r"<!--\s*slide:(\d+)\s*-->")
_SHEET_MARKER_RE = re.compile(r"<!--\s*sheet:\s*(.*?)\s*-->")


# Fixed-point weights so section sums match the whole-text estimate exactly.
# 52 units = 1 token: digits and ASCII punctuation ~1 token, Cyrillic ~1/2.6, rest ~1/4.
_UNITS_PER_TOKEN = 52
_DENSE_RE = re.compile(r"[0-9!-/:-@\[-`{-~]")
_CYRILLIC_RE = re.compile(r"[\u0400-\u052F]")


def count_token_units(text: str) -> int:
    """Return additive token weight for text (52 units per token)."""
    if not text:
        return 0
    dense = len(_DENSE_RE.findall(text))
    cyrillic = len(_CYRILLIC_RE.findall(text))
    other = len(text) - dense - cyrillic
    return dense * _UNITS_PER_TOKEN + cyrillic * 20 + other * 13


def tokens_from_units(units: int) -> int:
    """Convert additive token weight into a token estimate."""
    if units <= 0:
        return 0
    return -(-units // _UNITS_PER_TOKEN)


def estimate_document_tokens(text: str) -> int:
    """Estimate token count; must stay in sync with frontend contextEstimate.ts."""
    compact = text.strip()
    if not compact:
        return 0
    return tokens_from_units(count_token_units(compact))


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
