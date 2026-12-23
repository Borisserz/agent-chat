"""Unit tests for PPTX extraction: reading order, lists, tables, charts, images, notes, and renders."""

from __future__ import annotations

import io
import zipfile
from typing import Any

import pytest
from lxml import etree
from PIL import Image
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.util import Inches

from app.services.documents import parse_document
from app.services.documents.types import (
    EmptyDocumentError,
    LibreOfficeNotFoundError,
    ParseLimits,
    TooManyPagesError,
)


def _png_bytes(size: tuple[int, int] = (48, 32), color: tuple[int, int, int] = (30, 120, 220)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _save_prs(prs: Presentation) -> bytes:
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def _make_fake_pdf_bytes(num_pages: int = 2) -> bytes:
    """Build a minimal valid multi-page PDF using Pillow so pypdfium2 can render real pages."""
    pages = [
        Image.new("RGB", (320, 180), (40 + i * 50, 100, 200))
        for i in range(max(num_pages, 1))
    ]
    buf = io.BytesIO()
    pages[0].save(buf, format="PDF", save_all=True, append_images=pages[1:])
    for img in pages:
        img.close()
    return buf.getvalue()


def _inject_zip_entries(pptx_bytes: bytes, updates: dict[str, bytes]) -> bytes:
    in_buf = io.BytesIO(pptx_bytes)
    out_buf = io.BytesIO()
    with zipfile.ZipFile(in_buf, "r") as zin, zipfile.ZipFile(out_buf, "w", zipfile.ZIP_DEFLATED) as zout:
        written: set[str] = set()
        for info in zin.infolist():
            if info.filename in updates:
                zout.writestr(info.filename, updates[info.filename])
                written.add(info.filename)
            else:
                zout.writestr(info, zin.read(info.filename))
        for name, raw in updates.items():
            if name not in written:
                zout.writestr(name, raw)
    return out_buf.getvalue()


async def test_pptx_slides_reading_order_formatting_lists_links_groups_and_notes() -> None:
    prs = Presentation()
    prs.core_properties.title = "Quarterly Deck"
    prs.core_properties.author = "Alice"

    # Slide 1: title, nested bullets, bold/italic/hyperlink, speaker notes
    s1 = prs.slides.add_slide(prs.slide_layouts[1])
    s1.shapes.title.text = "Executive Summary"
    tf = s1.placeholders[1].text_frame
    tf.clear()
    p0 = tf.paragraphs[0]
    r0 = p0.add_run()
    r0.text = "Key "
    r1 = p0.add_run()
    r1.text = "growth"
    r1.font.bold = True
    r2 = p0.add_run()
    r2.text = " and "
    r3 = p0.add_run()
    r3.text = "focus"
    r3.font.italic = True

    p1 = tf.add_paragraph()
    p1.level = 1
    r_sub = p1.add_run()
    r_sub.text = "Portal"
    r_sub.hyperlink.address = "https://example.com/docs"

    # Numbered bullet item via explicit <a:buAutoNum>
    p2 = tf.add_paragraph()
    p2.text = "Numbered step"
    ppr = p2._p.get_or_add_pPr()
    etree.SubElement(
        ppr,
        "{http://schemas.openxmlformats.org/drawingml/2006/main}buAutoNum",
        type="arabicPeriod",
    )

    s1.notes_slide.notes_text_frame.text = "Mention Q4 pipeline\nKeep under 2 minutes"

    # Slide 2: reading order (add bottom shape BEFORE top-left and top-right with tiny Y jitter)
    s2 = prs.slides.add_slide(prs.slide_layouts[6])
    tb_bottom = s2.shapes.add_textbox(Inches(1.0), Inches(4.0), Inches(4.0), Inches(0.8))
    tb_bottom.text_frame.text = "THIRD_BOTTOM"
    tb_top_right = s2.shapes.add_textbox(Inches(5.0), Inches(1.05), Inches(3.0), Inches(0.8))
    tb_top_right.text_frame.text = "SECOND_TOP_RIGHT"
    tb_top_left = s2.shapes.add_textbox(Inches(1.0), Inches(1.0), Inches(3.0), Inches(0.8))
    tb_top_left.text_frame.text = "FIRST_TOP_LEFT"

    # GroupShape with nested text
    grp = s2.shapes.add_group_shape()
    gtb = grp.shapes.add_textbox(Inches(1.0), Inches(5.5), Inches(3.0), Inches(0.5))
    gtb.text_frame.text = "INSIDE_GROUP"

    doc = await parse_document(_save_prs(prs), "deck.pptx")

    assert doc.format == "pptx"
    assert doc.page_count == 2
    assert len(doc.pages) == 2
    assert doc.pages[0].page_number == 1
    assert doc.pages[0].status == "ok"
    assert doc.metadata.get("title") == "Quarterly Deck"
    assert doc.metadata.get("author") == "Alice"

    assert "## Slide 1: Executive Summary" in doc.markdown
    assert "- Key **growth** and *focus*" in doc.markdown
    assert "  - [Portal](https://example.com/docs)" in doc.markdown
    assert "1. Numbered step" in doc.markdown
    assert "> Notes: Mention Q4 pipeline\n> Keep under 2 minutes" in doc.markdown
    assert "\n\n---\n\n" in doc.markdown
    assert "## Slide 2" in doc.markdown

    s2_md = doc.pages[1].markdown
    assert s2_md.index("FIRST_TOP_LEFT") < s2_md.index("SECOND_TOP_RIGHT") < s2_md.index("THIRD_BOTTOM")
    assert "INSIDE_GROUP" in s2_md


async def test_pptx_hidden_slides_skipped_with_warning() -> None:
    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[1])
    s1.shapes.title.text = "Visible One"

    s2 = prs.slides.add_slide(prs.slide_layouts[1])
    s2.shapes.title.text = "Secret Hidden Slide"
    s2._element.set("show", "0")

    s3 = prs.slides.add_slide(prs.slide_layouts[1])
    s3.shapes.title.text = "Visible Three"

    doc = await parse_document(_save_prs(prs), "hidden.pptx")
    assert "Visible One" in doc.markdown
    assert "Visible Three" in doc.markdown
    assert "Secret Hidden Slide" not in doc.markdown
    assert [p.page_number for p in doc.pages] == [1, 3]
    hidden_warnings = [w for w in doc.warnings if w.code == "hidden_slides"]
    assert len(hidden_warnings) == 1
    assert hidden_warnings[0].pages == (2,)


