"""Tests for pure-lxml DOCX extraction including images, tables, OMML, links, and security."""

from __future__ import annotations

import io
import zipfile

import docx
import pytest
from PIL import Image

from app.services.documents import parse_document
from app.services.documents.types import EmptyDocumentError, ParseLimits, ZipBombError

_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def _png_bytes(size: tuple[int, int] = (48, 32), color: tuple[int, int, int] = (40, 120, 220)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _build_rich_docx(png: bytes) -> bytes:
    d = docx.Document()
    d.add_heading("Project Overview", level=1)
    p = d.add_paragraph("Plain ")
    b = p.add_run("bold")
    b.bold = True
    p.add_run(" and ")
    i = p.add_run("italic")
    i.italic = True
    p.add_run(" text.")

    # Embedded image
    d.add_picture(io.BytesIO(png))

    # Bordered table
    tbl = d.add_table(rows=3, cols=2)
    tbl.rows[0].cells[0].text = "Metric"
    tbl.rows[0].cells[1].text = "Value"
    tbl.rows[1].cells[0].text = "Users"
    tbl.rows[1].cells[1].text = "42"
    tbl.rows[2].cells[0].text = "Latency"
    tbl.rows[2].cells[1].text = "15ms"

    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def _wrap_docx(document_xml: bytes, *, rels_xml: bytes | None = None, styles_xml: bytes | None = None, media: dict[str, bytes] | None = None) -> bytes:
    ct = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        b'<Default Extension="xml" ContentType="application/xml"/>'
        b'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        b'<Default Extension="png" ContentType="image/png"/>'
        b'<Default Extension="svg" ContentType="image/svg+xml"/>'
        b'<Override PartName="/word/document.xml" '
        b'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        b'</Types>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", ct)
        zf.writestr("word/document.xml", document_xml)
        if rels_xml:
            zf.writestr("word/_rels/document.xml.rels", rels_xml)
        if styles_xml:
            zf.writestr("word/styles.xml", styles_xml)
        if media:
            for name, content in media.items():
                zf.writestr(name, content)
    return buf.getvalue()


async def test_docx_headings_inline_table_and_embedded_image() -> None:
    png = _png_bytes((64, 48))
    data = _build_rich_docx(png)
    doc = await parse_document(data, "overview.docx")

    assert doc.format == "docx"
    assert "# Project Overview" in doc.markdown
    assert "**bold**" in doc.markdown
    assert "*italic*" in doc.markdown
    assert "| Metric | Value |" in doc.markdown
    assert "| Users | 42 |" in doc.markdown

    # Embedded PNG extracted and referenced inline
    assert len(doc.images) == 1
    img = doc.images[0]
    assert img.id == "img-1"
    assert img.mime_type == "image/png"
    assert img.width == 64
    assert img.height == 48
    assert img.data == png
    assert "](doc-image://img-1)" in doc.markdown


async def test_docx_links_omml_cyrillic_altcontent_del_vmerge_and_dedup_images() -> None:
    png = _png_bytes((20, 20))
    doc_xml = (
        f'<w:document xmlns:w="{_W}" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
        'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">'
        '<w:body>'
        '<w:p>'
        '<w:hyperlink r:id="rSafe"><w:r><w:t>Docs</w:t></w:r></w:hyperlink>'
        '<w:r><w:t> </w:t></w:r>'
        '<w:hyperlink r:id="rEvil"><w:r><w:t>Click</w:t></w:r></w:hyperlink>'
        '<w:del><w:r><w:t>DELETED</w:t></w:r></w:del>'
        '</w:p>'
        '<mc:AlternateContent>'
        '<mc:Choice Requires="wps"><w:p><w:r><w:t>CHOICE_TEXT</w:t></w:r></w:p></mc:Choice>'
        '<mc:Fallback><w:p><w:r><w:t>FALLBACK_TEXT</w:t></w:r></w:p></mc:Fallback>'
        '</mc:AlternateContent>'
        '<w:p><m:oMath><m:f><m:num><m:r><m:t>Сумма</m:t></m:r></m:num><m:den><m:r><m:t>n</m:t></m:r></m:den></m:f></m:oMath></w:p>'
        '<w:p>'
        '<w:r><w:drawing><wp:docPr id="1" name="Chart" descr="Sales chart"/><a:blip r:embed="rImg1"/></w:drawing></w:r>'
        '<w:r><w:drawing><wp:docPr id="2" name="Chart Copy"/><a:blip r:embed="rImg1"/></w:drawing></w:r>'
        '<w:r><w:drawing><wp:docPr id="3" name="Evil SVG"/><a:blip r:embed="rSvg"/></w:drawing></w:r>'
        '</w:p>'
        # vMerge continue on row 0 must not crash
        '<w:tbl>'
        '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>'
        '<w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>'
        '<w:tr><w:tc><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc>'
        '<w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc></w:tr>'
        '</w:tbl>'
        '</w:body></w:document>'
    ).encode("utf-8")

    rels_xml = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rSafe" Target="https://example.com" TargetMode="External"/>'
        b'<Relationship Id="rEvil" Target="javascript:alert(1)" TargetMode="External"/>'
        b'<Relationship Id="rImg1" Target="media/chart.png"/>'
        b'<Relationship Id="rSvg" Target="media/evil.svg"/>'
        b'</Relationships>'
    )
    raw = _wrap_docx(
        doc_xml,
        rels_xml=rels_xml,
        media={
            "word/media/chart.png": png,
            "word/media/evil.svg": b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        },
    )
    doc = await parse_document(raw, "features.docx")

    assert "[Docs](https://example.com)" in doc.markdown
    assert "javascript:" not in doc.markdown
    assert "DELETED" not in doc.markdown
    assert "CHOICE_TEXT" in doc.markdown
    assert "FALLBACK_TEXT" not in doc.markdown
    assert r"$\frac{Сумма}{n}$" in doc.markdown
    # SVG skipped, PNG deduplicated to 1 image record referenced twice
    assert len(doc.images) == 1
    assert "![Sales chart](doc-image://img-1)" in doc.markdown
    assert "![Chart Copy](doc-image://img-1)" in doc.markdown
    assert "A1" in doc.markdown and "B2" in doc.markdown


