"""Tests for born-digital PDF extraction, triage, table dedup, image extraction, and error handling."""

from __future__ import annotations

import io
from pathlib import Path
from unittest.mock import patch

import pypdfium2 as pdfium
import pytest
from PIL import Image
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from reportlab.platypus import Table, TableStyle

from app.services.documents import parse_document
from app.services.documents.pdf import _classify_page
from app.services.documents.types import (
    DocumentCorruptError,
    DocumentEncryptedError,
    EmptyDocumentError,
    ParseLimits,
    ScannedPdfError,
    TooManyPagesError,
)


def _make_digital_pdf_with_table_and_image() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=letter)
    width, height = letter
    c.drawString(60, height - 60, "Quarterly Engineering Summary Report")

    # Bordered table
    data = [
        ["Metric", "Status", "Amount"],
        ["Uptime", "Healthy", "99.9%"],
        ["UNIQUECELLTOK", "OK", "42"],
    ]
    tbl = Table(data, colWidths=[140, 100, 100])
    tbl.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 1, colors.black),
                ("BACKGROUND", (0, 0), (-1, 0), colors.lightgrey),
            ]
        )
    )
    tbl.wrapOn(c, width, height)
    tbl.drawOn(c, 60, height - 180)

    # Embedded raster image (>= 64px) and tiny icon (< 64px, should be ignored)
    big_img = Image.new("RGB", (96, 72), (30, 144, 255))
    tiny_img = Image.new("RGB", (24, 24), (255, 0, 0))
    c.drawInlineImage(big_img, 60, height - 300, width=96, height=72)
    c.drawInlineImage(tiny_img, 200, height - 300, width=24, height=24)

    c.drawString(60, height - 340, "Closing remarks after the figure.")
    c.save()
    return buf.getvalue()


def _make_scanned_pdf(pages: int = 1) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    scan = Image.new("RGB", (300, 300), (240, 240, 240))
    for _ in range(pages):
        c.drawInlineImage(scan, 0, 0, width=400, height=400)
        c.showPage()
    c.save()
    return buf.getvalue()


def _make_mixed_pdf() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    c.drawString(40, 340, "Digital page one with plenty of readable content.")
    c.showPage()
    scan = Image.new("RGB", (300, 300), (220, 220, 220))
    c.drawInlineImage(scan, 0, 0, width=400, height=400)
    c.showPage()
    c.save()
    return buf.getvalue()


def _make_blank_pdf(pages: int = 1) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    for _ in range(pages):
        c.showPage()
    c.save()
    return buf.getvalue()


def _make_multipage_hf_pdf(pages: int = 4) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    for n in range(1, pages + 1):
        c.drawString(40, 370, "Confidential Company Header")
        c.drawString(40, 200, f"Unique body paragraph on page number {n} with enough chars.")
        c.drawString(40, 30, f"Page {n} of {pages}")
        c.showPage()
    c.save()
    return buf.getvalue()


def _make_form_xobject_pdf() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    scan = Image.new("RGB", (300, 300), (250, 250, 250))
    c.drawInlineImage(scan, 0, 0, width=400, height=400)
    c.beginForm("textForm")
    c.drawString(40, 300, "Form XObject text layer with more than twenty characters inside.")
    c.endForm()
    c.doForm("textForm")
    c.save()
    return buf.getvalue()


async def test_digital_pdf_table_dedup_and_image_extraction() -> None:
    data = _make_digital_pdf_with_table_and_image()
    doc = await parse_document(data, "quarterly.pdf")

    assert doc.format == "pdf"
    assert doc.page_count == 1
    assert "Quarterly Engineering Summary Report" in doc.markdown
    assert "| Metric | Status | Amount |" in doc.markdown
    assert "UNIQUECELLTOK" in doc.markdown
    # Table cell must appear exactly once (no duplicated prose extraction)
    assert doc.markdown.count("UNIQUECELLTOK") == 1
    assert "Closing remarks after the figure." in doc.markdown

    # Only >= 64px image extracted; 24x24 tiny icon skipped
    assert len(doc.images) == 1
    img = doc.images[0]
    assert img.id == "img-1"
    assert img.page == 1
    assert img.width == 96
    assert img.height == 72
    assert "![Изображение (стр. 1)](doc-image://img-1)" in doc.markdown


