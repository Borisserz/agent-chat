"""Tests for document security validation, ZIP/XML guards, and image sniffing."""

from __future__ import annotations

import io
import zipfile

import pytest
from PIL import Image

from app.services.documents.errors import (
    MIME_BY_EXT,
    localize_parse_error,
    localize_warning,
)
from app.services.documents.security import (
    MACRO_EXTENSIONS,
    MAX_ZIP_ENTRIES,
    detect_and_validate,
    open_safe_zip,
    safe_read_zip_member,
    safe_xml_frombytes,
    validate_image_bytes,
)
from app.services.documents.types import (
    DocumentCorruptError,
    DocumentEncryptedError,
    DocumentTooLargeError,
    EmptyDocumentError,
    ExtractedImage,
    MacroBlockedError,
    ParseLimits,
    ParseWarning,
    UnsupportedFormatError,
    ZipBombError,
)


def _make_zip(entries: dict[str, bytes], *, compress: int = zipfile.ZIP_DEFLATED) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=compress) as zf:
        for name, content in entries.items():
            zf.writestr(name, content)
    return buf.getvalue()


def _minimal_docx_bytes(*, extra: dict[str, bytes] | None = None, content_types: bytes | None = None) -> bytes:
    entries = {
        "[Content_Types].xml": content_types or (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            b'<Override PartName="/word/document.xml" '
            b'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            b'</Types>'
        ),
        "word/document.xml": (
            b'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            b'<w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body></w:document>'
        ),
    }
    if extra:
        entries.update(extra)
    return _make_zip(entries)


def _make_image(fmt: str, size: tuple[int, int] = (32, 24)) -> bytes:
    buf = io.BytesIO()
    mode = "RGB" if fmt == "JPEG" else "RGBA"
    color = (10, 120, 200) if mode == "RGB" else (10, 120, 200, 255)
    Image.new(mode, size, color).save(buf, format=fmt)
    return buf.getvalue()


def test_empty_and_too_large() -> None:
    limits = ParseLimits(max_file_bytes=10)
    with pytest.raises(EmptyDocumentError) as exc_info:
        detect_and_validate(b"", "note.txt", limits)
    assert exc_info.value.http_status == 422
    assert exc_info.value.code == "empty_document"

    with pytest.raises(DocumentTooLargeError) as exc_info:
        detect_and_validate(b"x" * 11, "note.txt", limits)
    assert exc_info.value.http_status == 413
    assert exc_info.value.code == "file_too_large"


def _minimal_xlsx_bytes(*, extra: dict[str, bytes] | None = None, content_types: bytes | None = None) -> bytes:
    entries = {
        "[Content_Types].xml": content_types or (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            b'<Override PartName="/xl/workbook.xml" '
            b'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            b'</Types>'
        ),
        "xl/workbook.xml": (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'
        ),
    }
    if extra:
        entries.update(extra)
    return _make_zip(entries)


def _minimal_pptx_bytes(*, extra: dict[str, bytes] | None = None, content_types: bytes | None = None) -> bytes:
    entries = {
        "[Content_Types].xml": content_types or (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            b'<Override PartName="/ppt/presentation.xml" '
            b'ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
            b'</Types>'
        ),
        "ppt/presentation.xml": (
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'
        ),
    }
    if extra:
        entries.update(extra)
    return _make_zip(entries)


