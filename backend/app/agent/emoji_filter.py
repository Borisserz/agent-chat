"""Deterministic Unicode emoji removal for model prompts, streams, and checkpoints."""

from __future__ import annotations

import re

NO_EMOJI_SYSTEM_INSTRUCTION = (
    "Не используй эмодзи, смайлики и графические значки Unicode в ответах. "
    "Отвечай чистым текстом и стандартным Markdown."
)

# Disjoint ranges from keycap starters, regional indicators, VS16 symbols,
# ZWJ, FE0F, 20E3, and tag characters so the compiled regex stays linear-time.
# Intentionally excludes Cyrillic, Latin, digits, punctuation, standard arrows
# (U+2190..U+2194), dashes (U+2013/U+2014), bullets (U+2022/U+00B7), and math.
_EMOJI_BASE_RANGES = (
    r"\u231A-\u231B"
    r"\u23E9-\u23F3"
    r"\u23F8-\u23FA"
    r"\u25AA-\u25AB"
    r"\u25B6\u25C0"
    r"\u25FB-\u25FE"
    r"\u2600-\u26FF"
    r"\u2700-\u27BF"
    r"\u2934-\u2935"
    r"\u2B05-\u2B07"
    r"\u2B1B-\u2B1C"
    r"\u2B50\u2B55"
    r"\u3030\u303D"
    r"\u3297\u3299"
    r"\U0001F000-\U0001F1E5"
    r"\U0001F200-\U0001FAFF"
    r"\U0001FC00-\U0001FFFD"
)

_EMOJI_SINGLE = (
    r"(?:"
    r"[#*0-9]\uFE0F?\u20E3"
    r"|[\U0001F1E6-\U0001F1FF]{1,2}"
    r"|[\u00A9\u00AE\u2122\u2139]\uFE0F"
    rf"|[{_EMOJI_BASE_RANGES}]"
    r"|\uFE0F"
    r"|\u20E3"
    r"|[\U000E0020-\U000E007F]"
    r")"
)

_EMOJI_RUN = rf"{_EMOJI_SINGLE}(?:[ \t\u200D]*{_EMOJI_SINGLE})*\u200D*"

_EMOJI_SPAN_RE = re.compile(rf"([ \t]*)({_EMOJI_RUN})([ \t]*)")

# Any trailing sequence of spaces/tabs or emoji/combiner chars, optionally
# ending in a single potential keycap/VS16 starter so split sequences stay buffered.
_HOLD_CHARS = (
    rf"\u200D\u20E3\uFE0F"
    r"\U0001F1E6-\U0001F1FF"
    r"\U000E0020-\U000E007F"
    rf"{_EMOJI_BASE_RANGES}"
)
_POTENTIAL_HOLD_RE = re.compile(
    rf"(?:[ \t]|[#*0-9]\uFE0F?\u20E3|[\u00A9\u00AE\u2122\u2139]\uFE0F|[{_HOLD_CHARS}])*"
    r"(?:[#*0-9\u00A9\u00AE\u2122\u2139]\uFE0F?)?$"
)

_OPEN_DELIMS = frozenset("([{\"'«*")
_CLOSE_PUNCT = frozenset(".,!?;:)]}\"'»")


def _cleanup_replacement(match: re.Match[str], text: str, prev_context: str = "") -> str:
    lead = match.group(1)
    start = match.start()
    end = match.end()
    prev_ch = text[start - 1] if start > 0 else prev_context
    next_ch = text[end] if end < len(text) else ""
    at_line_start = prev_ch in ("", "\n")
    at_line_end = next_ch in ("", "\n", "\r")

    if at_line_start:
        # Preserve intentional leading indentation when content follows on the same line.
        return "" if at_line_end else lead
    if at_line_end:
        return ""
    if prev_ch in _OPEN_DELIMS and not lead:
        return ""
    if next_ch in _CLOSE_PUNCT:
        return ""
    if lead and match.group(3):
        return " "
    return lead or match.group(3)


def _strip_with_context(text: str, prev_context: str = "") -> str:
    if not text:
        return ""
    if _EMOJI_SPAN_RE.search(text) is None:
        return text
    return _EMOJI_SPAN_RE.sub(lambda m: _cleanup_replacement(m, text, prev_context), text)


def strip_emojis(text: str) -> str:
    """Remove Unicode emojis from ``text`` while preserving prose, math, and code formatting."""
    return _strip_with_context(text)


class StreamingEmojiFilter:
    """Chunk-safe streaming wrapper around ``strip_emojis`` for SSE token output."""

    def __init__(self) -> None:
        self._buffer = ""
        self._last_char = ""

    def feed(self, chunk: str) -> str:
        if not chunk:
            return ""
        self._buffer += chunk
        match = _POTENTIAL_HOLD_RE.search(self._buffer)
        split_at = match.start() if match is not None else len(self._buffer)
        if split_at == 0:
            return ""
        ready = self._buffer[:split_at]
        self._buffer = self._buffer[split_at:]
        cleaned = _strip_with_context(ready, self._last_char)
        if cleaned:
            self._last_char = cleaned[-1]
        return cleaned

    def flush(self) -> str:
        if not self._buffer:
            return ""
        cleaned = _strip_with_context(self._buffer, self._last_char)
        self._buffer = ""
        if cleaned:
            self._last_char = cleaned[-1]
        return cleaned
