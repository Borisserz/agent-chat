"""Heading and caption detection heuristics for Russian and English documents."""

from __future__ import annotations

import re
from collections.abc import Set

MAX_HEADING_LEN = 100

_NUMBERED = re.compile(r"^(\d+(?:\.\d+)*)\.?\s+\S")
_GLUED = re.compile(r"^(\d+(?:\.\d+)*)\.?\s+(.+)$", re.DOTALL)
_SENTENCE_END = re.compile(r"([.!?])\s+(?=[A-ZА-ЯЁ0-9])")
_CODE_WORD = re.compile(r"[a-z_][a-z0-9_]*")
_NUMERIC_LABEL = re.compile(
    r"^\d+(?:[.,]\d+)?\s+"
    r"(?:год\w*|г\.?|руб\w*|р\.?|usd|eur|byn|млн\.?|млрд\.?|тыс\.?|шт\.?|"
    r"кг|см|мм|км|%|сек\.?|мин\.?|ч\.?|дн\w*|мес\w*|нед\w*|м2|м³|т\.?)$",
    re.IGNORECASE,
)
_CAPTION = re.compile(
    r"(?P<kind>таблица|табл\.?|рисунок|рис\.?|table|tbl\.?|figure|fig\.?)"
    r"\s*(?:[а-яa-z]\.)?\d+(?:\.\d+)*(?:[\s.–—:-].*)?",
    re.IGNORECASE | re.DOTALL,
)


def caption_kind(text: str) -> str | None:
    """Return 'table' / 'figure' for a table or figure caption, otherwise None."""
    m = _CAPTION.fullmatch(text.strip())
    if m is None:
        return None
    return "table" if m.group("kind").lower().startswith(("табл", "table", "tbl")) else "figure"


def section_number(text: str) -> str | None:
    m = _NUMBERED.match(text)
    return m.group(1) if m else None


def _parent_number(number: str) -> str:
    return number.rpartition(".")[0]


def _level(number: str) -> int:
    return min(len(number.split(".")), 6)


def heading_level(
    text: str, *, bold: bool, in_list: bool, known: Set[str] = frozenset()
) -> int | None:
    """Detect heading level from bold / ALL CAPS / section numbering continuity."""
    if not text or len(text) > MAX_HEADING_LEN or "\t" in text or "\n" in text or text[-1] in ".,;:":
        return None
    if _CODE_WORD.fullmatch(text) or caption_kind(text):
        return None
    letters = [c for c in text if c.isalpha()]
    if len(letters) < 3:
        return None
    caps = all(c.isupper() for c in letters)
    if not caps and _NUMERIC_LABEL.fullmatch(text.strip()):
        return None
    number = section_number(text)
    if in_list:
        return 2 if caps else None
    continues = number is not None and _parent_number(number) in known
    if not (bold or continues or (number and caps)):
        return None
    if number:
        if "." not in number and len(number) >= 4 and not text.startswith(f"{number}."):
            return 2 if caps else 3
        return _level(number)
    return 2 if caps else 3


def split_glued_heading(text: str, *, known: Set[str]) -> tuple[int, str, str] | None:
    """Split '2.1.1 Topic. Body text...' -> (3, '2.1.1 Topic', 'Body text...')."""
    if not text:
        return None
    m = _GLUED.match(text)
    if m is None or _parent_number(m.group(1)) not in known:
        return None
    number, rest = m.groups()
    end = _SENTENCE_END.search(rest)
    if end is None:
        return None
    title = rest[: end.start()] + ("" if end.group(1) == "." else end.group(1))
    body = rest[end.end() :].strip()
    heading = f"{number} {title.strip()}"
    if (
        not body
        or not title[:1].isupper()
        or len(heading) > MAX_HEADING_LEN
        or any(c in heading for c in "\n,:;")
        or sum(c.isalpha() for c in title) < 3
    ):
        return None
    return _level(number), heading, body