async def test_docx_empty_and_xxe_and_truncation() -> None:
    empty_xml = (
        f'<w:document xmlns:w="{_W}"><w:body><w:p/></w:body></w:document>'
    ).encode("utf-8")
    with pytest.raises(EmptyDocumentError):
        await parse_document(_wrap_docx(empty_xml), "empty.docx")

    xxe_xml = b'<!DOCTYPE foo [<!ENTITY x "boom">]><w:document xmlns:w="' + _W.encode() + b'"/>'
    with pytest.raises(ZipBombError):
        await parse_document(_wrap_docx(xxe_xml), "xxe.docx")

    long_xml = (
        f'<w:document xmlns:w="{_W}"><w:body><w:p><w:r><w:t>{"Z" * 100}</w:t></w:r></w:p></w:body></w:document>'
    ).encode("utf-8")
    doc = await parse_document(_wrap_docx(long_xml), "long.docx", limits=ParseLimits(max_parsed_chars=20))
    assert len(doc.markdown) == 20
    assert any(w.code == "content_truncated" for w in doc.warnings)


async def test_docx_coalesced_runs_tight_lists_empty_numbering_mono_and_pagebreak() -> None:
    numbering_xml = (
        f'<w:numbering xmlns:w="{_W}">'
        '<w:abstractNum w:abstractNumId="0">'
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>'
        '</w:abstractNum>'
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
        '</w:numbering>'
    ).encode("utf-8")
    styles_xml = (
        f'<w:styles xmlns:w="{_W}">'
        '<w:style w:type="paragraph" w:styleId="BoldSub"><w:rPr><w:b/></w:rPr></w:style>'
        '</w:styles>'
    ).encode("utf-8")
    doc_xml = (
        f'<w:document xmlns:w="{_W}">'
        '<w:body>'
        # Coalesced adjacent bold runs and bold+italic next to bold inside prose
        '<w:p>'
        '<w:r><w:rPr><w:b/></w:rPr><w:t>Pro</w:t></w:r>'
        '<w:r><w:rPr><w:b/></w:rPr><w:t>ject</w:t></w:r>'
        '<w:r><w:t> </w:t></w:r>'
        '<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>a</w:t></w:r>'
        '<w:r><w:rPr><w:b/></w:rPr><w:t> b</w:t></w:r>'
        '<w:r><w:t> plain.</w:t></w:r>'
        '</w:p>'
        # Style-inherited bold heading
        '<w:p><w:pPr><w:pStyle w:val="BoldSub"/></w:pPr><w:r><w:t>Style Heading</w:t></w:r></w:p>'
        # Tight numbered list with empty paragraph in between that must NOT bump counter to 3
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First</w:t></w:r></w:p>'
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>'
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Second</w:t></w:r></w:p>'
        # Consecutive monospace paragraphs merged into fenced code block with indentation preserved
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New"/></w:rPr><w:t>def hello():</w:t></w:r></w:p>'
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New"/></w:rPr><w:t xml:space="preserve">    return `ok`</w:t></w:r></w:p>'
        # Inline page break splits into two separate paragraph blocks
        '<w:p><w:r><w:t>Before break</w:t><w:br w:type="page"/><w:t>After break</w:t></w:r></w:p>'
        '</w:body></w:document>'
    ).encode("utf-8")

    ct = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        b'<Default Extension="xml" ContentType="application/xml"/>'
        b'<Override PartName="/word/document.xml" '
        b'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        b'</Types>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", ct)
        zf.writestr("word/document.xml", doc_xml)
        zf.writestr("word/numbering.xml", numbering_xml)
        zf.writestr("word/styles.xml", styles_xml)

    doc = await parse_document(buf.getvalue(), "rich.docx")
    assert "**Project**" in doc.markdown
    assert "**Pro****ject**" not in doc.markdown
    assert "***a*** **b**" in doc.markdown
    assert "### Style Heading" in doc.markdown
    assert "1. First\n2. Second" in doc.markdown
    assert "```\ndef hello():\n    return `ok`\n```" in doc.markdown
    assert "Before break\n\nAfter break" in doc.markdown


