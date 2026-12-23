"""Tests for TXT/MD extraction, encoding detection, normalization, and truncation."""

from __future__ import annotations

import pytest

from app.services.documents import parse_document
from app.services.documents.text import decode_text
from app.services.documents.types import DocumentEncodingError, EmptyDocumentError, ParseLimits


async def test_utf8_and_utf8_bom_and_cp1251() -> None:
    text_ru = "Привет, мир!\r\nВторая строка   \r\n\r\n\r\n\r\nТретья строка."
    doc = await parse_document(text_ru.encode("utf-8"), "hello.txt")
    assert doc.format == "txt"
    assert doc.markdown == "Привет, мир!\nВторая строка\n\nТретья строка."
    assert doc.page_count == 1
    assert doc.char_count == len(doc.markdown)

    bom_doc = await parse_document(b"\xef\xbb\xbfHello BOM\nLine 2", "bom.txt")
    assert bom_doc.markdown == "Hello BOM\nLine 2"

    cp_text = "Тестовый документ на русском языке с достаточной длиной для определения кодировки Windows-1251."
    cp_doc = await parse_document(cp_text.encode("cp1251"), "legacy.txt")
    assert "Тестовый документ" in cp_doc.markdown


async def test_utf16_and_utf32_bom() -> None:
    raw = "UTF-16 Привет".encode("utf-16")
    doc = await parse_document(raw, "wide.txt")
    assert doc.markdown == "UTF-16 Привет"

    raw32 = "UTF-32 Привет".encode("utf-32-le")
    doc32 = await parse_document(b"\xff\xfe\x00\x00" + raw32, "wide32.txt")
    assert doc32.markdown == "UTF-32 Привет"

    raw32be = "UTF-32BE Привет".encode("utf-32-be")
    doc32be = await parse_document(b"\x00\x00\xfe\xff" + raw32be, "wide32be.txt")
    assert doc32be.markdown == "UTF-32BE Привет"


async def test_markdown_preserves_hard_line_break() -> None:
    doc = await parse_document(b"Line one  \nLine two\n", "breaks.md")
    assert doc.markdown == "Line one  \nLine two"


def test_decode_text_invalid_utf16_and_nul() -> None:
    with pytest.raises(DocumentEncodingError):
        decode_text(b"\xff\xfe\x00")
    with pytest.raises(DocumentEncodingError):
        decode_text(b"abc\x00def")


async def test_markdown_passthrough_preserves_indentation_and_fences() -> None:
    md = (
        "# Heading   \r\n\r\n"
        "```python\r\n"
        "def foo():   \r\n"
        "    return 1\r\n"
        "```\r\n\r\n\r\n\r\n"
        "    indented line   \r\n\r\n\r\n"
        "| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n"
    )
    doc = await parse_document(md.encode("utf-8"), "doc.md")
    assert doc.format == "md"
    assert "# Heading\n" in doc.markdown
    # Trailing spaces inside fenced code blocks preserved verbatim
    assert "def foo():   \n    return 1" in doc.markdown
    # 4+ newlines outside fence collapsed to \n\n
    assert "```\n\n    indented line" in doc.markdown
    assert "    indented line   " not in doc.markdown
    assert "| A | B |" in doc.markdown


async def test_whitespace_only_raises_empty() -> None:
    with pytest.raises(EmptyDocumentError):
        await parse_document(b"   \n\t\r\n  ", "blank.txt")


async def test_truncation_emits_warning() -> None:
    limits = ParseLimits(max_parsed_chars=25)
    doc = await parse_document(("A" * 100).encode("utf-8"), "long.txt", limits=limits)
    assert len(doc.markdown) == 25
    assert doc.char_count == 25
    assert any(w.code == "content_truncated" for w in doc.warnings)


async def test_short_cp1251_fallback_and_encoding_metadata() -> None:
    short_ru = "Информация о файле: лабораторная работа по обработке данных.".encode("cp1251")
    doc = await parse_document(short_ru, "info.txt")
    assert "Информация о файле" in doc.markdown
    assert doc.metadata["encoding"]

    utf_doc = await parse_document("Hello UTF-8".encode("utf-8"), "u.txt")
    assert utf_doc.metadata["encoding"] == "utf-8"
