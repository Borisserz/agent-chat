"""Plain-text and Markdown extractor with safe encoding detection."""

from __future__ import annotations

import asyncio
import re

from charset_normalizer import from_bytes

from .types import (
    DocumentEncodingError,
    EmptyDocumentError,
    PageContent,
    ParsedDocument,
    ParseLimits,
    ParseWarning,
    truncate_markdown,
)

_UTF32_LE_BOM = b"\xff\xfe\x00\x00"
_UTF16_BOMS = (b"\xff\xfe", b"\xfe\xff")
_UTF8_BOM = b"\xef\xbb\xbf"
_EXCESS_BLANKS = re.compile(r"\n{3,}")


def decode_text(raw: bytes) -> str:
    """Decode bytes in strict order: UTF-32-LE BOM -> UTF-16 BOM -> UTF-8 BOM -> UTF-8 -> charset-normalizer."""
    if not raw:
        raise EmptyDocumentError("Text document is empty.")

    if raw.startswith(_UTF32_LE_BOM):
        try:
            text = raw.decode("utf-32")
        except UnicodeDecodeError as exc:
            raise DocumentEncodingError(f"Invalid UTF-32 encoding: {exc}") from exc
    elif raw.startswith(_UTF16_BOMS):
        try:
            text = raw.decode("utf-16")
        except UnicodeDecodeError as exc:
            raise DocumentEncodingError(f"Invalid UTF-16 encoding: {exc}") from exc
    elif raw.startswith(_UTF8_BOM):
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise DocumentEncodingError(f"Invalid UTF-8 encoding: {exc}") from exc
    else:
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            match = from_bytes(raw).best()
            if match is None:
                raise DocumentEncodingError(
                    "Unable to detect a valid text encoding for this file."
                )
            text = str(match)

    # Reject stray NUL bytes inside decoded text (e.g. sneaky binary content)
    if "\x00" in text:
        raise DocumentEncodingError("Text document contains unexpected NUL bytes.")

    return text.replace("\r\n", "\n").replace("\r", "\n")


def _normalize_txt(text: str) -> str:
    lines = [line.rstrip(" \t") for line in text.split("\n")]
    joined = "\n".join(lines)
    joined = _EXCESS_BLANKS.sub("\n\n", joined)
    return joined.strip("\n")


def _normalize_md(text: str) -> str:
    """Trim trailing spaces and collapse 4+ consecutive newlines to \\n\\n outside fenced code blocks."""
    out: list[str] = []
    fence_char: str | None = None
    fence_len = 0
    blank_run = 0

    for line in text.split("\n"):
        if fence_char is not None:
            out.append(line)
            stripped = line.lstrip(" ")
            if (
                len(line) - len(stripped) <= 3
                and stripped.startswith(fence_char * fence_len)
                and stripped.strip(fence_char).strip() == ""
            ):
                fence_char = None
                fence_len = 0
            blank_run = 0
            continue

        stripped = line.lstrip(" ")
        indent = len(line) - len(stripped)
        if indent <= 3 and stripped.startswith(("```", "~~~")):
            ch = stripped[0]
            run = len(stripped) - len(stripped.lstrip(ch))
            if run >= 3 and (ch == "~" or "`" not in stripped[run:]):
                if blank_run >= 3:
                    del out[-(blank_run - 1) :]
                blank_run = 0
                fence_char = ch
                fence_len = run
                out.append(line)
                continue

        trimmed = line.rstrip(" \t")
        if trimmed == "":
            blank_run += 1
            out.append("")
        else:
            if blank_run >= 3:
                del out[-(blank_run - 1) :]
            blank_run = 0
            out.append(trimmed)

    if blank_run >= 3:
        del out[-(blank_run - 1) :]
    return "\n".join(out).strip("\n")


def parse_text_sync(
    data: bytes, *, is_markdown: bool, limits: ParseLimits
) -> ParsedDocument:
    decoded = decode_text(data)
    normalized = _normalize_md(decoded) if is_markdown else _normalize_txt(decoded)
    if not normalized.strip():
        raise EmptyDocumentError("Text document contains no readable text.")

    warnings: list[ParseWarning] = []
    markdown = truncate_markdown(normalized, limits, warnings)
    fmt = "md" if is_markdown else "txt"
    page = PageContent(page_number=1, markdown=markdown, status="ok")
    return ParsedDocument(
        format=fmt,
        markdown=markdown,
        pages=(page,),
        page_count=1,
        char_count=len(markdown),
        warnings=tuple(warnings),
        images=(),
        metadata={"is_markdown": is_markdown},
    )


class TextExtractor:
    def __init__(self, *, is_markdown: bool) -> None:
        self._is_markdown = is_markdown

    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        return await asyncio.to_thread(
            parse_text_sync, data, is_markdown=self._is_markdown, limits=limits
        )