def test_omml_to_latex_unit() -> None:
    from app.services.documents.omml import render_omml
    from app.services.documents.security import safe_xml_frombytes

    ns = "http://schemas.openxmlformats.org/officeDocument/2006/math"
    node = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}">'
        '<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr>'
        '<m:sub><m:r><m:t>i=1</m:t></m:r></m:sub>'
        '<m:sup><m:r><m:t>n</m:t></m:r></m:sup>'
        '<m:e><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:e>'
        '</m:nary>'
        '</m:oMath>'.encode("utf-8")
    )
    assert render_omml(node) == r"\sum_{i=1}^{n} {x}^{2}"

    rad = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:rad><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>y</m:t></m:r></m:e></m:rad></m:oMath>'.encode("utf-8")
    )
    assert render_omml(rad) == r"\sqrt[3]{y}"

    acc_hat = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:acc><m:accPr/><m:e><m:r><m:t>y</m:t></m:r></m:e></m:acc></m:oMath>'.encode("utf-8")
    )
    assert render_omml(acc_hat) == r"\hat{y}"

    acc_bar = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:acc><m:accPr><m:chr m:val="\u0304"/></m:accPr><m:e><m:r><m:t>A</m:t></m:r></m:e></m:acc></m:oMath>'.encode("utf-8")
    )
    assert render_omml(acc_bar) == r"\overline{A}"

    acc_tilde = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:acc><m:accPr><m:chr m:val="\u0303"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>'.encode("utf-8")
    )
    assert render_omml(acc_tilde) == r"\tilde{x}"

    bar_el = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:bar><m:e><m:r><m:t>B</m:t></m:r></m:e></m:bar></m:oMath>'.encode("utf-8")
    )
    assert render_omml(bar_el) == r"\overline{B}"


async def test_docx_sym_italic_sub_multiline_bold_and_tight_layout_list() -> None:
    doc_xml = (
        f'<w:document xmlns:w="{_W}"><w:body>'
        # <w:sym> decoding (Symbol ≈ and ×, Wingdings ✓)
        '<w:p>'
        '<w:r><w:t>x </w:t></w:r>'
        '<w:r><w:sym w:font="Symbol" w:char="F0BB"/></w:r>'
        '<w:r><w:t> 2 </w:t></w:r>'
        '<w:r><w:sym w:font="Symbol" w:char="F0B4"/></w:r>'
        '<w:r><w:t> y </w:t></w:r>'
        '<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>'
        '</w:p>'
        # Italic V + italic subscript A must stay grouped as *V<sub>A</sub>*
        '<w:p>'
        '<w:r><w:rPr><w:i/></w:rPr><w:t>V</w:t></w:r>'
        '<w:r><w:rPr><w:i/><w:vertAlign w:val="subscript"/></w:rPr><w:t>A</w:t></w:r>'
        '</w:p>'
        # Abutting bold+italic and bold must not emit **** or *****
        '<w:p>'
        '<w:r><w:t>Method </w:t></w:r>'
        '<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>IDEF</w:t></w:r>'
        '<w:r><w:rPr><w:b/></w:rPr><w:t>0</w:t></w:r>'
        '<w:r><w:t> works.</w:t></w:r>'
        '</w:p>'
        # Bold run containing newline wraps each line independently
        '<w:p>'
        '<w:r><w:rPr><w:b/></w:rPr><w:t>Line One</w:t><w:br/><w:t>Line Two</w:t></w:r>'
        '</w:p>'
        # Single-column layout table with bullet lines stays tight
        '<w:tbl>'
        '<w:tr><w:tc><w:p><w:r><w:t>- First bullet</w:t></w:r></w:p></w:tc></w:tr>'
        '<w:tr><w:tc><w:p><w:r><w:t>- Second bullet</w:t></w:r></w:p></w:tc></w:tr>'
        '</w:tbl>'
        '<w:p><w:r><w:t>Separator paragraph.</w:t></w:r></w:p>'
        # Mixed manual numbered siblings stay tight
        '<w:p><w:r><w:t>1. Alpha</w:t></w:r></w:p>'
        '<w:p><w:r><w:t>2. Beta</w:t></w:r></w:p>'
        '</w:body></w:document>'
    ).encode("utf-8")
    doc = await parse_document(_wrap_docx(doc_xml), "fixes.docx")
    assert "x ≈ 2 × y ✓" in doc.markdown
    assert "*V<sub>A</sub>*" in doc.markdown
    assert "****" not in doc.markdown
    assert "<b><i>IDEF</i></b><b>0</b>" in doc.markdown
    assert "**Line One**\n**Line Two**" in doc.markdown
    assert "- First bullet\n- Second bullet" in doc.markdown
    assert "1. Alpha\n2. Beta" in doc.markdown
    for line in doc.markdown.splitlines():
        assert line.count("**") % 2 == 0, f"Unbalanced ** in line: {line!r}"


