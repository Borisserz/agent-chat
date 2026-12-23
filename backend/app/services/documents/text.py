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

_UTF32_BOMS = (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")
_UTF16_BOMS = (b"\xff\xfe", b"\xfe\xff")
_UTF8_BOM = b"\xef\xbb\xbf"
_EXCESS_BLANKS = re.compile(r"\n{3,}")


def _control_ratio(text: str) -> float:
    if not text:
        return 1.0
    bad = sum(1 for ch in text if ord(ch) < 32 and ch not in "\n\r\t\f")
    return bad / len(text)


def _fallback_decode_single_byte(raw: bytes) -> tuple[str, str] | None:
    """Conservative fallback for short valid cp1251/cp1252 files where charset-normalizer returns None."""
    try:
        candidate = raw.decode("cp1251")
    except UnicodeDecodeError:
        candidate = ""
    if (
        candidate
        and _control_ratio(candidate) < 0.02
        and any("\u0400" <= ch <= "\u04ff" for ch in candidate)
    ):
        return candidate, "cp1251"

    try:
        candidate = raw.decode("cp1252")
    except UnicodeDecodeError:
        return None
    if (
        candidate
        and _control_ratio(candidate) < 0.02
        and all(ch.isprintable() or ch in "\n\r\t\f" for ch in candidate)
    ):
        return candidate, "cp1252"
    return None


def decode_text_with_encoding(raw: bytes) -> tuple[str, str]:
    """Decode bytes in strict order and return (normalized_text, detected_encoding)."""
    if not raw:
        raise EmptyDocumentError("Text document is empty.")

    encoding: str
    if raw.startswith(_UTF32_BOMS):
        try:
            text = raw.decode("utf-32")
            encoding = "utf-32"
        except UnicodeDecodeError as exc:
            raise DocumentEncodingError(f"Invalid UTF-32 encoding: {exc}") from exc
    elif raw.startswith(_UTF16_BOMS):
        try:
            text = raw.decode("utf-16")
            encoding = "utf-16"
        except UnicodeDecodeError as exc:
            raise DocumentEncodingError(f"Invalid UTF-16 encoding: {exc}") from exc
    elif raw.startswith(_UTF8_BOM):
        try:
            text = raw.decode("utf-8-sig")
            encoding = "utf-8-sig"
        except UnicodeDecodeError as exc:
            raise DocumentEncodingError(f"Invalid UTF-8 encoding: {exc}") from exc
    else:
        try:
            text = raw.decode("utf-8")
            encoding = "utf-8"
        except UnicodeDecodeError as exc:
            match = from_bytes(raw).best()
            if match is not None:
                text = str(match)
                encoding = match.encoding
            else:
                fallback = _fallback_decode_single_byte(raw)
                if fallback is None:
                    raise DocumentEncodingError(
                        "Unable to detect a valid text encoding for this file."
                    ) from exc
                text, encoding = fallback

    # Reject stray NUL bytes inside decoded text (e.g. sneaky binary content)
    if "\x00" in text:
        raise DocumentEncodingError("Text document contains unexpected NUL bytes.")

    return text.replace("\r\n", "\n").replace("\r", "\n"), encoding


def decode_text(raw: bytes) -> str:
    """Decode bytes in strict order: UTF-32-LE BOM -> UTF-16 BOM -> UTF-8 BOM -> UTF-8 -> charset-normalizer."""
    text, _ = decode_text_with_encoding(raw)
    return text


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

    lines = text.split("\n")
    for idx, line in enumerate(lines):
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

        stripped_right = line.rstrip(" \t")
        if stripped_right == "":
            blank_run += 1
            out.append("")
        else:
            if blank_run >= 3:
                del out[-(blank_run - 1) :]
            blank_run = 0
            has_hard_break = (
                line.endswith("  ")
                and not stripped_right.lstrip().startswith("#")
                and idx + 1 < len(lines)
                and lines[idx + 1].strip() != ""
            )
            out.append(f"{stripped_right}  " if has_hard_break else stripped_right)

    if blank_run >= 3:
        del out[-(blank_run - 1) :]
    return "\n".join(out).strip("\n")


def parse_text_sync(
    data: bytes, *, is_markdown: bool, limits: ParseLimits
) -> ParsedDocument:
    decoded, encoding = decode_text_with_encoding(data)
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
        metadata={"is_markdown": is_markdown, "encoding": encoding},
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