def test_extension_mapping_and_unsupported() -> None:
    limits = ParseLimits()
    assert detect_and_validate(b"# Title\nhello", "readme.markdown", limits) == "md"
    assert detect_and_validate(b"plain text", "notes.TXT", limits) == "txt"
    assert detect_and_validate(b"%PDF-1.7\n...", "report.pdf", limits) == "pdf"
    assert detect_and_validate(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1rest", "old.doc", limits) == "doc"
    assert detect_and_validate(b"{\\rtf1\\ansi hello}", "rtf_as_doc.doc", limits) == "doc"
    assert detect_and_validate(_minimal_docx_bytes(), "clean.docx", limits) == "docx"
    assert detect_and_validate(_minimal_pptx_bytes(), "deck.pptx", limits) == "pptx"
    assert detect_and_validate(_minimal_xlsx_bytes(), "data.xlsx", limits) == "xlsx"
    assert detect_and_validate(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1rest", "legacy.xls", limits) == "xls"

    for name in ("deck.key", "archive.zip", "noext"):
        with pytest.raises(UnsupportedFormatError) as exc_info:
            detect_and_validate(b"hello world", name, limits)
        assert exc_info.value.http_status == 415


def test_pptx_security_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.services.documents.security as sec

    limits = ParseLimits()
    assert {".docm", ".xlsm", ".xlsb", ".pptm", ".ppsm", ".potm", ".ppam"} <= MACRO_EXTENSIONS
    assert detect_and_validate(_minimal_pptx_bytes(), "valid.pptx", limits) == "pptx"

    for bad_name in ("evil.pptm", "evil.ppsm", "evil.potm", "evil.ppam"):
        with pytest.raises(MacroBlockedError) as exc_info:
            detect_and_validate(b"PK\x03\x04anything", bad_name, limits)
        assert exc_info.value.code == "macro_blocked"

    vba_pptx = _minimal_pptx_bytes(extra={"ppt/vbaProject.bin": b"vba"})
    with pytest.raises(MacroBlockedError):
        detect_and_validate(vba_pptx, "evil.pptx", limits)

    macro_ct = (
        b'<Types><Override PartName="/ppt/presentation.xml" '
        b'ContentType="application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml"/></Types>'
    )
    with pytest.raises(MacroBlockedError):
        detect_and_validate(_minimal_pptx_bytes(content_types=macro_ct), "spoofed.pptx", limits)

    # Encrypted OOXML (.pptx wrapped in OLE2 container)
    with pytest.raises(DocumentEncryptedError):
        detect_and_validate(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1encrypted", "secret.pptx", limits)

    # Missing ppt/presentation.xml or wrong magic
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(_make_zip({"[Content_Types].xml": b"<Types/>"}), "missing.pptx", limits)
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(b"not a zip", "fake.pptx", limits)

    # DTD / XXE in slide XML and slide rels rejected
    xxe_slide = _minimal_pptx_bytes(
        extra={
            "ppt/slides/slide1.xml": (
                b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><p:sld>&xxe;</p:sld>'
            )
        }
    )
    with pytest.raises(ZipBombError):
        detect_and_validate(xxe_slide, "xxe.pptx", limits)

    xxe_rels = _minimal_pptx_bytes(
        extra={"ppt/slides/_rels/slide1.xml.rels": "<!DOCTYPE html><Relationships/>".encode("utf-16")}
    )
    with pytest.raises(ZipBombError):
        detect_and_validate(xxe_rels, "xxe_rels.pptx", limits)

    # Cumulative uncompressed budget check catches spoofed ZIP header sizes in PPTX
    monkeypatch.setattr(sec, "MAX_ZIP_UNCOMPRESSED_BYTES", 200)
    monkeypatch.setattr(sec, "_DEFAULT_MEMBER_MAX_BYTES", 1000)
    real_open = sec.open_safe_zip

    def open_with_spoofed_size(data: bytes) -> zipfile.ZipFile:
        zf = real_open(data)
        for info in zf.infolist():
            info.file_size = 0
        return zf

    monkeypatch.setattr(sec, "open_safe_zip", open_with_spoofed_size)
    with pytest.raises(ZipBombError):
        detect_and_validate(_minimal_pptx_bytes(extra={"ppt/big.bin": b"A" * 500}), "spoof.pptx", limits)
    monkeypatch.undo()


def test_core_types_and_errors_localization() -> None:
    limits = ParseLimits()
    assert limits.max_chart_series == 20
    assert limits.max_chart_points == 200

    img = ExtractedImage(id="img-1", filename="img-1.png", mime_type="image/png", data=b"x")
    assert img.role == "embedded"

    assert (
        MIME_BY_EXT[".pptx"]
        == "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    )
    assert "PPTX" in localize_parse_error("unsupported_format")
    assert ".pptm" in localize_parse_error("macro_blocked")
    assert "LibreOffice" in localize_parse_error("converter_unavailable")

    for code in (
        "hidden_slides",
        "chart_unparsed",
        "chart_truncated",
        "slide_render_unavailable",
        "scanned_pdf_vision",
        "smartart_unparsed",
        "formula_no_cache",
        "excel_sheet_truncated",
    ):
        localized = localize_warning(ParseWarning(code=code, message="raw fallback", pages=(2, 5)))
        assert localized["code"] == code
        assert localized["message"] != "raw fallback"
        assert localized["pages"] == [2, 5]


def test_xlsx_and_xls_security_validation() -> None:
    limits = ParseLimits()
    for bad_name in ("evil.xlsm", "evil.xlsb"):
        with pytest.raises(MacroBlockedError) as exc_info:
            detect_and_validate(b"PK\x03\x04anything", bad_name, limits)
        assert exc_info.value.code == "macro_blocked"

    vba_xlsx = _minimal_xlsx_bytes(extra={"xl/vbaProject.bin": b"vba"})
    with pytest.raises(MacroBlockedError):
        detect_and_validate(vba_xlsx, "evil.xlsx", limits)

    macro_ct = (
        b'<Types><Override PartName="/xl/workbook.xml" '
        b'ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>'
    )
    with pytest.raises(MacroBlockedError):
        detect_and_validate(_minimal_xlsx_bytes(content_types=macro_ct), "spoofed.xlsx", limits)

    # Encrypted OOXML (.xlsx wrapped in OLE2 container)
    with pytest.raises(DocumentEncryptedError):
        detect_and_validate(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1encrypted", "secret.xlsx", limits)

    # XXE / DOCTYPE in XML member rejected before openpyxl runs
    xxe_xlsx = _minimal_xlsx_bytes(
        extra={
            "xl/sharedStrings.xml": (
                b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><sst>&xxe;</sst>'
            )
        }
    )
    with pytest.raises(ZipBombError):
        detect_and_validate(xxe_xlsx, "xxe.xlsx", limits)

    # UTF-16 BOM DOCTYPE inside .rels rejected too
    xxe_rels = _minimal_xlsx_bytes(
        extra={"_rels/.rels": '<!DOCTYPE html><Relationships/>'.encode("utf-16")}
    )
    with pytest.raises(ZipBombError):
        detect_and_validate(xxe_rels, "xxe_rels.xlsx", limits)

    # BOM-less UTF-16-LE and UTF-32-LE DOCTYPE inside .xlsx rejected before openpyxl runs
    for enc in ("utf-16-le", "utf-32-le"):
        payload = f'<?xml version="1.0" encoding="{enc.upper()}"?><!DOCTYPE x><sst/>'.encode(enc)
        xxe_bomless = _minimal_xlsx_bytes(extra={"xl/sharedStrings.xml": payload})
        with pytest.raises(ZipBombError):
            detect_and_validate(xxe_bomless, f"xxe_{enc}.xlsx", limits)

    # BOM-less UTF-16-LE macroEnabled Content_Types rejected
    macro_ct_utf16 = (
        '<?xml version="1.0" encoding="UTF-16LE"?>'
        '<Types><Override PartName="/xl/workbook.xml" '
        'ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>'
    ).encode("utf-16-le")
    with pytest.raises(MacroBlockedError):
        detect_and_validate(_minimal_xlsx_bytes(content_types=macro_ct_utf16), "macro16.xlsx", limits)

    # Missing xl/workbook.xml or wrong magic
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(_make_zip({"other.txt": b"hi"}), "not_xlsx.xlsx", limits)
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(b"not a zip", "fake.xlsx", limits)

    # Spoofed .xls (HTML/CSV/TSV renamed to .xls) must be rejected
    for spoof in (b"<html><table><tr><td>1</td></tr></table></html>", b"a,b\n1,2\n", b"a\tb\n1\t2\n"):
        with pytest.raises(UnsupportedFormatError):
            detect_and_validate(spoof, "export.xls", limits)


def test_macro_blocking() -> None:
    limits = ParseLimits()
    with pytest.raises(MacroBlockedError) as exc_info:
        detect_and_validate(b"PK\x03\x04anything", "bad.docm", limits)
    assert exc_info.value.code == "macro_blocked"

    vba_docx = _minimal_docx_bytes(extra={"word/vbaProject.bin": b"vba"})
    with pytest.raises(MacroBlockedError):
        detect_and_validate(vba_docx, "evil.docx", limits)

    macro_ct = (
        b'<Types><Override PartName="/word/document.xml" '
        b'ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>'
    )
    with pytest.raises(MacroBlockedError):
        detect_and_validate(_minimal_docx_bytes(content_types=macro_ct), "spoofed.docx", limits)


def test_magic_byte_mismatches_and_binary_text() -> None:
    limits = ParseLimits()
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(b"not a pdf", "fake.pdf", limits)
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(b"not a zip", "fake.docx", limits)
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(_make_zip({"other.txt": b"hi"}), "not_docx.docx", limits)
    with pytest.raises(UnsupportedFormatError):
        detect_and_validate(b"plain text", "fake.doc", limits)

    for payload in (
        b"%PDF-1.4\n",
        b"PK\x03\x04abc",
        b"\x89PNG\r\n\x1a\npng",
        b"\xff\xd8\xff\xe0jpeg",
        b"\x7fELFbin",
        b"MZ\x90\x00\x03\x00\x00\x00",
        b"hello\x00world",
        b"\x01\x02\x03\x04" * 20,
    ):
        with pytest.raises(UnsupportedFormatError):
            detect_and_validate(payload, "disguised.txt", limits)

    # Valid text starting with "MZ-" must be accepted (no bare MZ magic block)
    assert detect_and_validate(b"MZ-100 inventory code\n", "codes.txt", limits) == "txt"
    # Valid UTF-16 BOM and UTF-32-BE BOM are allowed past raw NUL check
    assert detect_and_validate("Привет".encode("utf-16"), "utf16.txt", limits) == "txt"
    assert detect_and_validate(b"\x00\x00\xfe\xff" + "Привет".encode("utf-32-be"), "utf32be.txt", limits) == "txt"


def test_zip_bomb_and_streaming_cap() -> None:
    # Too many entries
    many = {f"f{i}.txt": b"a" for i in range(MAX_ZIP_ENTRIES + 1)}
    with pytest.raises(ZipBombError):
        open_safe_zip(_make_zip(many))

    # High compression ratio (>100x on >1MB entry)
    bomb_bytes = _make_zip({"big.xml": b"0" * (2 * 1024 * 1024)}, compress=zipfile.ZIP_DEFLATED)
    with pytest.raises(ZipBombError):
        open_safe_zip(bomb_bytes)

    # Streaming read cap blocks oversized member
    small_zip = _make_zip({"part.xml": b"a" * 500})
    with open_safe_zip(small_zip) as zf:
        with pytest.raises(ZipBombError):
            safe_read_zip_member(zf, "part.xml", max_bytes=100)


def test_safe_xml_rejects_dtd_and_entity() -> None:
    for payload in (
        b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><r>&xxe;</r>',
        b'<!entity a "b"><r/>',
        '<!DOCTYPE html><r/>'.encode("utf-16"),
    ):
        with pytest.raises(ZipBombError):
            safe_xml_frombytes(payload)

    with pytest.raises(DocumentCorruptError):
        safe_xml_frombytes(b"<unclosed>")

    root = safe_xml_frombytes(b"<root><child>ok</child></root>")
    assert root.findtext("child") == "ok"


def test_validate_image_bytes() -> None:
    png = _make_image("PNG", (40, 30))
    assert validate_image_bytes(png, 100_000) == ("image/png", ".png", 40, 30)
    assert validate_image_bytes(png, 10) is None

    jpg = _make_image("JPEG", (20, 15))
    assert validate_image_bytes(jpg, 100_000) == ("image/jpeg", ".jpg", 20, 15)

    gif = _make_image("GIF", (16, 16))
    assert validate_image_bytes(gif, 100_000) == ("image/gif", ".gif", 16, 16)

    webp = _make_image("WEBP", (24, 18))
    assert validate_image_bytes(webp, 100_000) == ("image/webp", ".webp", 24, 18)

    # Disallowed formats: SVG, BMP, garbage
    assert validate_image_bytes(b'<svg xmlns="http://www.w3.org/2000/svg"></svg>', 100_000) is None
    assert validate_image_bytes(_make_image("BMP", (16, 16)), 100_000) is None
    assert validate_image_bytes(b"\x89PNG\r\n\x1a\ncorrupt", 100_000) is None

    # Pixel-bomb dimensions rejected (side > 8192)
    bomb = _make_image("PNG", (8193, 1))
    assert validate_image_bytes(bomb, 5_000_000) is None
    area_bomb = _make_image("PNG", (5100, 5100))
    assert validate_image_bytes(area_bomb, 5_000_000) is None


def test_p0_p1_security_hardening(monkeypatch: pytest.MonkeyPatch) -> None:
    import openpyxl.xml

    import app.services.documents.security as sec

    assert openpyxl.xml.DEFUSEDXML is True
    limits = ParseLimits()

    # Non-.xml/.rels member inside XLSX with XML DTD rejected
    sneaky_dtd = _minimal_xlsx_bytes(
        extra={"xl/payload.bin": b'  <!DOCTYPE x [<!ENTITY a "b">]><r>&a;</r>'}
    )
    with pytest.raises(ZipBombError):
        detect_and_validate(sneaky_dtd, "sneaky.xlsx", limits)

    # EBCDIC XML declaration rejected
    ebcdic_xml = b"\x4c\x6f\xa7\x94" + b"\x40" * 16
    with pytest.raises(ZipBombError):
        safe_xml_frombytes(ebcdic_xml)
    with pytest.raises(ZipBombError):
        detect_and_validate(_minimal_xlsx_bytes(extra={"xl/ebcdic.xml": ebcdic_xml}), "ebcdic.xlsx", limits)

    # UTF-32-BE and UTF-32-LE XML with DTD rejected
    for raw_dtd in (
        b"\x00\x00\x00\x3c" + '<?xml version="1.0"?><!DOCTYPE x><r/>'.encode("utf-32-be")[4:],
        b"\x3c\x00\x00\x00" + '<?xml version="1.0"?><!DOCTYPE x><r/>'.encode("utf-32-le")[4:],
    ):
        with pytest.raises(ZipBombError):
            safe_xml_frombytes(raw_dtd)

    # Spoofed info.file_size = 0 still caught by cumulative uncompressed cap in _validate_xlsx
    monkeypatch.setattr(sec, "MAX_ZIP_UNCOMPRESSED_BYTES", 200)
    monkeypatch.setattr(sec, "_DEFAULT_MEMBER_MAX_BYTES", 1000)
    real_open = sec.open_safe_zip

    def open_with_spoofed_size(data: bytes) -> zipfile.ZipFile:
        zf = real_open(data)
        for info in zf.infolist():
            info.file_size = 0
        return zf

    monkeypatch.setattr(sec, "open_safe_zip", open_with_spoofed_size)
    with pytest.raises(ZipBombError):
        detect_and_validate(_minimal_xlsx_bytes(extra={"xl/big.bin": b"A" * 500}), "spoof_size.xlsx", limits)
    monkeypatch.undo()

    # Encrypted DOCX (OLE2 magic) raises DocumentEncryptedError
    with pytest.raises(DocumentEncryptedError):
        detect_and_validate(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1encrypted", "secret.docx", limits)

    # Duplicate [Content_Types].xml where the second entry references vbaProject is blocked
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", b"<Types/>")
        zf.writestr(
            "[Content_Types].xml",
            b'<Types><Override PartName="/word/vbaProject.bin" ContentType="application/octet-stream"/></Types>',
        )
        zf.writestr("word/document.xml", b"<w:document/>")
    with pytest.raises(MacroBlockedError):
        detect_and_validate(buf.getvalue(), "dup_ct.docx", limits)


def _build_ole2(entry_names: list[tuple[str, int]], *, loop_fat: bool = False) -> bytes:
    """Build a minimal 512-byte-sector OLE2 CFBF buffer with specified directory entries."""
    import struct

    sec_size = 512
    header = bytearray(sec_size)
    header[:8] = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
    struct.pack_into("<H", header, 30, 9)  # sector_shift = 9 (512 bytes)
    struct.pack_into("<I", header, 44, 1)  # num_fat_sectors = 1
    struct.pack_into("<I", header, 48, 1)  # first_dir_sector = 1
    struct.pack_into("<I", header, 68, 0xFFFFFFFE)  # first_difat_sector = ENDOFCHAIN
    struct.pack_into("<I", header, 72, 0)  # num_difat_sectors = 0
    for i in range(109):
        struct.pack_into("<I", header, 76 + i * 4, 0 if i == 0 else 0xFFFFFFFF)

    fat = bytearray(sec_size)
    for i in range(sec_size // 4):
        struct.pack_into("<I", fat, i * 4, 0xFFFFFFFF)
    struct.pack_into("<I", fat, 0, 0xFFFFFFFD)  # FATSECT
    # Point directory sector 1 to itself if testing cycle protection, else ENDOFCHAIN.
    struct.pack_into("<I", fat, 4, 1 if loop_fat else 0xFFFFFFFE)

    dir_sec = bytearray(sec_size)
    for idx, (name, obj_type) in enumerate(entry_names[:4]):
        off = idx * 128
        raw_name = (name + "\x00").encode("utf-16-le")
        dir_sec[off : off + len(raw_name)] = raw_name
        struct.pack_into("<H", dir_sec, off + 64, len(raw_name))
        dir_sec[off + 66] = obj_type

    return bytes(header + fat + dir_sec)


def test_docx_streaming_zip_bomb_and_ole2_vba_check(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.services.documents.security as sec

    limits = ParseLimits()

    # DOCX uses _validate_ooxml_strict: spoofed info.file_size = 0 still hits cumulative cap
    monkeypatch.setattr(sec, "MAX_ZIP_UNCOMPRESSED_BYTES", 200)
    monkeypatch.setattr(sec, "_DEFAULT_MEMBER_MAX_BYTES", 1000)
    real_open = sec.open_safe_zip

    def open_with_spoofed_size(data: bytes) -> zipfile.ZipFile:
        zf = real_open(data)
        for info in zf.infolist():
            info.file_size = 0
        return zf

    monkeypatch.setattr(sec, "open_safe_zip", open_with_spoofed_size)
    with pytest.raises(ZipBombError):
        detect_and_validate(
            _minimal_docx_bytes(extra={"word/big.bin": b"A" * 500}),
            "spoof.docx",
            limits,
        )
    monkeypatch.undo()

    # Clean OLE2 .doc and .xls pass (even if normal body text mentions "macros" or "VBA")
    clean_doc = _build_ole2([("Root Entry", 5), ("WordDocument", 2)]) + b"discussion about macros and _VBA_PROJECT"
    clean_xls = _build_ole2([("Root Entry", 5), ("Workbook", 2)]) + b"column header: VBA"
    assert detect_and_validate(clean_doc, "clean.doc", limits) == "doc"
    assert detect_and_validate(clean_xls, "clean.xls", limits) == "xls"

    # Crafted cyclic FAT loop must terminate safely without hanging
    cyclic_doc = _build_ole2([("Root Entry", 5), ("WordDocument", 2)], loop_fat=True)
    assert detect_and_validate(cyclic_doc, "cyclic.doc", limits) == "doc"

    # Macro storages/streams rejected case-insensitively
    for bad_name in ("_VBA_PROJECT_CUR", "VBA", "Macros", "_VBA_PROJECT"):
        macro_doc = _build_ole2([("Root Entry", 5), ("WordDocument", 2), (bad_name, 1)])
        with pytest.raises(MacroBlockedError):
            detect_and_validate(macro_doc, "evil.doc", limits)
        macro_xls = _build_ole2([("Root Entry", 5), ("Workbook", 2), (bad_name, 2)])
        with pytest.raises(MacroBlockedError):
            detect_and_validate(macro_xls, "evil.xls", limits)
