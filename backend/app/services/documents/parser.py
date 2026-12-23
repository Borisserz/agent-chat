"""Extractor registry and top-level async parse_document entrypoint."""

from __future__ import annotations

import asyncio

from .convert_doc import DocExtractor
from .docx import DocxExtractor
from .excel import ExcelExtractor
from .pdf import PdfExtractor
from .pptx import PptxExtractor
from .security import detect_and_validate
from .text import TextExtractor
from .types import (
    DocumentExtractor,
    DocumentFormat,
    DocumentTimeoutError,
    ParsedDocument,
    ParseLimits,
)

EXTRACTORS: dict[DocumentFormat, DocumentExtractor] = {
    "txt": TextExtractor(is_markdown=False),
    "md": TextExtractor(is_markdown=True),
    "docx": DocxExtractor(),
    "pdf": PdfExtractor(),
    "doc": DocExtractor(),
    "pptx": PptxExtractor(),
    "xlsx": ExcelExtractor("xlsx"),
    "xls": ExcelExtractor("xls"),
}


async def parse_document(
    data: bytes, filename: str, *, limits: ParseLimits | None = None
) -> ParsedDocument:
    """Validate and parse a document into clean Markdown, page metadata, warnings, and images."""
    effective_limits = limits or ParseLimits()
    fmt = await asyncio.to_thread(detect_and_validate, data, filename, effective_limits)
    extractor = EXTRACTORS[fmt]
    try:
        return await asyncio.wait_for(
            extractor.extract(data, filename=filename, limits=effective_limits),
            timeout=effective_limits.parse_timeout_s,
        )
    except (TimeoutError, asyncio.TimeoutError) as exc:
        raise DocumentTimeoutError(
            f"Parsing '{filename}' timed out after {effective_limits.parse_timeout_s}s."
        ) from exc