async def test_pptx_tables_with_horizontal_and_vertical_merges() -> None:
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[6])
    tbl = s.shapes.add_table(5, 3, Inches(0.5), Inches(0.5), Inches(8), Inches(3.5)).table
    tbl.cell(0, 0).text = "Region"
    tbl.cell(0, 0).merge(tbl.cell(1, 0))
    tbl.cell(0, 1).text = "Financials"
    tbl.cell(0, 1).merge(tbl.cell(0, 2))
    tbl.cell(1, 1).text = "Metric"
    tbl.cell(1, 2).text = "Value"
    tbl.cell(2, 0).text = "EMEA"
    tbl.cell(2, 0).merge(tbl.cell(3, 0))
    tbl.cell(2, 1).text = "Revenue"
    tbl.cell(2, 2).text = "100"
    tbl.cell(3, 1).text = "Margin"
    tbl.cell(3, 2).text = "25%"
    tbl.cell(4, 0).text = "APAC"
    tbl.cell(4, 1).text = "Revenue"
    tbl.cell(4, 2).text = "80"

    doc = await parse_document(_save_prs(prs), "tables.pptx")
    assert "| Region | Financials / Metric | Financials / Value |" in doc.markdown
    assert "| EMEA | Revenue | 100 |" in doc.markdown
    assert "| EMEA | Margin | 25% |" in doc.markdown
    assert "| APAC | Revenue | 80 |" in doc.markdown


