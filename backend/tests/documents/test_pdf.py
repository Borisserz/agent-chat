"""Tests for born-digital PDF extraction, triage, table dedup, image extraction, and error handling."""

from __future__ import annotations

import io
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
    with pytest.raises(ScannedPdfError) as exc_info:
        await parse_document(_make_scanned_pdf(2), "scan.pdf")
    assert exc_info.value.code == "scanned_pdf"

    mixed = await parse_document(_make_mixed_pdf(), "mixed.pdf")
    assert "Digital page one" in mixed.markdown
    assert any(w.code == "partial_scan" and w.pages == (2,) for w in mixed.warnings)
    assert [p.status for p in mixed.pages] == ["ok", "skipped_scan"]

    with pytest.raises(EmptyDocumentError):
        await parse_document(_make_blank_pdf(1), "blank.pdf")

    with pytest.raises(TooManyPagesError):
        await parse_document(_make_blank_pdf(5), "many.pdf", limits=ParseLimits(max_pages=3))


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
