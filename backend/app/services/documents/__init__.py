"""Pure, DB/HTTP-free document parsing package (PDF, DOCX, DOC, PPTX, XLSX, XLS, TXT, MD)."""

from .errors import (
    MIME_BY_EXT,
    DocumentServiceError,
    derive_title_from_filename,
    is_image_filename,
    localize_parse_error,
    localize_warning,
    sanitize_display_filename,
)
from .parser import EXTRACTORS, parse_document
from .security import (
    MACRO_EXTENSIONS,
    detect_and_validate,
    open_safe_zip,
    safe_read_zip_member,
    safe_xml_frombytes,
    validate_image_bytes,
)
from .types import (
    DocumentCorruptError,
    DocumentEncodingError,
    DocumentEncryptedError,
    DocumentExtractor,
    DocumentFormat,
    DocumentParseError,
    DocumentTimeoutError,
    DocumentTooLargeError,
    EmptyDocumentError,
    ExcelLimitExceededError,
    ExtractedImage,
    ImageRole,
    LibreOfficeNotFoundError,
    MacroBlockedError,
    PageContent,
    PageStatus,
    ParsedDocument,
    ParseLimits,
    ParseWarning,
    ScannedPdfError,
    TooManyPagesError,
    UnsupportedFormatError,
    ZipBombError,
)

_CONTEXT_EXPORTS = {
    "build_document_context_block",
    "build_vision_context_parts",
    "effective_document_context_budget",
    "estimate_pre_turn_document_tokens",
    "find_document_image",
    "select_vision_images",
}


def __getattr__(name: str):
    if name in _CONTEXT_EXPORTS:
        from . import context

        return getattr(context, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = [
    "EXTRACTORS",
    "MIME_BY_EXT",
    "DocumentCorruptError",
    "DocumentEncodingError",
    "DocumentEncryptedError",
    "DocumentExtractor",
    "DocumentFormat",
    "DocumentParseError",
    "DocumentServiceError",
    "DocumentTimeoutError",
    "DocumentTooLargeError",
    "EmptyDocumentError",
    "ExcelLimitExceededError",
    "ExtractedImage",
    "ImageRole",
    "LibreOfficeNotFoundError",
    "MACRO_EXTENSIONS",
    "MacroBlockedError",
    "PageContent",
    "PageStatus",
    "ParseLimits",
    "ParseWarning",
    "ParsedDocument",
    "ScannedPdfError",
    "TooManyPagesError",
    "UnsupportedFormatError",
    "ZipBombError",
    "build_document_context_block",
    "build_vision_context_parts",
    "derive_title_from_filename",
    "detect_and_validate",
    "effective_document_context_budget",
    "estimate_pre_turn_document_tokens",
    "find_document_image",
    "is_image_filename",
    "localize_parse_error",
    "localize_warning",
    "open_safe_zip",
    "parse_document",
    "safe_read_zip_member",
    "safe_xml_frombytes",
    "sanitize_display_filename",
    "select_vision_images",
    "validate_image_bytes",
]