async def test_pptx_native_chart_and_truncation_warning() -> None:
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = "Sales Chart"

    chart_data = CategoryChartData()
    chart_data.categories = ["Q1", "Q2", "Q3", "Q4"]
    chart_data.add_series("Revenue", (10, 20, 30, 40))
    chart_data.add_series("Profit", (3, 7, 11, 15))
    chart_shape = s.shapes.add_chart(
        XL_CHART_TYPE.COLUMN_CLUSTERED,
        Inches(1),
        Inches(1.5),
        Inches(6),
        Inches(4),
        chart_data,
    )
    chart_shape.chart.has_title = True
    chart_shape.chart.chart_title.text_frame.text = "2025 Performance"

    raw = _save_prs(prs)
    doc = await parse_document(raw, "chart.pptx")
    assert "**Chart: 2025 Performance (bar)**" in doc.markdown
    assert "| Category | Revenue | Profit |" in doc.markdown
    assert "| Q4 | 40 | 15 |" in doc.markdown
    assert not any(w.code == "chart_truncated" for w in doc.warnings)

    # Trigger chart_truncated warning with tight limits
    doc_trunc = await parse_document(
        raw,
        "chart.pptx",
        limits=ParseLimits(max_chart_series=1, max_chart_points=2),
    )
    trunc_warnings = [w for w in doc_trunc.warnings if w.code == "chart_truncated"]
    assert len(trunc_warnings) == 1
    assert trunc_warnings[0].pages == (1,)
    assert "| Q1 | 10 |" in doc_trunc.markdown
    assert "Q3" not in doc_trunc.markdown

    # Strip cached XML values so chart parser resolves directly from embedded ppt/embeddings/*.xlsx
    with zipfile.ZipFile(io.BytesIO(raw), "r") as zin:
        chart_root = etree.fromstring(zin.read("ppt/charts/chart1.xml"))
    ns = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    for cache_tag in ("c:strCache", "c:numCache"):
        for el in chart_root.findall(f".//{cache_tag}", ns):
            el.getparent().remove(el)
    no_cache_pptx = _inject_zip_entries(
        raw,
        {"ppt/charts/chart1.xml": etree.tostring(chart_root, xml_declaration=True, encoding="UTF-8")},
    )
    doc_xlsx = await parse_document(no_cache_pptx, "chart_no_cache.pptx")
    assert "| Category | Revenue | Profit |" in doc_xlsx.markdown
    assert "| Q4 | 40 | 15 |" in doc_xlsx.markdown


async def test_pptx_embedded_images_dedup_placeholder_and_limit() -> None:
    logo = _png_bytes((32, 32), (200, 10, 10))
    photo_a = _png_bytes((64, 48), (10, 200, 10))
    photo_b = _png_bytes((64, 48), (10, 10, 200))

    prs = Presentation()
    # Slide 1: logo + picture placeholder
    s1 = prs.slides.add_slide(prs.slide_layouts[8])
    s1.shapes.title.text = "Images One"
    s1.shapes.add_picture(io.BytesIO(logo), Inches(0.2), Inches(0.2), Inches(0.5), Inches(0.5))
    s1.placeholders[1].insert_picture(io.BytesIO(photo_a))

    # Slide 2: same logo (must be deduplicated!) + new unique photo
    s2 = prs.slides.add_slide(prs.slide_layouts[6])
    s2.shapes.add_picture(io.BytesIO(logo), Inches(0.2), Inches(0.2), Inches(0.5), Inches(0.5))
    s2.shapes.add_picture(io.BytesIO(photo_b), Inches(1.0), Inches(1.0), Inches(2.0), Inches(1.5))

    raw = _save_prs(prs)
    doc = await parse_document(raw, "images.pptx")
    # Logo extracted once + photo_a + photo_b = 3 unique images (not 4)
    assert len(doc.images) == 3
    assert all(img.role == "embedded" for img in doc.images)
    assert [img.page for img in doc.images] == [1, 1, 2]
    assert "doc-image://img-1" in doc.pages[0].markdown
    assert "doc-image://img-2" in doc.pages[0].markdown
    assert "doc-image://img-3" in doc.pages[1].markdown
    # Slide 2 links back to the deduplicated img-1 blob instead of dropping the image reference.
    assert "doc-image://img-1" in doc.pages[1].markdown

    # Cap max_images=2 -> triggers images_limit_reached
    doc_capped = await parse_document(raw, "images.pptx", limits=ParseLimits(max_images=2))
    assert len(doc_capped.images) == 2
    assert any(w.code == "images_limit_reached" for w in doc_capped.warnings)


