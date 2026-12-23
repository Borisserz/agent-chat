"""Security validation for uploaded documents, ZIP archives, XML, and embedded images."""

from __future__ import annotations

import io
import zipfile
import zlib
from pathlib import Path

from lxml import etree
from PIL import Image

from .types import (
    DocumentCorruptError,
    DocumentEncryptedError,
    DocumentFormat,
    DocumentTooLargeError,
    EmptyDocumentError,
    MacroBlockedError,
    ParseLimits,
    UnsupportedFormatError,
    ZipBombError,
)

MAX_ZIP_ENTRIES = 1_000
MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
MAX_ZIP_COMPRESSION_RATIO = 100.0
_RATIO_CHECK_MIN_BYTES = 1 * 1024 * 1024
_DEFAULT_MEMBER_MAX_BYTES = 30_000_000
_READ_CHUNK_BYTES = 64 * 1024

_OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
_ZIP_MAGIC = b"PK\x03\x04"
_PDF_MAGIC = b"%PDF-"
_UTF16_BOMS = (b"\xff\xfe", b"\xfe\xff")
_UTF32_BOMS = (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")
_UTF32_BE_LT = b"\x00\x00\x00\x3c"
_UTF32_LE_LT = b"\x3c\x00\x00\x00"
_EBCDIC_XML_MAGIC = b"\x4c\x6f\xa7\x94"
_EBCDIC_WS = b" \t\r\n\x40\x25\x0d\x15\x05"

_BINARY_MAGICS: tuple[bytes, ...] = (
    _PDF_MAGIC,
    _ZIP_MAGIC,
    b"PK\x05\x06",
    b"PK\x07\x08",
    _OLE2_MAGIC,
    b"\x89PNG\r\n\x1a\n",
    b"\xff\xd8\xff",
    b"GIF87a",
    b"GIF89a",
    b"\x7fELF",
    b"\xfe\xed\xfa\xce",
    b"\xfe\xed\xfa\xcf",
    b"\xce\xfa\xed\xfe",
    b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe",
)

_EXT_MAP: dict[str, DocumentFormat] = {
    ".pdf": "pdf",
    ".docx": "docx",
    ".doc": "doc",
    ".pptx": "pptx",
    ".txt": "txt",
    ".md": "md",
    ".markdown": "md",
    ".xlsx": "xlsx",
    ".xls": "xls",
}

MACRO_EXTENSIONS = frozenset({".docm", ".xlsm", ".xlsb", ".pptm", ".ppsm", ".potm", ".ppam"})


def open_safe_zip(data: bytes) -> zipfile.ZipFile:
    """Open a ZIP buffer after enforcing entry count, total size, ratio, and encryption guards."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data), mode="r")
    except (zipfile.BadZipFile, OSError, ValueError) as exc:
        raise DocumentCorruptError(f"Invalid or corrupted ZIP archive: {exc}") from exc

    try:
        infos = zf.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise ZipBombError(
                f"Archive contains too many entries ({len(infos)} > {MAX_ZIP_ENTRIES})."
            )
        total_uncompressed = 0
        for info in infos:
            if info.flag_bits & 0x1:
                raise DocumentEncryptedError("Archive is password-protected.")
            total_uncompressed += max(info.file_size, 0)
            if total_uncompressed > MAX_ZIP_UNCOMPRESSED_BYTES:
                raise ZipBombError(
                    f"Archive uncompressed size exceeds limit ({MAX_ZIP_UNCOMPRESSED_BYTES} bytes)."
                )
            if info.file_size > _RATIO_CHECK_MIN_BYTES:
                ratio = info.file_size / max(info.compress_size, 1)
                if ratio > MAX_ZIP_COMPRESSION_RATIO:
                    raise ZipBombError(
                        f"Archive member '{info.filename}' exceeds compression ratio limit."
                    )
        return zf
    except Exception:
        zf.close()
        raise


def safe_read_zip_member(
    zf: zipfile.ZipFile, name: str | zipfile.ZipInfo, max_bytes: int = _DEFAULT_MEMBER_MAX_BYTES
) -> bytes:
    """Read a ZIP member using a streaming byte cap to defeat spoofed headers."""
    label = name.filename if isinstance(name, zipfile.ZipInfo) else name
    try:
        with zf.open(name, "r") as member:
            chunks: list[bytes] = []
            total = 0
            while True:
                chunk = member.read(min(_READ_CHUNK_BYTES, max_bytes - total + 1))
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ZipBombError(
                        f"Archive member '{label}' exceeds size limit ({max_bytes} bytes)."
                    )
                chunks.append(chunk)
            return b"".join(chunks)
    except RuntimeError as exc:
        if "password" in str(exc).lower() or "encrypted" in str(exc).lower():
            raise DocumentEncryptedError("Archive member is password-protected.") from exc
        raise DocumentCorruptError(f"Failed to read archive member '{label}': {exc}") from exc
    except (zipfile.BadZipFile, zlib.error, EOFError, OSError) as exc:
        raise DocumentCorruptError(f"Corrupted archive member '{label}': {exc}") from exc


def _looks_like_xml(name: str, raw: bytes) -> bool:
    """Return True if a ZIP member has an XML/rels extension or starts with an XML signature."""
    low = name.lower()
    if low.endswith((".xml", ".rels")):
        return True
    if raw[:4] == _EBCDIC_XML_MAGIC or raw.lstrip(_EBCDIC_WS).startswith(_EBCDIC_XML_MAGIC):
        return True
    stripped = raw.lstrip()
    if stripped.startswith((b"<", b"\xef\xbb\xbf", _UTF32_BE_LT, _UTF32_LE_LT)):
        if stripped.startswith(b"\xef\xbb\xbf"):
            return stripped[3:].lstrip().startswith(b"<")
        return True
    if raw.startswith(_UTF32_BOMS):
        return raw[4:].replace(b"\x00", b"").lstrip().startswith(b"<")
    if raw.startswith(_UTF16_BOMS):
        return raw[2:].replace(b"\x00", b"").lstrip().startswith(b"<")
    return False


def _check_xml_no_dtd(raw: bytes) -> None:
    """Reject DTD, ENTITY, and EBCDIC XML declarations before any XML parser touches the bytes."""
    if raw[:4] == _EBCDIC_XML_MAGIC or raw.lstrip(_EBCDIC_WS).startswith(_EBCDIC_XML_MAGIC):
        raise ZipBombError("EBCDIC XML encoding is not allowed.")
    lowered = raw.lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        raise ZipBombError("XML DTD or ENTITY declarations are not allowed.")
    if b"\x00" in raw:
        compact = raw.replace(b"\x00", b"").lower()
        if b"<!doctype" in compact or b"<!entity" in compact:
            raise ZipBombError("XML DTD or ENTITY declarations are not allowed.")
    if raw.startswith(_UTF32_BOMS):
        try:
            decoded_lower = raw.decode("utf-32").lower()
        except UnicodeDecodeError as exc:
            raise DocumentCorruptError(f"Invalid UTF-32 XML encoding: {exc}") from exc
        if "<!doctype" in decoded_lower or "<!entity" in decoded_lower:
            raise ZipBombError("XML DTD or ENTITY declarations are not allowed.")
    elif raw.startswith(_UTF16_BOMS):
        try:
            decoded_lower = raw.decode("utf-16").lower()
        except UnicodeDecodeError as exc:
            raise DocumentCorruptError(f"Invalid UTF-16 XML encoding: {exc}") from exc
        if "<!doctype" in decoded_lower or "<!entity" in decoded_lower:
            raise ZipBombError("XML DTD or ENTITY declarations are not allowed.")


def safe_xml_frombytes(raw: bytes) -> etree._Element:
    """Parse XML safely, rejecting DOCTYPE/ENTITY declarations and disabling external resolution."""
    _check_xml_no_dtd(raw)

    parser = etree.XMLParser(
        resolve_entities=False,
        no_network=True,
        dtd_validation=False,
        load_dtd=False,
        huge_tree=False,
    )
    try:
        return etree.fromstring(raw, parser=parser)
    except (etree.XMLSyntaxError, ValueError) as exc:
        raise DocumentCorruptError(f"Malformed XML content: {exc}") from exc


def _is_binary_text_payload(data: bytes) -> bool:
    for magic in _BINARY_MAGICS:
        if data.startswith(magic):
            return True
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return True
    if data.startswith(_UTF32_BOMS) or data.startswith(_UTF16_BOMS):
        return False

    sample = data[:8192]
    if b"\x00" in sample:
        return True
    if sample:
        control_count = sum(1 for b in sample if b < 32 and b not in (9, 10, 12, 13))
        if control_count / len(sample) > 0.05:
            return True
    return False


def _content_types_has_macro(raw: bytes) -> bool:
    compact = raw.replace(b"\x00", b"").lower()
    return b"macroenabled" in compact or b"vbaproject" in compact


def _validate_docx(data: bytes) -> None:
    if data.startswith(_OLE2_MAGIC):
        raise DocumentEncryptedError("DOCX file is password-protected or encrypted.")
    if not data.startswith(_ZIP_MAGIC):
        raise UnsupportedFormatError("File content does not match DOCX (ZIP) format.")
    with open_safe_zip(data) as zf:
        infos = zf.infolist()
        lower_names = {info.filename.lower() for info in infos}
        if "word/vbaproject.bin" in lower_names:
            raise MacroBlockedError("DOCX files containing VBA macros are not allowed.")
        if "[content_types].xml" not in lower_names or "word/document.xml" not in lower_names:
            raise UnsupportedFormatError(
                "ZIP archive is missing required DOCX entries ([Content_Types].xml, word/document.xml)."
            )
        for info in infos:
            if info.filename.lower() == "[content_types].xml":
                content_types = safe_read_zip_member(zf, info, max_bytes=2 * 1024 * 1024)
                if _content_types_has_macro(content_types):
                    raise MacroBlockedError("Macro-enabled Word documents are not allowed.")


def _validate_ooxml_strict(
    data: bytes,
    *,
    format_name: str,
    vba_member: str,
    main_member: str,
    macro_doc_label: str,
) -> None:
    if data.startswith(_OLE2_MAGIC):
        raise DocumentEncryptedError(f"{format_name} file is password-protected or encrypted.")
    if not data.startswith(_ZIP_MAGIC):
        raise UnsupportedFormatError(f"File content does not match {format_name} (ZIP) format.")
    with open_safe_zip(data) as zf:
        infos = zf.infolist()
        lower_names = {info.filename.lower() for info in infos}
        if vba_member in lower_names:
            raise MacroBlockedError(f"{format_name} files containing VBA macros are not allowed.")
        if "[content_types].xml" not in lower_names or main_member not in lower_names:
            raise UnsupportedFormatError(
                f"ZIP archive is missing required {format_name} entries ([Content_Types].xml, {main_member})."
            )
        remaining = MAX_ZIP_UNCOMPRESSED_BYTES
        for info in infos:
            low = info.filename.lower()
            per_member_limit = 2 * 1024 * 1024 if low == "[content_types].xml" else _DEFAULT_MEMBER_MAX_BYTES
            member_cap = min(per_member_limit, remaining)
            if member_cap <= 0:
                raise ZipBombError(
                    f"Archive uncompressed size exceeds limit ({MAX_ZIP_UNCOMPRESSED_BYTES} bytes)."
                )
            raw = safe_read_zip_member(zf, info, max_bytes=member_cap)
            remaining -= len(raw)
            if low == "[content_types].xml" and _content_types_has_macro(raw):
                raise MacroBlockedError(f"Macro-enabled {macro_doc_label} are not allowed.")
            if _looks_like_xml(info.filename, raw):
                _check_xml_no_dtd(raw)


def _validate_xlsx(data: bytes) -> None:
    _validate_ooxml_strict(
        data,
        format_name="XLSX",
        vba_member="xl/vbaproject.bin",
        main_member="xl/workbook.xml",
        macro_doc_label="Excel workbooks",
    )


def _validate_pptx(data: bytes) -> None:
    _validate_ooxml_strict(
        data,
        format_name="PPTX",
        vba_member="ppt/vbaproject.bin",
        main_member="ppt/presentation.xml",
        macro_doc_label="PowerPoint presentations",
    )


def detect_and_validate(data: bytes, filename: str, limits: ParseLimits) -> DocumentFormat:
    """Validate file size, extension, macro policy, and magic bytes."""
    if not data:
        raise EmptyDocumentError("Uploaded document is empty.")
    if len(data) > limits.max_file_bytes:
        raise DocumentTooLargeError(
            f"File size ({len(data)} bytes) exceeds limit ({limits.max_file_bytes} bytes)."
        )

    suffix = Path(filename).suffix.lower()
    if suffix in MACRO_EXTENSIONS:
        raise MacroBlockedError(f"Macro-enabled {suffix} files are not allowed.")

    fmt = _EXT_MAP.get(suffix)
    if fmt is None:
        raise UnsupportedFormatError(
            f"Unsupported document extension '{suffix or '(none)'}'."
        )

    if fmt == "pdf":
        if _PDF_MAGIC not in data[:1024]:
            raise UnsupportedFormatError("File content does not match PDF format.")
    elif fmt == "docx":
        _validate_docx(data)
    elif fmt == "pptx":
        _validate_pptx(data)
    elif fmt == "xlsx":
        _validate_xlsx(data)
    elif fmt == "xls":
        if not data.startswith(_OLE2_MAGIC):
            raise UnsupportedFormatError("File content does not match XLS (OLE2) format.")
    elif fmt == "doc":
        is_ole2 = data.startswith(_OLE2_MAGIC)
        is_rtf = data[:64].lstrip()[:5].lower() == b"{\\rtf"
        if not (is_ole2 or is_rtf):
            raise UnsupportedFormatError("File content does not match DOC (OLE2/RTF) format.")
    elif fmt in ("txt", "md"):
        if _is_binary_text_payload(data):
            raise UnsupportedFormatError(
                f"Binary content is not allowed for '.{fmt}' files."
            )

    return fmt


_ALLOWED_IMAGE_FORMATS: tuple[tuple[str, str, str], ...] = (
    ("PNG", "image/png", ".png"),
    ("JPEG", "image/jpeg", ".jpg"),
    ("GIF", "image/gif", ".gif"),
    ("WEBP", "image/webp", ".webp"),
)
_MAX_IMAGE_SIDE = 8192
_MAX_IMAGE_PIXELS = 25_000_000


def _sniff_image_format(raw: bytes) -> tuple[str, str, str] | None:
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return _ALLOWED_IMAGE_FORMATS[0]
    if raw.startswith(b"\xff\xd8\xff"):
        return _ALLOWED_IMAGE_FORMATS[1]
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return _ALLOWED_IMAGE_FORMATS[2]
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return _ALLOWED_IMAGE_FORMATS[3]
    return None


def validate_image_bytes(
    raw: bytes, max_bytes: int
) -> tuple[str, str, int | None, int | None] | None:
    """Validate raster image bytes (PNG/JPEG/WebP/GIF only); return (mime, ext, w, h) or None."""
    if not raw or len(raw) > max_bytes:
        return None
    sniffed = _sniff_image_format(raw)
    if sniffed is None:
        return None
    expected_fmt, mime_type, ext = sniffed
    try:
        with Image.open(io.BytesIO(raw)) as img:
            if (img.format or "").upper() != expected_fmt:
                return None
            width, height = img.size
            if (
                width <= 0
                or height <= 0
                or max(width, height) > _MAX_IMAGE_SIDE
                or width * height > _MAX_IMAGE_PIXELS
            ):
                return None
            img.verify()
        return mime_type, ext, width, height
    except Exception:
        return None