def test_omml_and_symbols_p1_fixes() -> None:
    from app.services.documents.omml import render_omml
    from app.services.documents.security import safe_xml_frombytes
    from app.services.documents.symbols import decode_symbol_code

    ns = "http://schemas.openxmlformats.org/officeDocument/2006/math"
    nary = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:nary><m:naryPr/><m:e><m:r><m:t>x</m:t></m:r></m:e></m:nary></m:oMath>'.encode()
    )
    assert render_omml(nary) == r"\int x"

    delim = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:d><m:dPr>'
        '<m:begChr m:val="{"/><m:endChr m:val="}"/>'
        '</m:dPr><m:e><m:r><m:t>x</m:t></m:r></m:e><m:e><m:r><m:t>y</m:t></m:r></m:e></m:d></m:oMath>'.encode()
    )
    assert render_omml(delim) == r"\{x | y\}"

    bot_bar = safe_xml_frombytes(
        f'<m:oMath xmlns:m="{ns}"><m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e><m:r><m:t>z</m:t></m:r></m:e></m:bar></m:oMath>'.encode()
    )
    assert render_omml(bot_bar) == r"\underline{z}"

    assert decode_symbol_code("F0D7", "Symbol") == "⋅"
    assert decode_symbol_code("F0EE", "Symbol") == "{"


async def test_docx_p1_altcontent_txbx_case_url_footnotes_and_styles_once() -> None:
    from unittest.mock import patch

    from app.services.documents.docx import parse_docx_sync

    png = _png_bytes((24, 24))
    doc_xml = (
        f'<w:document xmlns:w="{_W}" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
        '<w:body>'
        # Run containing mc:AlternateContent with Choice drawing + Fallback duplicate drawing
        '<w:p><w:r><mc:AlternateContent>'
        '<mc:Choice Requires="wps"><w:drawing><wp:docPr id="1" name="AltImg"/><a:blip r:embed="rImg"/></w:drawing></mc:Choice>'
        '<mc:Fallback><w:drawing><wp:docPr id="2" name="FallbackImg"/><a:blip r:embed="rImg"/></w:drawing></mc:Fallback>'
        '</mc:AlternateContent></w:r></w:p>'
        # Table cell containing txbxContent
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>TBL_TXBX</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r></w:p></w:tc>'
        '<w:tc><w:p><w:r><w:t>Cell2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
        # Hyperlink escaping ] and ( )
        '<w:p><w:hyperlink r:id="rLink"><w:r><w:t>See [1]</w:t></w:r></w:hyperlink></w:p>'
        # Heading preserving inline image
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'
        '<w:r><w:t>Title </w:t></w:r>'
        '<w:r><w:drawing><wp:docPr id="3" name="Logo"/><a:blip r:embed="rImg"/></w:drawing></w:r>'
        '</w:p>'
        '</w:body></w:document>'
    ).encode("utf-8")
    rels_xml = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rImg" Target="media/My%20Pic.PNG"/>'
        b'<Relationship Id="rLink" Target="https://example.com/a(b)" TargetMode="External"/>'
        b'</Relationships>'
    )
    styles_xml = (
        f'<w:styles xmlns:w="{_W}">'
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style>'
        '</w:styles>'
    ).encode("utf-8")
    footnotes_xml = (
        f'<w:footnotes xmlns:w="{_W}">'
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:t>SEP</w:t></w:r></w:p></w:footnote>'
        '<w:footnote w:id="1"><w:p><w:r><w:t>Footnote body</w:t></w:r></w:p></w:footnote>'
        '</w:footnotes>'
    ).encode("utf-8")
    endnotes_xml = (
        f'<w:endnotes xmlns:w="{_W}">'
        '<w:endnote w:id="2"><w:p><w:r><w:t>Endnote body</w:t></w:r></w:p></w:endnote>'
        '</w:endnotes>'
    ).encode("utf-8")

    buf = io.BytesIO()
    ct = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        b'<Default Extension="xml" ContentType="application/xml"/>'
        b'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        b'<Default Extension="png" ContentType="image/png"/>'
        b'<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        b'</Types>'
    )
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", ct)
        zf.writestr("word/document.xml", doc_xml)
        zf.writestr("word/_rels/document.xml.rels", rels_xml)
        zf.writestr("word/styles.xml", styles_xml)
        zf.writestr("word/footnotes.xml", footnotes_xml)
        zf.writestr("word/endnotes.xml", endnotes_xml)
        zf.writestr("word/media/my pic.png", png)

    from app.services.documents.security import safe_xml_frombytes as real_safe_xml
    parse_calls = 0

    def counting_safe_xml(raw: bytes):
        nonlocal parse_calls
        if raw == styles_xml:
            parse_calls += 1
        return real_safe_xml(raw)

    with patch("app.services.documents.docx.safe_xml_frombytes", side_effect=counting_safe_xml):
        doc = parse_docx_sync(buf.getvalue(), limits=ParseLimits())

    assert parse_calls == 1
    assert len(doc.images) == 1
    assert "![AltImg](doc-image://img-1)" in doc.markdown
    assert "FallbackImg" not in doc.markdown
    assert "TBL_TXBX" in doc.markdown
    assert r"[See [1\]](https://example.com/a%28b%29)" in doc.markdown
    assert "# Title ![Logo](doc-image://img-1)" in doc.markdown
    assert "[^1]: Footnote body" in doc.markdown
    assert "[^2]: Endnote body" in doc.markdown
    assert "SEP" not in doc.markdown