async def test_pptx_selective_render_for_diagram_smartart_and_unparsed_chart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    prs = Presentation()
    # Slide 1: plain text slide (NOT problematic -> should NOT be rendered)
    s1 = prs.slides.add_slide(prs.slide_layouts[1])
    s1.shapes.title.text = "Plain Text Slide"
    s1.placeholders[1].text = "Just normal bullet points"

    # Slide 2: flowchart/diagram slide with shapes + connector (problematic -> render!)
    s2 = prs.slides.add_slide(prs.slide_layouts[6])
    b1 = s2.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1), Inches(1), Inches(2), Inches(1))
    b1.text = "Ingest"
    b2 = s2.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(4), Inches(1), Inches(2), Inches(1))
    b2.text = "Parse"
    b3 = s2.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(7), Inches(1), Inches(2), Inches(1))
    b3.text = "Index"
    s2.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(3), Inches(1.5), Inches(4), Inches(1.5))

    # Slide 3: chart that we corrupt into unsupported surfaceChart (problematic + chart_unparsed)
    s3 = prs.slides.add_slide(prs.slide_layouts[5])
    s3.shapes.title.text = "Broken Chart Slide"
    cd = CategoryChartData()
    cd.categories = ["A"]
    cd.add_series("S", (1,))
    s3.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(1.5), Inches(5), Inches(3), cd)

    base_bytes = _save_prs(prs)
    # Replace chart1.xml with unsupported surfaceChart
    bad_chart_xml = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        b"<c:chart><c:plotArea><c:surfaceChart/></c:plotArea></c:chart>"
        b"</c:chartSpace>"
    )
    patched = _inject_zip_entries(base_bytes, {"ppt/charts/chart1.xml": bad_chart_xml})

    called: list[str] = []

    async def fake_convert_pptx_to_pdf(
        data: bytes, *, filename: str, limits: ParseLimits
    ) -> bytes:
        called.append(filename)
        return _make_fake_pdf_bytes(num_pages=3)

    monkeypatch.setattr(
        "app.services.documents.convert_doc.convert_pptx_to_pdf_bytes",
        fake_convert_pptx_to_pdf,
    )

    doc = await parse_document(patched, "visuals.pptx")
    # LibreOffice conversion called ONCE for the whole presentation
    assert called == ["visuals.pptx"]
    # Only slides 2 and 3 should have slide_render images (NOT slide 1)
    render_imgs = [img for img in doc.images if img.role == "slide_render"]
    assert [img.page for img in render_imgs] == [2, 3]
    assert render_imgs[0].alt == "Слайд 2 (визуал)"
    assert render_imgs[1].alt == "Слайд 3 (визуал)"
    assert f"![Слайд 2 (визуал)](doc-image://{render_imgs[0].id})" in doc.pages[1].markdown
    assert f"![Слайд 3 (визуал)](doc-image://{render_imgs[1].id})" in doc.pages[2].markdown
    assert "doc-image://" not in doc.pages[0].markdown
    assert any(w.code == "chart_unparsed" and w.pages == (3,) for w in doc.warnings)


