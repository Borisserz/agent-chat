"""Tests for neutral TableCell rendering, headings/captions, and safe Numbering."""

from __future__ import annotations

import pytest

from app.services.documents.headings import (
    caption_kind,
    heading_level,
    split_glued_heading,
)
from app.services.documents.numbering import Numbering
from app.services.documents.security import safe_xml_frombytes
from app.services.documents.tables import TableCell, render_table
from app.services.documents.types import ZipBombError


def test_render_table_grid_and_en_headers() -> None:
    grid = [
        [
            TableCell(("Metric",), bold=True, origin=(0, 0)),
            TableCell(("Status",), bold=True, origin=(0, 1)),
            TableCell(("Amount",), bold=True, origin=(0, 2)),
        ],
        [
            TableCell(("Latency",), origin=(1, 0)),
            TableCell(("OK",), origin=(1, 1)),
            TableCell(("12 ms",), origin=(1, 2)),
        ],
    ]
    out = render_table(grid)
    assert len(out) == 1
    assert "| Metric | Status | Amount |" in out[0]
    assert "| Latency | OK | 12 ms |" in out[0]


def test_render_table_jagged_rows_and_empty_after_caption() -> None:
    # Jagged rows must not raise IndexError
    jagged = [
        [TableCell(("Name",), bold=True, origin=(0, 0)), TableCell(("Value",), bold=True, origin=(0, 1))],
        [TableCell(("Alpha",), origin=(1, 0))],  # missing second cell
    ]
    out = render_table(jagged)
    assert out
    assert "Alpha" in out[0]

    # Full-width caption row followed by all-empty rows must not crash _is_layout(grid)
    caption_only = [
        [TableCell(("Section 1",), origin=(0, 0)), TableCell(("Section 1",), origin=(0, 0), h_cont=True)],
        [TableCell((), origin=(1, 0)), TableCell((), origin=(1, 1))],
        [TableCell((), origin=(2, 0)), TableCell((), origin=(2, 1))],
    ]
    assert render_table(caption_only) == ["Section 1"]


def test_render_table_key_value_and_header_words_override() -> None:
    kv = [
        [TableCell(("Author",), origin=(0, 0)), TableCell(("Alice",), origin=(0, 1))],
        [TableCell(("Team",), origin=(1, 0)), TableCell(("Platform",), origin=(1, 1))],
    ]
    out_kv = render_table(kv)
    assert out_kv == ["- **Author:** Alice\n- **Team:** Platform"]

    # EN header stems keep a 2-col table as a grid instead of key-value
    en_hdr = [
        [TableCell(("Item",), origin=(0, 0)), TableCell(("Notes",), origin=(0, 1))],
        [TableCell(("Widget",), origin=(1, 0)), TableCell(("Ready",), origin=(1, 1))],
    ]
    out_hdr = render_table(en_hdr)
    assert out_hdr[0].startswith("| Item | Notes |")


def test_headings_and_captions_ru_and_en() -> None:
    assert caption_kind("Table 1. Summary") == "table"
    assert caption_kind("Tbl. 2 — Metrics") == "table"
    assert caption_kind("Таблица 3: Результаты") == "table"
    assert caption_kind("Figure 4.1 Architecture") == "figure"
    assert caption_kind("Fig. 2 Overview") == "figure"
    assert caption_kind("Рисунок 1. Схема") == "figure"
    assert caption_kind("Regular sentence") is None

    # Empty string must not raise IndexError
    assert heading_level("", bold=True, in_list=False) is None
    assert heading_level("Table 1. Summary", bold=True, in_list=False) is None
    assert heading_level("1.2 Subtopic", bold=False, in_list=False, known={"1"}) == 2
    assert heading_level("Summary Notes", bold=True, in_list=False) == 3
    assert heading_level("SUMMARY NOTES", bold=True, in_list=False) == 2
    assert split_glued_heading("", known={"2.1"}) is None
    assert split_glued_heading(
        "2.1.1 Architecture. Body starts here.", known={"2.1"}
    ) == (3, "2.1.1 Architecture", "Body starts here.")


def test_render_table_crosstab_and_kv_no_br_and_header_bold_strip() -> None:
    # Cross-tab with empty (0,0) corner and sparse cells must remain a table, not layout prose
    crosstab = [
        [TableCell((), origin=(0, 0)), TableCell(("**Q1**",), bold=True, origin=(0, 1)), TableCell(("**Q2**",), bold=True, origin=(0, 2))],
        [TableCell(("Team A",), origin=(1, 0)), TableCell(("Yes",), origin=(1, 1)), TableCell((), origin=(1, 2))],
        [TableCell(("Team B",), origin=(2, 0)), TableCell((), origin=(2, 1)), TableCell((), origin=(2, 2))],
    ]
    ct_out = render_table(crosstab, bordered=True)
    assert len(ct_out) == 1
    assert ct_out[0].startswith("|  | Q1 | Q2 |")
    assert "**Q1**" not in ct_out[0]

    # Key-value bullets must not contain raw <br>
    kv_multi = [
        [TableCell(("**Env**",), origin=(0, 0)), TableCell(("line 1", "line 2"), origin=(0, 1))],
        [TableCell(("Region",), origin=(1, 0)), TableCell(("eu-west",), origin=(1, 1))],
    ]
    kv_out = render_table(kv_multi)
    assert "<br>" not in kv_out[0]
    assert "- **Env:** line 1; line 2" in kv_out[0]