async def test_docx_charts_headers_footers_comments_smartart_and_merges() -> None:
    c_ns = "http://schemas.openxmlformats.org/drawingml/2006/chart"
    a_ns = "http://schemas.openxmlformats.org/drawingml/2006/main"
    dgm_ns = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
    r_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

    chart_xml = (
        f'<c:chartSpace xmlns:c="{c_ns}" xmlns:a="{a_ns}">'
        "<c:chart>"
        "<c:title><c:tx><c:rich><a:p><a:r><a:t>Revenue Growth</a:t></a:r></a:p></c:rich></c:tx></c:title>"
        "<c:plotArea><c:barChart>"
        "<c:ser>"
        "<c:tx><c:v>2026</c:v></c:tx>"
        "<c:cat><c:strRef><c:strCache><c:ptCount val=\"2\"/>"
        '<c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt>'
        "</c:strCache></c:strRef></c:cat>"
        "<c:val><c:numRef><c:numCache><c:ptCount val=\"2\"/>"
        '<c:pt idx="0"><c:v>100</c:v></c:pt><c:pt idx="1"><c:v>150</c:v></c:pt>'
        "</c:numCache></c:numRef></c:val>"
        "</c:ser>"
        "</c:barChart></c:plotArea>"
        "</c:chart></c:chartSpace>"
    ).encode("utf-8")

    # Chart whose cache is missing and values live in embedded xlsx
    import openpyxl

    emb_wb = openpyxl.Workbook()
    emb_ws = emb_wb.active
    emb_ws.title = "Data"
    emb_ws.append(["Period", "Cost"])
    emb_ws.append(["Jan", 10])
    emb_ws.append(["Feb", 20])
    emb_buf = io.BytesIO()
    emb_wb.save(emb_buf)
    emb_xlsx = emb_buf.getvalue()

    chart_emb_xml = (
        f'<c:chartSpace xmlns:c="{c_ns}" xmlns:r="{r_ns}">'
        "<c:chart>"
        "<c:title><c:tx><c:v>Embedded Costs</c:v></c:tx></c:title>"
        "<c:plotArea><c:lineChart>"
        "<c:ser>"
        "<c:tx><c:strRef><c:f>Data!$B$1</c:f></c:strRef></c:tx>"
        "<c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f></c:strRef></c:cat>"
        "<c:val><c:numRef><c:f>Data!$B$2:$B$3</c:f></c:numRef></c:val>"
        "</c:ser>"
        "</c:lineChart></c:plotArea>"
        "</c:chart>"
        '<c:externalData r:id="rEmb"/>'
        "</c:chartSpace>"
    ).encode("utf-8")
    chart_emb_rels = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rEmb" Target="../embeddings/chart_data.xlsx"/>'
        b"</Relationships>"
    )

    smartart_ok_xml = (
        f'<dgm:dataModel xmlns:dgm="{dgm_ns}" xmlns:a="{a_ns}">'
        "<dgm:ptLst>"
        '<dgm:pt modelId="1" type="node"><dgm:t><a:p><a:r><a:t>Ingest</a:t></a:r></a:p></dgm:t></dgm:pt>'
        '<dgm:pt modelId="2" type="node"><dgm:t><a:p><a:r><a:t>Analyze</a:t></a:r></a:p></dgm:t></dgm:pt>'
        # Duplicate presentation node must be ignored
        '<dgm:pt modelId="3" type="pres"><dgm:t><a:p><a:r><a:t>Ingest</a:t></a:r></a:p></dgm:t></dgm:pt>'
        "</dgm:ptLst></dgm:dataModel>"
    ).encode("utf-8")
    smartart_empty_xml = (
        f'<dgm:dataModel xmlns:dgm="{dgm_ns}" xmlns:a="{a_ns}"><dgm:ptLst/></dgm:dataModel>'
    ).encode("utf-8")

    header1_xml = f'<w:hdr xmlns:w="{_W}"><w:p><w:r><w:t>ACME Confidential</w:t></w:r></w:p></w:hdr>'.encode()
    header2_xml = f'<w:hdr xmlns:w="{_W}"><w:p><w:r><w:t>ACME   Confidential</w:t></w:r></w:p></w:hdr>'.encode()
    footer1_xml = f'<w:ftr xmlns:w="{_W}"><w:p><w:r><w:t>Internal Use Only</w:t></w:r></w:p></w:ftr>'.encode()

    comments_xml = (
        f'<w:comments xmlns:w="{_W}">'
        '<w:comment w:id="0" w:author="Alice" w:date="2026-04-01T12:00:00Z">'
        "<w:p><w:r><w:t>Check Q2 numbers.</w:t></w:r></w:p>"
        "</w:comment>"
        '<w:comment w:id="1" w:author="Bob">'
        "<w:p><w:r><w:t>Looks accurate.</w:t></w:r></w:p>"
        "</w:comment>"
        "</w:comments>"
    ).encode("utf-8")

    doc_xml = (
        f'<w:document xmlns:w="{_W}" xmlns:r="{r_ns}" xmlns:a="{a_ns}" '
        f'xmlns:c="{c_ns}" xmlns:dgm="{dgm_ns}">'
        "<w:body>"
        "<w:p><w:r><w:t>Main report body.</w:t></w:r></w:p>"
        # Charts: valid cached, embedded-xlsx-backed, and unparseable/missing
        '<w:p><w:r><w:drawing><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        '<c:chart r:id="rChart1"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>'
        '<w:p><w:r><w:drawing><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        '<c:chart r:id="rChart2"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>'
        '<w:p><w:r><w:drawing><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        '<c:chart r:id="rChartMissing"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>'
        # SmartArt: valid + empty (triggers smartart_unparsed)
        '<w:p><w:r><w:drawing><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">'
        '<dgm:relIds r:dm="rDgm1"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>'
        '<w:p><w:r><w:drawing><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">'
        '<dgm:relIds r:dm="rDgmEmpty"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>'
        # Table with gridSpan + vMerge (including separate continued tc under spanned vMerge)
        "<w:tbl>"
        "<w:tr>"
        '<w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc>'
        '<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Metrics</w:t></w:r></w:p></w:tc>'
        "</w:tr>"
        "<w:tr>"
        '<w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>'
        "<w:tc><w:p><w:r><w:t>Sales</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>Profit</w:t></w:r></w:p></w:tc>"
        "</w:tr>"
        "<w:tr>"
        '<w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>EMEA</w:t></w:r></w:p></w:tc>'
        "<w:tc><w:p><w:r><w:t>500</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>120</w:t></w:r></w:p></w:tc>"
        "</w:tr>"
        "<w:tr>"
        '<w:tc><w:tcPr><w:vMerge w:val="continue"/></w:tcPr><w:p/></w:tc>'
        "<w:tc><w:p><w:r><w:t>600</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>180</w:t></w:r></w:p></w:tc>"
        "</w:tr>"
        "</w:tbl>"
        '<w:sectPr><w:headerReference w:type="default" r:id="rHdr1"/>'
        '<w:headerReference w:type="even" r:id="rHdr2"/>'
        '<w:footerReference w:type="default" r:id="rFtr1"/></w:sectPr>'
        "</w:body></w:document>"
    ).encode("utf-8")

    rels_xml = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rChart1" Target="charts/chart1.xml"/>'
        b'<Relationship Id="rChart2" Target="charts/chart2.xml"/>'
        b'<Relationship Id="rDgm1" Target="diagrams/data1.xml"/>'
        b'<Relationship Id="rDgmEmpty" Target="diagrams/data2.xml"/>'
        b'<Relationship Id="rHdr1" Target="header1.xml"/>'
        b'<Relationship Id="rHdr2" Target="header2.xml"/>'
        b'<Relationship Id="rFtr1" Target="footer1.xml"/>'
        b"</Relationships>"
    )

    raw = _wrap_docx(
        doc_xml,
        rels_xml=rels_xml,
        media={
            "word/charts/chart1.xml": chart_xml,
            "word/charts/chart2.xml": chart_emb_xml,
            "word/charts/_rels/chart2.xml.rels": chart_emb_rels,
            "word/embeddings/chart_data.xlsx": emb_xlsx,
            "word/diagrams/data1.xml": smartart_ok_xml,
            "word/diagrams/data2.xml": smartart_empty_xml,
            "word/header1.xml": header1_xml,
            "word/header2.xml": header2_xml,
            "word/footer1.xml": footer1_xml,
            "word/comments.xml": comments_xml,
        },
    )

    doc = await parse_document(raw, "upgraded.docx")
    # Deduplicated header appears exactly once; footer included cleanly
    assert doc.markdown.count("ACME Confidential") == 1
    assert "**Header:** ACME Confidential" in doc.markdown
    assert "**Footer:** Internal Use Only" in doc.markdown

    # Native cached chart + embedded xlsx chart rendered; missing chart warned
    assert "**Chart: Revenue Growth (bar)**" in doc.markdown
    assert "| Q1 | 100 |" in doc.markdown
    assert "| Q2 | 150 |" in doc.markdown
    assert "**Chart: Embedded Costs (line)**" in doc.markdown
    assert "| Jan | 10 |" in doc.markdown
    assert "| Feb | 20 |" in doc.markdown
    assert any(w.code == "chart_unparsed" for w in doc.warnings)

    # SmartArt extracted without pres duplication + empty SmartArt warned
    assert "- Ingest\n- Analyze" in doc.markdown
    assert doc.markdown.count("Ingest") == 1
    assert any(w.code == "smartart_unparsed" for w in doc.warnings)

    # Comments section with author & date
    assert "## Comments" in doc.markdown
    assert "> **Alice** (2026-04-01): Check Q2 numbers." in doc.markdown
    assert "> **Bob**: Looks accurate." in doc.markdown

    # Merged header (gridSpan + vMerge) flattened cleanly & vMerge body rows preserved
    assert "| Region | Metrics / Sales | Metrics / Profit |" in doc.markdown
    assert "| EMEA | 500 | 120 |" in doc.markdown
    assert "| EMEA | 600 | 180 |" in doc.markdown