async def test_pptx_smartart_extraction_and_libreoffice_unavailable_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[5])
    s1.shapes.title.text = "Process Diagram"
    raw = _save_prs(prs)

    # Inject a SmartArt graphicFrame into slide1.xml + rels + ppt/diagrams/data1.xml
    with zipfile.ZipFile(io.BytesIO(raw), "r") as zin:
        slide_xml = zin.read("ppt/slides/slide1.xml").decode("utf-8")
        rels_xml = zin.read("ppt/slides/_rels/slide1.xml.rels").decode("utf-8")

    smartart_frame = (
        '<p:graphicFrame xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram">'
        '<p:nvGraphicFramePr><p:cNvPr id="99" name="Diagram 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
        '<p:xfrm><a:off x="914400" y="1828800"/><a:ext cx="4572000" cy="2743200"/></p:xfrm>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">'
        '<dgm:relIds r:dm="rIdSmartArt1"/>'
        "</a:graphicData></a:graphic></p:graphicFrame>"
    )
    slide_xml = slide_xml.replace("</p:spTree>", f"{smartart_frame}</p:spTree>")
    rels_xml = rels_xml.replace(
        "</Relationships>",
        '<Relationship Id="rIdSmartArt1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" '
        'Target="../diagrams/data1.xml"/></Relationships>',
    )
    data1_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        "<dgm:ptLst>"
        '<dgm:pt modelId="1" type="node"><dgm:t><a:p><a:r><a:t>Step Alpha</a:t></a:r></a:p></dgm:t></dgm:pt>'
        '<dgm:pt modelId="2" type="node"><dgm:t><a:p><a:r><a:t>Step Beta</a:t></a:r></a:p></dgm:t></dgm:pt>'
        "</dgm:ptLst></dgm:dataModel>"
    ).encode("utf-8")

    patched = _inject_zip_entries(
        raw,
        {
            "ppt/slides/slide1.xml": slide_xml.encode("utf-8"),
            "ppt/slides/_rels/slide1.xml.rels": rels_xml.encode("utf-8"),
            "ppt/diagrams/data1.xml": data1_xml,
        },
    )

    async def fake_missing_lo(*args: Any, **kwargs: Any) -> bytes:
        raise LibreOfficeNotFoundError("soffice not installed")

    monkeypatch.setattr(
        "app.services.documents.convert_doc.convert_pptx_to_pdf_bytes",
        fake_missing_lo,
    )

    # Must NOT fail when LibreOffice is missing; should still return title + SmartArt text + warning
    doc = await parse_document(patched, "smartart.pptx")
    assert "## Slide 1: Process Diagram" in doc.markdown
    assert "- Step Alpha" in doc.markdown
    assert "- Step Beta" in doc.markdown
    unavail = [w for w in doc.warnings if w.code == "slide_render_unavailable"]
    assert len(unavail) == 1
    assert unavail[0].pages == (1,)


async def test_pptx_limits_max_pages_truncation_and_empty_error() -> None:
    # Too many slides
    prs_many = Presentation()
    for i in range(4):
        s = prs_many.slides.add_slide(prs_many.slide_layouts[1])
        s.shapes.title.text = f"Slide {i + 1}"
    with pytest.raises(TooManyPagesError):
        await parse_document(_save_prs(prs_many), "many.pptx", limits=ParseLimits(max_pages=2))

    # Truncated markdown
    doc_trunc = await parse_document(
        _save_prs(prs_many),
        "many.pptx",
        limits=ParseLimits(max_parsed_chars=40),
    )
    assert len(doc_trunc.markdown) == 40
    assert any(w.code == "content_truncated" for w in doc_trunc.warnings)

    # Empty presentation (blank slide with zero text/images)
    prs_empty = Presentation()
    prs_empty.slides.add_slide(prs_empty.slide_layouts[6])
    with pytest.raises(EmptyDocumentError):
        await parse_document(_save_prs(prs_empty), "empty.pptx")