async def test_pdf_scanned_mixed_blank_and_page_limit() -> None:
    scanned = await parse_document(_make_scanned_pdf(2), "scan.pdf")
    assert scanned.page_count == 2
    assert [p.status for p in scanned.pages] == ["rendered_scan", "rendered_scan"]
    assert len(scanned.images) == 2
    assert all(img.role == "page_render" for img in scanned.images)
    assert [img.page for img in scanned.images] == [1, 2]
    assert "<!-- page:1 -->\n\n![Страница 1 (скан)](doc-image://img-1)" in scanned.markdown
    assert "<!-- page:2 -->\n\n![Страница 2 (скан)](doc-image://img-2)" in scanned.markdown
    assert any(w.code == "scanned_pdf_vision" and w.pages == (1, 2) for w in scanned.warnings)

    # Scan pages exceeding limits.max_images emit images_limit_reached + partial_scan for skipped
    capped = await parse_document(_make_scanned_pdf(3), "scan_cap.pdf", limits=ParseLimits(max_images=2))
    assert len(capped.images) == 2
    assert [p.status for p in capped.pages] == ["rendered_scan", "rendered_scan", "skipped_scan"]
    assert any(w.code == "scanned_pdf_vision" and w.pages == (1, 2) for w in capped.warnings)
    assert any(w.code == "images_limit_reached" for w in capped.warnings)
    assert any(w.code == "partial_scan" and w.pages == (3,) for w in capped.warnings)

    # max_images=0 on an all-scan PDF falls back to ScannedPdfError
    with pytest.raises(ScannedPdfError) as exc_info:
        await parse_document(_make_scanned_pdf(1), "scan_zero.pdf", limits=ParseLimits(max_images=0))
    assert exc_info.value.code == "scanned_pdf"

    # Mixed digital + scanned page renders the scanned page for vision
    mixed = await parse_document(_make_mixed_pdf(), "mixed.pdf")
    assert "Digital page one" in mixed.markdown
    assert "<!-- page:2 -->\n\n![Страница 2 (скан)](doc-image://img-1)" in mixed.markdown
    assert [p.status for p in mixed.pages] == ["ok", "rendered_scan"]
    assert len(mixed.images) == 1
    assert mixed.images[0].role == "page_render"
    assert mixed.images[0].page == 2
    assert any(w.code == "scanned_pdf_vision" and w.pages == (2,) for w in mixed.warnings)

    with pytest.raises(EmptyDocumentError):
        await parse_document(_make_blank_pdf(1), "blank.pdf")

    with pytest.raises(TooManyPagesError):
        await parse_document(_make_blank_pdf(5), "many.pdf", limits=ParseLimits(max_pages=3))


def _make_vector_only_pdf() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    # Page 1: digital text page
    c.setFont("Helvetica", 11)
    c.drawString(40, 340, "Architecture overview text with plenty of characters here.")
    c.showPage()
    # Page 2: vector diagram with paths and minimal text (< MIN_CHARS)
    c.setStrokeColor(colors.navy)
    c.rect(40, 220, 120, 60, stroke=1, fill=0)
    c.rect(220, 220, 120, 60, stroke=1, fill=0)
    c.line(160, 250, 220, 250)
    c.circle(190, 140, 40, stroke=1, fill=0)
    c.setFont("Helvetica", 10)
    c.drawString(75, 245, "API")
    c.drawString(260, 245, "DB")
    c.showPage()
    c.save()
    return buf.getvalue()


async def test_pdf_vector_only_page_warns_and_renders_for_vision() -> None:
    doc = await parse_document(_make_vector_only_pdf(), "diagram.pdf")
    assert doc.page_count == 2
    assert "Architecture overview text" in doc.markdown
    assert any(w.code == "vector_only" and w.pages == (2,) for w in doc.warnings)
    assert len(doc.images) == 1
    img = doc.images[0]
    assert img.page == 2
    assert img.role == "page_render"
    assert img.alt == "Страница 2 (вектор)"
    assert img.width and img.height
    assert "![Страница 2 (вектор)](doc-image://img-1)" in doc.markdown
    assert doc.metadata["vector_only_pages"] == [2]


async def test_pdf_running_header_footer_stripping() -> None:
    doc = await parse_document(_make_multipage_hf_pdf(4), "hf.pdf")
    assert "Confidential Company Header" not in doc.markdown
    assert "Page 1 of 4" not in doc.markdown
    assert "Unique body paragraph on page number 1" in doc.markdown
    assert "Unique body paragraph on page number 4" in doc.markdown


