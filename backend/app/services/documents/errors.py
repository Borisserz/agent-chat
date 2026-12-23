"""Service-level document errors, MIME map, Russian localization, and filename helpers."""

from __future__ import annotations

import re
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from app.services.documents.types import ParseWarning

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")
_SPLIT_DIRS_RE = re.compile(r"[\\/]")

MIME_BY_EXT: dict[str, str] = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xls": "application/vnd.ms-excel",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
}

_ERROR_MESSAGES_RU: dict[str, str] = {
    "file_too_large": "Файл превышает допустимый размер.",
    "unsupported_format": "Формат файла не поддерживается. Разрешены PDF, DOCX, DOC, XLSX, XLS, TXT, MD, PNG, JPG, WEBP и GIF.",
    "macro_blocked": "Документы с макросами (.docm, .xlsm, .xlsb или VBA) запрещены из соображений безопасности.",
    "too_many_pages": "В документе слишком много страниц.",
    "excel_too_large": "Слишком большой файл, измените его или дайте другой.",
    "scanned_pdf": "PDF содержит только сканы без текстового слоя. Загрузите PDF с текстом или DOCX.",
    "encrypted_pdf": "Файл защищён паролем или зашифрован.",
    "archive_limit": "Структура файла не прошла проверку безопасности (превышены лимиты архива или XML).",
    "empty_document": "Документ пуст или не содержит извлекаемого текста.",
    "invalid_encoding": "Не удалось определить корректную текстовую кодировку файла.",
    "parse_failed": "Не удалось разобрать документ. Возможно, файл повреждён.",
    "converter_unavailable": "Конвертация .doc временно недоступна (LibreOffice не найден).",
    "conversion_timeout": "Превышено время обработки документа.",
    "chat_file_limit": "Достигнут лимит прикреплённых файлов для этого чата.",
    "document_not_found": "Документ не найден.",
    "document_not_ready": "Один из документов ещё не готов к использованию.",
}


class DocumentServiceError(Exception):
    """Typed service-level document error mapped directly to an HTTP JSON response."""

    def __init__(self, http_status: int, code: str, message: str) -> None:
        self.http_status = http_status
        self.code = code
        self.message = message
        super().__init__(message)


def localize_parse_error(code: str, fallback: str = "") -> str:
    """Return a user-facing Russian error message for a document error code."""
    return _ERROR_MESSAGES_RU.get(code) or fallback or _ERROR_MESSAGES_RU["parse_failed"]


def _format_pages(pages: tuple[int, ...] | list[int]) -> str:
    return ", ".join(str(p) for p in pages)


def localize_warning(warning: ParseWarning) -> dict[str, Any]:
    """Convert a ParseWarning into a serialized dict with a localized Russian message."""
    pages = list(warning.pages)
    if warning.code == "partial_scan":
        if pages:
            message = f"Пропущены страницы-сканы без текстового слоя: {_format_pages(pages)}."
        else:
            message = "Часть страниц является сканами без текстового слоя и была пропущена."
    elif warning.code == "hybrid_ocr_layer":
        if pages:
            message = f"На страницах обнаружен OCR-слой поверх скана (возможны опечатки): {_format_pages(pages)}."
        else:
            message = "В документе обнаружен OCR-слой поверх скана; возможны неточности распознавания."
    elif warning.code == "content_truncated":
        message = "Текст документа был обрезан до максимального допустимого объёма."
    elif warning.code == "vector_only":
        if pages:
            message = f"Страницы содержат векторную графику без текста: {_format_pages(pages)}."
        else:
            message = "Документ содержит векторную графику, текст из неё не извлекался."
    elif warning.code == "images_limit_reached":
        message = "Достигнут лимит извлечённых изображений; лишние изображения пропущены."
    elif warning.code == "animated_gif_first_frame":
        message = "Анимированный GIF: сохранён и анализируется только первый кадр."
    elif warning.code == "animated_webp_first_frame":
        message = "Анимированный WebP: сохранён и анализируется только первый кадр."
    else:
        message = warning.message
    return {"code": warning.code, "message": message, "pages": pages}


def is_image_filename(filename: str, allowed_image_exts: Sequence[str]) -> bool:
    """Return True if filename suffix is one of the configured image extensions."""
    suffix = Path(sanitize_display_filename(filename)).suffix.lower()
    if not suffix:
        return False
    return suffix in {ext.lower() for ext in allowed_image_exts}


def sanitize_display_filename(name: str) -> str:
    """Strip paths and control characters from an uploaded filename and cap length at 255."""
    raw = (name or "").replace("\x00", "")
    parts = [part for part in _SPLIT_DIRS_RE.split(raw) if part]
    base = parts[-1] if parts else ""
    base = _CONTROL_CHARS_RE.sub("", base).strip()
    base = base.strip(".") if base in {".", ".."} else base
    if not base:
        return "document"
    if len(base) <= 255:
        return base
    suffix = Path(base).suffix
    if 0 < len(suffix) < 32:
        stem = base[: 255 - len(suffix)].rstrip()
        return f"{stem}{suffix}" if stem else base[:255]
    return base[:255]


def derive_title_from_filename(filename: str) -> str:
    """Build a human-friendly chat title seed from a document filename."""
    clean = sanitize_display_filename(filename)
    stem = Path(clean).stem.strip()
    return stem or clean
