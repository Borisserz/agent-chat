"""Shared low-level utilities for document parsers."""

from __future__ import annotations

import re
from typing import Any, overload

MONO_FONT_RE = re.compile(
    r"courier|consolas|menlo|monaco|mono|fira\s*code|jetbrains|source\s*code"
    r"|inconsolata|lucida\s*console|cmtt|lmtt|nimbusmono",
    re.IGNORECASE,
)


def xml_local_name(tag: Any) -> str:
    """Return the local name of an XML element tag, stripping any Clark namespace."""
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


@overload
def safe_int(raw: str | None, default: int) -> int: ...


@overload
def safe_int(raw: str | None, default: None = None) -> int | None: ...


def safe_int(raw: str | None, default: int | None = None) -> int | None:
    """Parse an integer string defensively, returning default on None or invalid input."""
    if raw is None:
        return default
    try:
        return int(raw.strip())
    except (ValueError, TypeError):
        return default


def format_code_fence(lines: list[str]) -> str:
    """Wrap code lines in a backtick fence wider than any literal backtick run inside."""
    joined = "\n".join(lines)
    longest = max((len(m.group(0)) for m in re.finditer(r"`+", joined)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}\n{joined}\n{fence}"