async def test_docx_chart_truncation_and_spanned_vmerge_table() -> None:
    c_ns = "http://schemas.openxmlformats.org/drawingml/2006/chart"
    r_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    a_ns = "http://schemas.openxmlformats.org/drawingml/2006/main"

    pts_cat = "".join(f'<c:pt idx="{i}"><c:v>P{i}</c:v></c:pt>' for i in range(5))
    pts_val = "".join(f'<c:pt idx="{i}"><c:v>{i * 10}</c:v></c:pt>' for i in range(5))
    chart_xml = (
        f'<c:chartSpace xmlns:c="{c_ns}">'
        "<c:chart><c:plotArea><c:barChart><c:ser>"
        "<c:tx><c:v>S1</c:v></c:tx>"
        f'<c:cat><c:strRef><c:strCache><c:ptCount val="5"/>{pts_cat}</c:strCache></c:strRef></c:cat>'
        f'<c:val><c:numRef><c:numCache><c:ptCount val="5"/>{pts_val}</c:numCache></c:numRef></c:val>'
        "</c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>"
    ).encode("utf-8")

    # Separate <w:tc> cells continuing a horizontally spanned vMerge cell must keep h_cont=True
    doc_xml = (
        f'<w:document xmlns:w="{_W}" xmlns:r="{r_ns}" xmlns:a="{a_ns}" xmlns:c="{c_ns}">'
        "<w:body>"
        '<w:p><w:r><w:drawing><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        '<c:chart r:id="rC1"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>'
        "<w:tbl>"
        "<w:tr><w:tc><w:p><w:r><w:t>H1</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>H2</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>H3</w:t></w:r></w:p></w:tc></w:tr>"
        "<w:tr>"
        '<w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>SpanBlock</w:t></w:r></w:p></w:tc>'
        "<w:tc><w:p><w:r><w:t>R1</w:t></w:r></w:p></w:tc>"
        "</w:tr>"
        "<w:tr>"
        '<w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>'
        '<w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>'
        "<w:tc><w:p><w:r><w:t>R2</w:t></w:r></w:p></w:tc>"
        "</w:tr>"
        "</w:tbl>"
        "</w:body></w:document>"
    ).encode("utf-8")
    rels_xml = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rC1" Target="charts/chart1.xml"/>'
        b"</Relationships>"
    )
    raw = _wrap_docx(doc_xml, rels_xml=rels_xml, media={"word/charts/chart1.xml": chart_xml})
    doc = await parse_document(raw, "trunc.docx", limits=ParseLimits(max_chart_points=2))
    assert any(w.code == "chart_truncated" for w in doc.warnings)
    assert "| P0 | 0 |" in doc.markdown
    assert "| P1 | 10 |" in doc.markdown
    assert "| P2 |" not in doc.markdown
    # Continued row must NOT duplicate SpanBlock into col 2
    assert "| SpanBlock |  | R1 |" in doc.markdown
    assert "| SpanBlock |  | R2 |" in doc.markdown

    # XXE/DTD inside chart XML must raise ZipBombError (not silently swallowed)
    xxe_chart = b'<!DOCTYPE foo [<!ENTITY x "boom">]><c:chartSpace xmlns:c="' + c_ns.encode() + b'"/>'
    raw_xxe = _wrap_docx(doc_xml, rels_xml=rels_xml, media={"word/charts/chart1.xml": xxe_chart})
    with pytest.raises(ZipBombError):
        await parse_document(raw_xxe, "xxe_chart.docx")