def test_pdf_form_xobject_zero_top_level_texts_not_hybrid() -> None:
    pdf = pdfium.PdfDocument(_make_form_xobject_pdf())
    try:
        kind, chars, coverage = _classify_page(pdf[0])
    finally:
        pdf.close()
    assert chars >= 20
    assert coverage >= 0.5
    assert kind == "digital"


async def test_pdf_corrupt_and_encrypted_errors() -> None:
    with pytest.raises(DocumentCorruptError):
        await parse_document(b"%PDF-1.7\ngarbage-not-a-real-pdf", "corrupt.pdf")

    with patch(
        "app.services.documents.pdf.pdfium.PdfDocument",
        side_effect=pdfium.PdfiumError("Incorrect password"),
    ):
        with pytest.raises(DocumentEncryptedError) as exc_info:
            await parse_document(b"%PDF-1.7\nencrypted", "secret.pdf")
        assert exc_info.value.code == "encrypted_pdf"


def _unicode_font_path() -> str:
    for candidate in (
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ):
        if Path(candidate).is_file():
            return candidate
    pytest.skip("No Unicode TTF font available on this host")


async def test_pdf_headings_code_blocks_lists_xelatex_and_page_markers() -> None:
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    pdfmetrics.registerFont(TTFont("TestArialUni", _unicode_font_path()))

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(500, 600))

    # Page 1: large heading, bold subheading, XeLaTeX \u037e, tight bullet & ordered lists, mono code block
    c.setFont("Helvetica-Bold", 22)
    c.drawString(40, 560, "System Design")
    c.setFont("TestArialUni", 11)
    c.drawString(40, 530, "Introduction line with semicolon\u037e and body copy here.")
    c.drawString(40, 514, "Second line of normal body prose for median sizing.")
    c.setFont("Helvetica-Bold", 11)
    c.drawString(40, 485, "Key Points")
    c.setFont("TestArialUni", 11)
    c.drawString(40, 465, "• First bullet item")
    c.drawString(40, 450, "• Second bullet item")
    c.drawString(40, 425, "1. Step one")
    c.drawString(40, 410, "2. Step two")
    c.setFont("Courier", 10)
    c.drawString(40, 380, "def greet(name):")
    c.drawString(64, 366, "return f'hi {name}'")
    c.showPage()

    # Page 2: second page marker check
    c.setFont("Helvetica", 11)
    c.drawString(40, 500, "Page two content that has enough characters to pass triage.")
    c.save()

    doc = await parse_document(buf.getvalue(), "structured.pdf")
    assert "# System Design" in doc.markdown
    assert "semicolon;" in doc.markdown
    assert "\u037e" not in doc.markdown
    assert "### Key Points" in doc.markdown
    assert "- First bullet item\n- Second bullet item" in doc.markdown
    assert "1. Step one\n2. Step two" in doc.markdown
    assert "```\ndef greet(name):\n    return f'hi {name}'\n```" in doc.markdown
    assert "<!-- page:2 -->" in doc.markdown


async def test_pdf_russian_hyphenation_rejoin() -> None:
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    font_path = _unicode_font_path()
    pdfmetrics.registerFont(TTFont("TestArial", font_path))

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    c.setFont("TestArial", 11)
    c.drawString(40, 300, "Современная разра-")
    c.drawString(40, 286, "ботка систем анализа данных.")
    c.save()

    doc = await parse_document(buf.getvalue(), "ru_hyphen.pdf")
    assert "разработка" in doc.markdown
    assert "разра-" not in doc.markdown


async def test_pdf_horizontal_rule_table_fallback() -> None:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(500, 400))
    c.setFont("Helvetica", 10)
    # 4 horizontal rules, NO vertical rules -> fallback table detector
    rows = [
        ("Service", "Latency", "Status"),
        ("Auth", "12 ms", "OK"),
        ("Search", "45 ms", "OK"),
    ]
    y = 320
    c.line(40, y + 14, 420, y + 14)
    for r in rows:
        c.drawString(50, y, r[0])
        c.drawString(180, y, r[1])
        c.drawString(310, y, r[2])
        c.line(40, y - 6, 420, y - 6)
        y -= 24
    c.save()

    doc = await parse_document(buf.getvalue(), "hr_table.pdf")
    assert "| Service | Latency | Status |" in doc.markdown
    assert "| Auth | 12 ms | OK |" in doc.markdown