def test_render_table_single_row_caption_strip_unwraps() -> None:
    strip = [
        [
            TableCell(("а)",), origin=(0, 0)),
            TableCell(("б)",), origin=(0, 1)),
            TableCell(("в)",), origin=(0, 2)),
        ]
    ]
    out = render_table(strip, bordered=True)
    assert out == ["а)", "б)", "в)"]
    assert all("|---|" not in part for part in out)


def test_numbering_num_style_link() -> None:
    numbering_xml = b"""
    <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="10">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="20">
        <w:numStyleLink w:val="MyNumStyle"/>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num>
    </w:numbering>
    """
    styles_xml = b"""
    <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="numbering" w:styleId="MyNumStyle">
        <w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>
      </w:style>
    </w:styles>
    """
    num = Numbering(numbering_xml, styles_xml)
    p = safe_xml_frombytes(
        b'<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        b'<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>'
        b'<w:r><w:t>Linked</w:t></w:r></w:p>'
    )
    assert num.marker_with_level(p) == ("1.", 0)
    assert num.marker_with_level(p) == ("2.", 0)


def test_numbering_malformed_ooxml_bounds_and_xml_security() -> None:
    numbering_xml = b"""
    <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="bad"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="99"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="0"><w:start w:val="oops"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      </w:abstractNum>
      <w:abstractNum>
        <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1">
        <w:abstractNumId w:val="0"/>
        <w:lvlOverride w:ilvl="12"><w:startOverride w:val="3"/></w:lvlOverride>
      </w:num>
      <w:num><w:abstractNumId w:val="0"/></w:num>
    </w:numbering>
    """
    num = Numbering(numbering_xml, None)
    p = safe_xml_frombytes(
        b'<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        b'<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
        b'<w:r><w:t>Item</w:t></w:r></w:p>'
    )
    assert num.marker_with_level(p) == ("1.", 0)
    assert num.marker_with_level(p) == ("2.", 0)

    p_oob = safe_xml_frombytes(
        b'<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        b'<w:pPr><w:numPr><w:ilvl w:val="10"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>'
    )
    assert num.marker_with_level(p_oob) == (None, 0)

    with pytest.raises(ZipBombError):
        Numbering(b'<!DOCTYPE x [<!ENTITY a "b">]><w:numbering/>', None)


def test_numbering_clamps_bounds_and_inherits_lvl_override() -> None:
    from app.services.documents.numbering import _letters, _roman

    assert _letters(10_001, "abcdefghijklmnopqrstuvwxyz") == "10001"
    assert _roman(0) == "0"
    assert _roman(4000) == "4000"

    numbering_xml = b"""
    <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="999999999"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%1)"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1">
        <w:abstractNumId w:val="0"/>
        <w:lvlOverride w:ilvl="0">
          <w:lvl w:ilvl="0"><w:start w:val="2"/></w:lvl>
        </w:lvlOverride>
      </w:num>
      <w:num w:numId="2">
        <w:abstractNumId w:val="0"/>
        <w:lvlOverride w:ilvl="0"><w:startOverride w:val="999999999"/></w:lvlOverride>
      </w:num>
    </w:numbering>
    """
    num = Numbering(numbering_xml, None)
    p1 = safe_xml_frombytes(
        b'<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        b'<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
        b'<w:r><w:t>Inherited</w:t></w:r></w:p>'
    )
    # Inherits numFmt=lowerRoman and lvlText="%1)" from abstractNum while overriding start=2
    assert num.marker_with_level(p1) == ("ii)", 0)

    p2 = safe_xml_frombytes(
        b'<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        b'<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>'
        b'<w:r><w:t>Clamped</w:t></w:r></w:p>'
    )
    assert num.marker_with_level(p2) == ("100000)", 0)


def test_tables_numeric_headers_signature_and_bold_numeric_headings() -> None:
    # Numeric year headers must NOT emit empty "|  |  |" header
    years = [
        [TableCell(("2022",), origin=(0, 0)), TableCell(("2023",), origin=(0, 1))],
        [TableCell(("100",), origin=(1, 0)), TableCell(("120",), origin=(1, 1))],
    ]
    out = render_table(years)
    assert out[0].startswith("| 2022 | 2023 |")

    # Code dunder (__init__) must NOT be flattened as a signature table
    from app.services.documents.tables import _is_signature

    code_tbl = [
        [TableCell(("Name",), origin=(0, 0)), TableCell(("Description",), origin=(0, 1))],
        [TableCell(("__init__",), origin=(1, 0)), TableCell(("ctor",), origin=(1, 1))],
    ]
    assert not _is_signature(code_tbl)
    code_out = render_table(code_tbl)
    assert code_out[0].startswith("| Name | Description |")

    # Short bold numeric labels must not be promoted to headings
    assert heading_level("2024 год", bold=True, in_list=False) is None
    assert heading_level("100 руб", bold=True, in_list=False) is None
    assert heading_level("2024 Financial Summary", bold=True, in_list=False) == 3


def test_render_table_headerless_numeric_grid_preserves_first_row() -> None:
    from app.services.documents.tables import _header_depth

    numeric = [
        [TableCell(("10",), origin=(0, 0)), TableCell(("20",), origin=(0, 1))],
        [TableCell(("30",), origin=(1, 0)), TableCell(("40",), origin=(1, 1))],
    ]
    assert _header_depth(numeric) == 0
    out = render_table(numeric)
    assert out == ["|  |  |\n|---|---|\n| 10 | 20 |\n| 30 | 40 |"]
