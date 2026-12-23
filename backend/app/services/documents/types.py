"""Core types, limits, protocol, and typed exceptions for document parsing."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

DocumentFormat = Literal["pdf", "docx", "doc", "pptx", "txt", "md", "xlsx", "xls"]
PageStatus = Literal["ok", "hybrid", "skipped_scan", "rendered_scan", "blank"]
ImageRole = Literal["embedded", "slide_render", "page_render", "chart"]


@dataclass(frozen=True)
class ParseLimits:
    max_file_bytes: int = 20 * 1024 * 1024
    max_pages: int = 150
    max_excel_sheets: int = 20
    max_excel_rows: int = 500
    max_excel_cols: int = 50
    max_parsed_chars: int = 500_000
    parse_timeout_s: float = 60.0
    libreoffice_concurrency: int = 2
    max_images: int = 20
    max_image_bytes: int = 5 * 1024 * 1024
    min_pdf_image_px: int = 64
    max_chart_series: int = 20
    max_chart_points: int = 200


@dataclass(frozen=True)
class ParseWarning:
    code: str
    message: str
    pages: tuple[int, ...] = ()


@dataclass(frozen=True)
class ExtractedImage:
    id: str
    filename: str
    mime_type: str
    data: bytes
    width: int | None = None
    height: int | None = None
    page: int | None = None
    alt: str = ""
    role: ImageRole = "embedded"


@dataclass(frozen=True)
class PageContent:
    page_number: int
    markdown: str
    status: PageStatus = "ok"


@dataclass(frozen=True)
class ParsedDocument:
    format: DocumentFormat
    markdown: str
    pages: tuple[PageContent, ...]
    page_count: int
    char_count: int
    warnings: tuple[ParseWarning, ...] = ()
    images: tuple[ExtractedImage, ...] = ()
    metadata: dict[str, Any] = field(default_factory=dict)


class DocumentExtractor(Protocol):
    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument: ...


class DocumentParseError(Exception):
    """Base error for all document validation and parsing failures."""

    code: str = "parse_failed"
    http_status: int = 422

    def __init__(self, message: str) -> None:
        self.message = message
        super().__init__(message)


class DocumentTooLargeError(DocumentParseError):
    code = "file_too_large"
    http_status = 413


class UnsupportedFormatError(DocumentParseError):
    code = "unsupported_format"
    http_status = 415


class MacroBlockedError(DocumentParseError):
    code = "macro_blocked"
    http_status = 422


class TooManyPagesError(DocumentParseError):
    code = "too_many_pages"
    http_status = 422


class ExcelLimitExceededError(DocumentParseError):
    code = "excel_too_large"
    http_status = 422


class ScannedPdfError(DocumentParseError):
    code = "scanned_pdf"
    http_status = 422


class DocumentEncryptedError(DocumentParseError):
    code = "encrypted_pdf"
    http_status = 422


class ZipBombError(DocumentParseError):
    code = "archive_limit"
    http_status = 422


class EmptyDocumentError(DocumentParseError):
    code = "empty_document"
    http_status = 422


class DocumentEncodingError(DocumentParseError):
    code = "invalid_encoding"
    http_status = 422


class DocumentCorruptError(DocumentParseError):
    code = "parse_failed"
    http_status = 422


class LibreOfficeNotFoundError(DocumentParseError):
    code = "converter_unavailable"
    http_status = 503


class DocumentTimeoutError(DocumentParseError):
    code = "conversion_timeout"
    http_status = 504


def truncate_markdown(
    markdown: str, limits: ParseLimits, warnings: list[ParseWarning]
) -> str:
    """Truncate markdown to max_parsed_chars and record a warning if truncated."""
    if len(markdown) <= limits.max_parsed_chars:
        return markdown
    original_len = len(markdown)
    warnings.append(
        ParseWarning(
            code="content_truncated",
            message=(
                f"Document content was truncated to {limits.max_parsed_chars} "
                f"characters (original length: {original_len})."
            ),
        )
    )
    return markdown[: limits.max_parsed_chars]