async def test_pptx_master_images_skipped_unsafe_links_stripped_and_hidden_slide_render_mapping(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    master_logo = _png_bytes((40, 40), (150, 150, 150))
    slide_photo = _png_bytes((50, 40), (20, 180, 90))

    prs = Presentation()

    # Slide 1: visible, unsafe javascript link stripped to plain text, slide-level photo extracted
    s1 = prs.slides.add_slide(prs.slide_layouts[6])
    tb = s1.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1))
    run = tb.text_frame.paragraphs[0].add_run()
    run.text = "Danger"
    run.hyperlink.address = "javascript:alert(1)"
    s1.shapes.add_picture(io.BytesIO(slide_photo), Inches(1), Inches(2), Inches(2), Inches(1.5))

    # Slide 2: hidden
    s2 = prs.slides.add_slide(prs.slide_layouts[1])
    s2.shapes.title.text = "Hidden"
    s2._element.set("show", "0")

    # Slide 3: visible diagram (visible_index=1 in a 2-page LibreOffice PDF that skips hidden slides)
    s3 = prs.slides.add_slide(prs.slide_layouts[6])
    for i, label in enumerate(("A", "B", "C")):
        shp = s3.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1 + i * 2), Inches(1), Inches(1.5), Inches(1))
        shp.text = label

    raw = _save_prs(prs)
    # Inject a slide master image into ppt/media/master_logo.png & slideMaster1.xml.rels — must NOT be extracted
    with zipfile.ZipFile(io.BytesIO(raw), "r") as zin:
        master_rels = zin.read("ppt/slideMasters/_rels/slideMaster1.xml.rels").decode("utf-8")
    master_rels = master_rels.replace(
        "</Relationships>",
        '<Relationship Id="rIdMasterLogo" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
        'Target="../media/master_logo.png"/></Relationships>',
    )
    patched = _inject_zip_entries(
        raw,
        {
            "ppt/media/master_logo.png": master_logo,
            "ppt/slideMasters/_rels/slideMaster1.xml.rels": master_rels.encode("utf-8"),
        },
    )

    async def fake_convert_visible_only(
        data: bytes, *, filename: str, limits: ParseLimits
    ) -> bytes:
        # LibreOffice omits hidden slide 2 -> 2-page PDF for slides 1 and 3
        return _make_fake_pdf_bytes(num_pages=2)

    monkeypatch.setattr(
        "app.services.documents.convert_doc.convert_pptx_to_pdf_bytes",
        fake_convert_visible_only,
    )

    doc = await parse_document(patched, "master_and_hidden.pptx")
    # Master image skipped; only slide 1 embedded photo + slide 3 visual render extracted
    embedded = [img for img in doc.images if img.role == "embedded"]
    renders = [img for img in doc.images if img.role == "slide_render"]
    assert len(embedded) == 1
    assert embedded[0].data == slide_photo
    assert len(renders) == 1
    assert renders[0].page == 3
    assert "javascript:" not in doc.markdown
    assert "Danger" in doc.markdown
    assert any(w.code == "hidden_slides" and w.pages == (2,) for w in doc.warnings)