async def test_pdf_two_column_reading_order() -> None:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(600, 500))
    c.setFont("Helvetica", 10)
    # Left column (x=40..220)
    for idx in range(4):
        c.drawString(40, 420 - idx * 20, f"LEFT_COL_ITEM_{idx + 1} text")
    # Right column (x=340..540)
    for idx in range(4):
        c.drawString(340, 420 - idx * 20, f"RIGHT_COL_ITEM_{idx + 1} text")
    c.save()

    doc = await parse_document(buf.getvalue(), "two_col.pdf")
    assert doc.markdown.index("LEFT_COL_ITEM_4") < doc.markdown.index("RIGHT_COL_ITEM_1")


async def test_pdf_banner_image_dedup_and_hf_stripping_with_top_logo() -> None:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 500))
    banner = Image.new("RGB", (200, 70), (20, 60, 140))
    content_fig = Image.new("RGB", (100, 80), (200, 80, 40))

    for p in range(1, 5):
        # Repeating top margin banner image on all 4 pages
        c.drawInlineImage(banner, 40, 430, width=200, height=60)
        # Running header text below the top logo (still inside top 14%)
        c.setFont("Helvetica", 9)
        c.drawString(40, 435, "INVITRO Lab Report Header")
        c.setFont("Helvetica", 11)
        c.drawString(40, 260, f"Unique body line for laboratory page {p} content.")
        if p == 2:
            # Unique body figure on page 2 MUST be preserved!
            c.drawInlineImage(content_fig, 120, 140, width=100, height=80)
        c.setFont("Helvetica", 9)
        c.drawString(40, 20, f"Page {p} of 4")
        c.showPage()
    c.save()

    doc = await parse_document(buf.getvalue(), "banners.pdf")
    assert "INVITRO Lab Report Header" not in doc.markdown
    assert "Page 1 of 4" not in doc.markdown
    # Repeating banner stripped across 4/4 pages; only unique page-2 figure survives
    assert len(doc.images) == 1
    assert doc.images[0].page == 2
    assert "<!-- page:2 -->" in doc.markdown


async def test_pdf_toc_leaders_and_mixed_bold_line_guard() -> None:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(500, 450))
    c.setFont("Helvetica", 11)
    c.drawString(40, 390, "1 Introduction . . . . . . . . . . . . . . . 1")
    c.drawString(40, 376, "2 Architecture . . . . . . . . . . . . . . . 3")
    c.drawString(40, 362, "3 Deployment . . . . . . . . . . . . . . . . 7")
    # Mixed bold question + regular answer on same line (~70% bold) must NOT become a heading
    t = c.beginText(40, 320)
    t.setFont("Helvetica-Bold", 11)
    t.textOut("What happens with four consumers? ")
    t.setFont("Helvetica", 11)
    t.textOut("One stays idle-")
    c.drawText(t)
    c.drawString(40, 306, "waiting for rebalance.")
    # Tightly spaced words must stay separated under x_tolerance=2
    c.drawString(40, 270, "Normal body text with standard spaces between words.")
    c.save()

    doc = await parse_document(buf.getvalue(), "toc_and_bold.pdf")
    assert "1 Introduction . . . . . . . . . . . . . . . 1\n\n2 Architecture" in doc.markdown
    assert "### What happens" not in doc.markdown
    assert "What happens with four consumers?" in doc.markdown
    assert "idlewaiting" in doc.markdown
    assert "standard spaces between words." in doc.markdown


def test_pdf_foreign_bitmap_not_closed() -> None:
    from unittest.mock import MagicMock

    from app.services.documents.pdf import _close_owned_bitmap

    foreign = MagicMock()
    foreign._is_foreign = True
    _close_owned_bitmap(foreign)
    foreign.close.assert_not_called()

    owned = MagicMock()
    owned._is_foreign = False
    _close_owned_bitmap(owned)
    owned.close.assert_called_once()