async def test_docx_part_rels_isolation_page_break_nested_table_and_numbering() -> None:
    from unittest.mock import MagicMock, patch

    from app.services.documents.docx_inline import _DocxContext, _StyleIndex
    from app.services.documents.numbering import Numbering

    # 1) Part-local rels must NOT fall back to document.xml.rels (rId collision prevention)
    # 2) Header list numbering must NOT shift body list numbering
    # 3) Page break inside a numbered paragraph must NOT duplicate the marker on chunk 2
    # 4) Nested table row with identical cell values must preserve both cells
    numbering_xml = (
        f'<w:numbering xmlns:w="{_W}">'
        '<w:abstractNum w:abstractNumId="0">'
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>'
        "</w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
        "</w:numbering>"
    ).encode("utf-8")
    header_xml = (
        f'<w:hdr xmlns:w="{_W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
        "<w:r><w:t>HdrItem1</w:t></w:r></w:p>"
        '<w:p><w:hyperlink r:id="rId1"><w:r><w:t>HdrLink</w:t></w:r></w:hyperlink></w:p>'
        "</w:hdr>"
    ).encode("utf-8")
    doc_xml = (
        f'<w:document xmlns:w="{_W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<w:body>"
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
        '<w:r><w:t>FirstPart</w:t><w:br w:type="page"/><w:t>SecondPart</w:t></w:r></w:p>'
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
        "<w:r><w:t>BodyItem2</w:t></w:r></w:p>"
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>HeaderA</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>HeaderB</w:t></w:r></w:p></w:tc></w:tr>"
        "<w:tr><w:tc><w:p><w:r><w:t>Outer</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:tbl><w:tr>"
        "<w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc>"
        "</w:tr></w:tbl></w:tc></w:tr></w:tbl>"
        '<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr>'
        "</w:body></w:document>"
    ).encode("utf-8")
    rels_xml = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" '
        b'Target="https://body-collision.example" TargetMode="External"/>'
        b'<Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" '
        b'Target="header1.xml"/>'
        b"</Relationships>"
    )
    raw = _wrap_docx(
        doc_xml,
        rels_xml=rels_xml,
        media={"word/numbering.xml": numbering_xml, "word/header1.xml": header_xml},
    )
    doc = await parse_document(raw, "isolated.docx")
    # Header hyperlink must NOT pull body's rId1 URL
    assert "body-collision.example" not in doc.markdown
    # Header list item starts at 1. and body list item ALSO starts at 1., then 2.
    assert "1. HdrItem1" in doc.markdown
    assert "1. FirstPart" in doc.markdown
    assert "SecondPart" in doc.markdown
    assert "1. SecondPart" not in doc.markdown
    assert "2. BodyItem2" in doc.markdown
    # Nested table preserves duplicate values in the same row
    assert "100; 100" in doc.markdown

    # ZipBombError raised while reading a DOCX image must propagate
    zf_mock = MagicMock()
    zf_mock.getinfo.return_value = MagicMock(file_size=10)
    ctx = _DocxContext(
        zf=zf_mock,
        zip_names={"word/media/img1.png"},
        zip_names_lower={"word/media/img1.png": "word/media/img1.png"},
        rels={"rId1": ("media/img1.png", "Internal", "image")},
        styles=_StyleIndex(None),
        numbering=Numbering(None, None),
        limits=ParseLimits(),
    )
    with patch("app.services.documents.docx_inline.safe_read_zip_member", side_effect=ZipBombError("boom")):
        with pytest.raises(ZipBombError):
            ctx.resolve_and_extract_image("rId1", "alt")