async def test_pptx_minimal_unrecognized_shape_and_rich_card_slide_not_false_rendered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    prs = Presentation()
    # Slide 1: rich styled card slide (6 colored rectangles, 0 connectors, >300 chars) -> no render
    s1 = prs.slides.add_slide(prs.slide_layouts[6])
    for idx in range(6):
        card = s1.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE,
            Inches(0.5 + (idx % 3) * 3.0),
            Inches(0.8 + (idx // 3) * 2.5),
            Inches(2.6),
            Inches(2.0),
        )
        card.text = (
            f"Metric Card {idx + 1}: Revenue grew by 24% YoY across enterprise accounts "
            f"with strong net retention."
        )

    raw = _save_prs(prs)
    # Inject a minimal <p:sp> with no txBox, no prstGeom, no p:ph (python-pptx shape_type raises NotImplementedError)
    with zipfile.ZipFile(io.BytesIO(raw), "r") as zin:
        slide_xml = zin.read("ppt/slides/slide1.xml").decode("utf-8")
    minimal_sp = (
        '<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<p:nvSpPr><p:cNvPr id="77" name="Minimal"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        "<p:spPr/>"
        "<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Lab 3 - Server classes</a:t></a:r></a:p></p:txBody>"
        "</p:sp>"
    )
    patched = _inject_zip_entries(
        raw, {"ppt/slides/slide1.xml": slide_xml.replace("</p:spTree>", f"{minimal_sp}</p:spTree>").encode("utf-8")}
    )

    called: list[str] = []

    async def fail_if_called(*args: Any, **kwargs: Any) -> bytes:
        called.append("called")
        return _make_fake_pdf_bytes(num_pages=1)

    monkeypatch.setattr(
        "app.services.documents.convert_doc.convert_pptx_to_pdf_bytes",
        fail_if_called,
    )

    doc = await parse_document(patched, "cards_and_minimal.pptx")
    assert "Lab 3 - Server classes" in doc.markdown
    assert "Metric Card 6" in doc.markdown
    assert called == []
    assert doc.images == ()


async def test_pptx_external_rel_skips_render_huge_mediabox_and_zipbomb_prop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import MagicMock

    from app.services.documents.pptx_render import (
        SlideRenderCandidate,
        render_pdf_slides_sync,
        render_problematic_slides,
    )
    from app.services.documents.types import ZipBombError

    prs = Presentation()
    prs.slides.add_slide(prs.slide_layouts[6])
    raw = _save_prs(prs)
    ext_rels = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rExt" '
        b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
        b'Target="http://169.254.169.254/latest/meta-data/" TargetMode="External"/>'
        b"</Relationships>"
    )
    pptx_with_ext = _inject_zip_entries(raw, {"ppt/slides/_rels/slide1.xml.rels": ext_rels})

    called: list[str] = []

    async def fail_if_called(*args: Any, **kwargs: Any) -> bytes:
        called.append("called")
        return _make_fake_pdf_bytes(num_pages=1)

    monkeypatch.setattr(
        "app.services.documents.convert_doc.convert_pptx_to_pdf_bytes",
        fail_if_called,
    )
    warnings: list[Any] = []
    rendered, limit_hit = await render_problematic_slides(
        pptx_with_ext,
        [SlideRenderCandidate(1, 0, "diagram")],
        filename="ext.pptx",
        total_slides=1,
        visible_slides=1,
        limits=ParseLimits(),
        existing_image_count=0,
        warnings=warnings,
    )
    assert rendered == {} and limit_hit is False
    assert called == []
    assert any(w.code == "slide_render_unavailable" for w in warnings)

    # ZipBombError during pre-render scan must propagate instead of being swallowed
    monkeypatch.setattr(
        "app.services.documents.pptx_render.has_external_non_hyperlink_rels",
        MagicMock(side_effect=ZipBombError("bomb")),
    )
    with pytest.raises(ZipBombError):
        await render_problematic_slides(
            raw,
            [SlideRenderCandidate(1, 0, "diagram")],
            filename="bomb.pptx",
            total_slides=1,
            visible_slides=1,
            limits=ParseLimits(),
            existing_image_count=0,
            warnings=[],
        )

    # Huge MediaBox slide must be clamped to _MAX_RENDER_SIDE (no 0.5 floor override)
    rendered_huge, _ = render_pdf_slides_sync(
        _make_fake_pdf_bytes(num_pages=1),
        [SlideRenderCandidate(1, 0, "diagram")],
        total_slides=1,
        visible_slides=1,
        limits=ParseLimits(),
        existing_image_count=0,
    )
    assert 1 in rendered_huge
    fake_page = MagicMock()
    fake_page.get_size.return_value = (100_000.0, 100_000.0)
    fake_bmp = MagicMock()
    fake_bmp.to_pil.return_value = Image.new("RGB", (64, 64), (255, 255, 255))
    fake_page.render.return_value = fake_bmp
    fake_doc = MagicMock()
    fake_doc.__len__.return_value = 1
    fake_doc.__getitem__.return_value = fake_page
    monkeypatch.setattr("app.services.documents.pptx_render.pdfium.PdfDocument", lambda _: fake_doc)
    render_pdf_slides_sync(
        b"%PDF-1.4",
        [SlideRenderCandidate(1, 0, "diagram")],
        total_slides=1,
        visible_slides=1,
        limits=ParseLimits(),
        existing_image_count=0,
    )
    actual_scale = fake_page.render.call_args.kwargs["scale"]
    assert 100_000.0 * actual_scale <= 1600.0 + 1e-6