async def test_pdf_diagonal_watermark_filtered() -> None:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(500, 600))
    c.setFont("Helvetica", 12)
    c.drawString(50, 500, "Clean horizontal document paragraph with enough text.")
    # 45-degree rotated oversized watermark chars (same geometry as Word watermarks)
    c.saveState()
    c.translate(200, 300)
    c.rotate(45)
    c.setFont("Helvetica-Bold", 72)
    c.drawString(0, 0, "DRAFT")
    c.restoreState()
    c.save()

    doc = await parse_document(buf.getvalue(), "watermark.pdf")
    assert "Clean horizontal document paragraph" in doc.markdown
    assert "# D" not in doc.markdown
    assert "DRAFT" not in doc.markdown


def test_pdf_pua_symbols_hyphen_indent_heading_cap_and_biblio() -> None:
    from app.services.documents.pdf import (
        _build_pdf_line,
        _group_column_lines,
        _PdfLine,
    )

    raw_line = {
        "top": 10.0,
        "bottom": 22.0,
        "x0": 40.0,
        "x1": 240.0,
        "text": "\uf02d Item \uf0ae \uf0e5 x",
        "chars": [
            {"text": "\uf02d", "fontname": "SymbolMT", "size": 10, "width": 5},
            {"text": "\uf0ae", "fontname": "Symbol", "size": 10, "width": 6},
            {"text": "\uf0e5", "fontname": "SymbolMT", "size": 10, "width": 8},
        ],
    }
    line = _build_pdf_line(raw_line)
    assert line is not None
    assert line.text == "- Item → ∑ x"

    def mk(top: float, x0: float, x1: float, text: str, size: float = 10.0) -> _PdfLine:
        return _PdfLine(top, top + size, x0, x1, text, size, False, 0.0, False, len(text), 5.0)

    # Indented continuation after hyphenated line stays joined in one paragraph
    hyphen_lines = [
        mk(10, 40, 480, "Это пример длинной строки, где есть рабо-"),
        mk(24, 68, 300, "та продолжается с отступом."),
        mk(38, 40, 480, "Следующая обычная строка абзаца."),
    ]
    blocks = _group_column_lines(hyphen_lines, 10.0, set())
    assert any("работа продолжается" in b.text for b in blocks)

    # Heading merge capped at 200 chars and stops after comma/semicolon/colon
    long_h = "SELECT column_name " * 6
    heading_lines = [
        mk(10, 40, 450, long_h.strip(), size=16.0),
        mk(30, 40, 450, long_h.strip(), size=16.0),
    ]
    h_blocks = _group_column_lines(heading_lines, 10.0, set())
    assert len(h_blocks) == 2

    colon_h = [
        mk(10, 40, 300, "Заголовок с двоеточием:", size=16.0),
        mk(30, 40, 300, "Вторая строка", size=16.0),
    ]
    c_blocks = _group_column_lines(colon_h, 10.0, set())
    assert len(c_blocks) == 2

    # [4] bibliography entries separated as distinct list items
    bib_lines = [
        mk(10, 40, 450, "[4] Грабер, М. SQL для простых смертных."),
        mk(24, 40, 450, "[5] Дейт, К. Введение в системы баз данных."),
    ]
    b_blocks = _group_column_lines(bib_lines, 10.0, set())
    assert [b.kind for b in b_blocks] == ["list", "list"]
    assert b_blocks[0].text.startswith("[4] ")
    assert b_blocks[1].text.startswith("[5] ")


