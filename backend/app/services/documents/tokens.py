"""Token estimation and LLM Markdown sanitization for attached documents."""

from __future__ import annotations

import math
import re

_INTERNAL_IMAGE_RE = re.compile(
    r"!\[([^\]]*)\]\((?:/api/documents/[^)\s]+/images/[^)\s]+|doc-image://[^)\s]+)\)"
)


def estimate_document_tokens(text: str) -> int:
    """Estimate token count using Cyrillic-aware ratios matching frontend contextEstimate.ts."""
    compact = text.strip()
    if not compact:
        return 0
    cyrillic = sum(1 for ch in compact if "\u0400" <= ch <= "\u052F")
    other = len(compact) - cyrillic
    return max(1, math.ceil(other / 4.0 + cyrillic / 2.6))


def clean_markdown_for_llm(markdown: str) -> str:
    """Replace internal image API/placeholder links with plain textual markers for text LLMs."""

    def _replace(match: re.Match[str]) -> str:
        alt = match.group(1).strip() or "изображение"
        return f"[Изображение: {alt}]"

    return _INTERNAL_IMAGE_RE.sub(_replace, markdown)