async def test_pdf_p0_p1_fixes() -> None:
    from unittest.mock import MagicMock

    from app.services.documents.pdf import (
        _clean_pdf_text,
        _collect_page_images,
        _extract_tables,
        _ImageStore,
        _TriagePage,
        parse_pdf_sync,
    )

    # NUL byte stripped
    assert "\x00" not in _clean_pdf_text("ab\x00cd")

    # Triage unexpected exception wrapped as DocumentCorruptError
    with patch("app.services.documents.pdf._triage_pdf_document", side_effect=RuntimeError("boom")):
        with pytest.raises(DocumentCorruptError):
            parse_pdf_sync(_make_blank_pdf(1), limits=ParseLimits())

    # Oversized image skipped BEFORE _extract_bitmap_pil
    fake_obj = MagicMock()
    fake_obj.type = 3  # FPDF_PAGEOBJ_IMAGE
    fake_obj.get_px_size.return_value = (9000, 9000)
    fake_page = MagicMock()
    fake_page.get_size.return_value = (600.0, 800.0)
    fake_page.get_objects.return_value = [fake_obj]
    store = _ImageStore()
    with patch("app.services.documents.pdf._extract_bitmap_pil") as mock_extract:
        _collect_page_images(fake_page, _TriagePage(1, "digital", 100, 0.1), ParseLimits(), store)
        mock_extract.assert_not_called()

    # _ImageStore buffer cap enforces max_images * 3
    fake_small = MagicMock()
    fake_small.type = 3
    fake_small.get_px_size.return_value = (80, 80)
    fake_small.get_bounds.return_value = (10, 10, 90, 90)
    fake_page_many = MagicMock()
    fake_page_many.get_size.return_value = (600.0, 800.0)
    fake_page_many.get_objects.return_value = [fake_small] * 10
    capped_store = _ImageStore()
    counter = {"n": 0}

    def distinct_img(_obj):
        counter["n"] += 1
        return Image.new("RGB", (80, 80), (counter["n"] * 20 % 255, 10, 10))

    with patch("app.services.documents.pdf._extract_bitmap_pil", side_effect=distinct_img):
        _collect_page_images(
            fake_page_many,
            _TriagePage(1, "digital", 100, 0.1),
            ParseLimits(max_images=2),
            capped_store,
        )
    assert len(capped_store.blobs) == 6  # max_images * 3

    # Vector CAD page (>5000 lines+rects) skips find_tables()
    cad_page = MagicMock()
    cad_page.lines = [{}] * 3000
    cad_page.rects = [{}] * 2001
    blocks, bboxes = _extract_tables(cad_page)
    assert blocks == [] and bboxes == []
    cad_page.find_tables.assert_not_called()

    # 90-degree rotated text preserved while 45-degree watermark stripped
    buf_rot = io.BytesIO()
    c = canvas.Canvas(buf_rot, pagesize=(500, 600))
    c.setFont("Helvetica", 12)
    c.drawString(50, 500, "Horizontal body text with enough length.")
    c.saveState()
    c.translate(30, 200)
    c.rotate(90)
    c.setFont("Helvetica", 11)
    c.drawString(0, 0, "VERTICAL_LABEL")
    c.restoreState()
    c.saveState()
    c.translate(200, 300)
    c.rotate(45)
    c.setFont("Helvetica-Bold", 72)
    c.drawString(0, 0, "DIAG_WM")
    c.restoreState()
    c.save()
    rot_doc = await parse_document(buf_rot.getvalue(), "rotated.pdf")
    assert "VERTICAL_LABEL" in rot_doc.markdown or "LEBAL_LACITREV" in rot_doc.markdown
    assert "DIAG_WM" not in rot_doc.markdown

    # 2-column detection survives full-width running footer
    buf_2col = io.BytesIO()
    c2 = canvas.Canvas(buf_2col, pagesize=(600, 500))
    c2.setFont("Helvetica", 10)
    for idx in range(4):
        c2.drawString(40, 420 - idx * 20, f"LEFT_{idx + 1} column content")
        c2.drawString(340, 420 - idx * 20, f"RIGHT_{idx + 1} column content")
    c2.drawString(120, 20, "Full width running footer spanning across the middle of the page")
    c2.save()
    doc_2col = await parse_document(buf_2col.getvalue(), "two_col_footer.pdf")
    assert doc_2col.markdown.index("LEFT_4") < doc_2col.markdown.index("RIGHT_1")


def test_pdf_render_huge_mediabox_respects_max_side() -> None:
    from unittest.mock import MagicMock

    from app.services.documents.pdf_images import _RENDER_MAX_SIDE, _render_page_image

    fake_page = MagicMock()
    fake_page.get_size.return_value = (100_000.0, 100_000.0)
    fake_bmp = MagicMock()
    fake_bmp.to_pil.return_value = Image.new("RGB", (64, 64), (255, 255, 255))
    fake_page.render.return_value = fake_bmp

    res = _render_page_image(fake_page, 1, alt="Huge", limits=ParseLimits())
    assert res is not None
    actual_scale = fake_page.render.call_args.kwargs["scale"]
    assert 100_000.0 * actual_scale <= _RENDER_MAX_SIDE + 1e-6

    # Degenerate ultra-thin huge page skips gracefully instead of rendering 0px
    thin_page = MagicMock()
    thin_page.get_size.return_value = (100_000.0, 10.0)
    assert _render_page_image(thin_page, 2, alt="Thin", limits=ParseLimits()) is None
    thin_page.render.assert_not_called()
