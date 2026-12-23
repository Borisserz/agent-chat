"""Tests for Excel (.xlsx and .xls) parsing, formatting, hidden sheets, and strict limits."""

from __future__ import annotations

import io
import zipfile
from datetime import date, datetime, time

import openpyxl
import pytest
import xlwt

from app.services.documents import parse_document
from app.services.documents.tokens import clean_markdown_for_llm
from app.services.documents.types import (
    DocumentCorruptError,
    EmptyDocumentError,
    ExcelLimitExceededError,
    ParseLimits,
)


def _make_xlsx_bytes() -> bytes:
    wb = openpyxl.Workbook()
    ws1 = wb.active
    ws1.title = "Сводка"
    ws1.append(["Показатель", "Значение", "Активен", "Дата", "Комментарий"])
    ws1.append(["Выручка", 1250.0, True, date(2026, 3, 15), "A | B\nline2"])
    ws1.append(["Маржа", 0.255, False, datetime(2026, 3, 15, 14, 30, 0), time(9, 15, 0)])
    # Trailing empty formatted rows/cells must be ignored cleanly
    ws1.cell(row=10, column=8, value=None)

    ws_hidden = wb.create_sheet("Секрет")
    ws_hidden.sheet_state = "hidden"
    ws_hidden.append(["Hidden", "Data"])

    ws_very_hidden = wb.create_sheet("Системный")
    ws_very_hidden.sheet_state = "veryHidden"
    ws_very_hidden.append(["Internal", "Only"])

    ws_empty = wb.create_sheet("Пустой")
    ws_empty.append([None, "   "])

    ws2 = wb.create_sheet("Q1 --> Q2")
    ws2.append(["Metric", "Value"])
    ws2.append(["Latency", 12])

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _make_xls_bytes() -> bytes:
    wb = xlwt.Workbook()
    ws1 = wb.add_sheet("Отчёт")
    ws1.write(0, 0, "Параметр")
    ws1.write(0, 1, "Значение")
    ws1.write(0, 2, "Флаг")
    ws1.write(0, 3, "Дата")
    ws1.write(1, 0, "Итого")
    ws1.write(1, 1, 42.0)
    ws1.write(1, 2, True)
    date_style = xlwt.XFStyle()
    date_style.num_format_str = "YYYY-MM-DD"
    ws1.write(1, 3, date(2026, 5, 20), date_style)

    ws_hidden = wb.add_sheet("Скрытый")
    ws_hidden.visibility = 1
    ws_hidden.write(0, 0, "Secret")

    ws_very_hidden = wb.add_sheet("Скрытый2")
    ws_very_hidden.visibility = 2
    ws_very_hidden.write(0, 0, "TopSecret")

    ws2 = wb.add_sheet("Лист2")
    ws2.write(0, 0, "Имя")
    ws2.write(0, 1, "Заметка")
    ws2.write(1, 0, "Альфа")
    ws2.write(1, 1, "x | y\nвторая")

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def test_parse_xlsx_sheets_formatting_and_hidden_skip() -> None:
    doc = await parse_document(_make_xlsx_bytes(), "report.xlsx")
    assert doc.format == "xlsx"
    assert doc.page_count == 2
    assert "<!-- sheet: Сводка -->" in doc.markdown
    assert "<!-- sheet: Q1 —> Q2 -->" in doc.markdown
    assert "Секрет" not in doc.markdown
    assert "Hidden" not in doc.markdown
    assert "Системный" not in doc.markdown
    assert "Пустой" not in doc.markdown
    assert "| Показатель | Значение | Активен | Дата | Комментарий |" in doc.markdown
    assert "| Выручка | 1250 | TRUE | 2026-03-15 | A \\| B<br>line2 |" in doc.markdown
    assert "| Маржа | 0.255 | FALSE | 2026-03-15 14:30:00 | 09:15:00 |" in doc.markdown
    # Small 2-col sheet must stay a GFM table, not key-value bullets
    assert "| Metric | Value |" in doc.markdown
    assert "| Latency | 12 |" in doc.markdown
    assert doc.metadata["skipped_hidden_sheets"] == 2
    assert doc.warnings == ()

    cleaned = clean_markdown_for_llm(doc.markdown)
    assert "[Лист: Сводка]" in cleaned
    assert "[Лист: Q1 —> Q2]" in cleaned


async def test_parse_xls_sheets_formatting_and_hidden_skip() -> None:
    doc = await parse_document(_make_xls_bytes(), "legacy.xls")
    assert doc.format == "xls"
    assert doc.page_count == 2
    assert "<!-- sheet: Отчёт -->" in doc.markdown
    assert "<!-- sheet: Лист2 -->" in doc.markdown
    assert "Скрытый" not in doc.markdown
    assert "TopSecret" not in doc.markdown
    assert "| Итого | 42 | TRUE | 2026-05-20 |" in doc.markdown
    assert "| Альфа | x \\| y<br>вторая |" in doc.markdown
    assert doc.metadata["skipped_hidden_sheets"] == 2
    assert doc.warnings == ()


async def test_xlsx_and_xls_empty_and_all_hidden_raise_empty() -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Empty"
    ws.append([None, "  "])
    hidden = wb.create_sheet("Hidden")
    hidden.sheet_state = "hidden"
    hidden.append(["data"])
    buf = io.BytesIO()
    wb.save(buf)

    with pytest.raises(EmptyDocumentError):
        await parse_document(buf.getvalue(), "empty.xlsx")

    xls_wb = xlwt.Workbook()
    xls_ws = xls_wb.add_sheet("HiddenOnly")
    xls_ws.visibility = 1
    xls_ws.write(0, 0, "nope")
    xls_vis = xls_wb.add_sheet("Blank")
    xls_vis.write(0, 0, "   ")
    xls_buf = io.BytesIO()
    xls_wb.save(xls_buf)

    with pytest.raises(EmptyDocumentError):
        await parse_document(xls_buf.getvalue(), "empty.xls")


async def test_xlsx_and_xls_trailing_empty_rows_and_cols_do_not_trigger_limits() -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.cell(row=1, column=1, value="H1")
    ws.cell(row=1, column=2, value="H2")
    ws.cell(row=2, column=1, value="A")
    ws.cell(row=2, column=2, value="B")
    # Put empty formatting way past limit
    ws.cell(row=50, column=20, value=None)
    buf = io.BytesIO()
    wb.save(buf)

    limits = ParseLimits(max_excel_sheets=2, max_excel_rows=2, max_excel_cols=2)
    doc = await parse_document(buf.getvalue(), "sparse.xlsx", limits=limits)
    assert doc.page_count == 1
    assert "| H1 | H2 |" in doc.markdown


async def test_xlsx_and_xls_strict_limit_rejections() -> None:
    # Sheets cap
    wb_sheets = openpyxl.Workbook()
    wb_sheets.active.append(["A"])
    wb_sheets.create_sheet("S2").append(["B"])
    wb_sheets.create_sheet("S3").append(["C"])
    buf_sheets = io.BytesIO()
    wb_sheets.save(buf_sheets)
    with pytest.raises(ExcelLimitExceededError) as exc_info:
        await parse_document(
            buf_sheets.getvalue(),
            "many_sheets.xlsx",
            limits=ParseLimits(max_excel_sheets=2),
        )
    assert exc_info.value.http_status == 422
    assert exc_info.value.code == "excel_too_large"

    # Rows cap (xlsx)
    wb_rows = openpyxl.Workbook()
    for i in range(4):
        wb_rows.active.append([f"r{i}"])
    buf_rows = io.BytesIO()
    wb_rows.save(buf_rows)
    with pytest.raises(ExcelLimitExceededError):
        await parse_document(
            buf_rows.getvalue(),
            "many_rows.xlsx",
            limits=ParseLimits(max_excel_rows=3),
        )

    # Cols cap (xlsx)
    wb_cols = openpyxl.Workbook()
    wb_cols.active.append(["c1", "c2", "c3"])
    buf_cols = io.BytesIO()
    wb_cols.save(buf_cols)
    with pytest.raises(ExcelLimitExceededError):
        await parse_document(
            buf_cols.getvalue(),
            "many_cols.xlsx",
            limits=ParseLimits(max_excel_cols=2),
        )

    # Rows & cols caps (xls)
    xls_wb = xlwt.Workbook()
    ws = xls_wb.add_sheet("Big")
    for r in range(4):
        for c in range(3):
            ws.write(r, c, f"{r}:{c}")
    xls_buf = io.BytesIO()
    xls_wb.save(xls_buf)
    with pytest.raises(ExcelLimitExceededError):
        await parse_document(
            xls_buf.getvalue(),
            "many_rows.xls",
            limits=ParseLimits(max_excel_rows=3),
        )
    with pytest.raises(ExcelLimitExceededError):
        await parse_document(
            xls_buf.getvalue(),
            "many_cols.xls",
            limits=ParseLimits(max_excel_cols=2),
        )


async def test_corrupt_xls_and_xlsx_raise_corrupt_error() -> None:
    for bad_xls in (
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 1024,
    ):
        with pytest.raises(DocumentCorruptError) as exc_info:
            await parse_document(bad_xls, "corrupt.xls")
        assert exc_info.value.http_status == 422

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "[Content_Types].xml",
            b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
        )
        zf.writestr("xl/workbook.xml", b"<workbook><broken")
    with pytest.raises(DocumentCorruptError) as exc_info:
        await parse_document(buf.getvalue(), "corrupt.xlsx")
    assert exc_info.value.http_status == 422


async def test_single_row_sheet_and_max_parsed_chars_truncation() -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Single"
    ws.append(["ColA", "ColB"])
    buf = io.BytesIO()
    wb.save(buf)

    doc = await parse_document(buf.getvalue(), "single.xlsx")
    assert doc.markdown == "<!-- sheet: Single -->\n\n| ColA | ColB |\n|---|---|"
    assert doc.warnings == ()

    wb_long = openpyxl.Workbook()
    wb_long.active.append(["Header", "Value"])
    wb_long.active.append(["Key", "X" * 200])
    long_buf = io.BytesIO()
    wb_long.save(long_buf)

    truncated = await parse_document(
        long_buf.getvalue(),
        "long.xlsx",
        limits=ParseLimits(max_parsed_chars=40),
    )
    assert len(truncated.markdown) == 40
    assert any(w.code == "content_truncated" for w in truncated.warnings)


async def test_excel_nul_stripping_and_date_overflow_isolation() -> None:
    from unittest.mock import MagicMock

    import xlrd

    from app.services.documents.excel import _format_cell, _format_xlrd_cell

    assert "\x00" not in _format_cell("ab\x00cd")
    cell = MagicMock(spec=xlrd.sheet.Cell)
    cell.ctype = xlrd.XL_CELL_TEXT
    cell.value = "xy\x00z"
    assert _format_xlrd_cell(cell, 0) == "xyz"

    # Bad datetime strftime error is isolated to that cell
    class BadDate(datetime):
        def strftime(self, fmt: str) -> str:
            raise ValueError("bad date")

    assert _format_cell(BadDate(2026, 1, 1))


async def test_excel_sparse_dimension_raw_row_and_col_caps() -> None:
    # XLSX: wide sparse row exceeding max_raw_cols = max_excel_cols * 10
    wb_wide = openpyxl.Workbook()
    ws = wb_wide.active
    ws.cell(row=1, column=1, value="H1")
    ws.cell(row=1, column=25, value="   ")  # actual cell at col 25 -> len(row) == 25 > 20
    buf_wide = io.BytesIO()
    wb_wide.save(buf_wide)
    with pytest.raises(ExcelLimitExceededError):
        await parse_document(
            buf_wide.getvalue(),
            "wide.xlsx",
            limits=ParseLimits(max_excel_cols=2, max_excel_rows=10),
        )

    # XLS: ncols exceeding max_raw_cols = max_excel_cols * 10
    xls_wb = xlwt.Workbook()
    xls_ws = xls_wb.add_sheet("Wide")
    xls_ws.write(0, 0, "A")
    xls_ws.write(0, 24, "   ")  # ncols == 25 > 20
    xls_buf = io.BytesIO()
    xls_wb.save(xls_buf)
    with pytest.raises(ExcelLimitExceededError):
        await parse_document(
            xls_buf.getvalue(),
            "wide.xls",
            limits=ParseLimits(max_excel_cols=2, max_excel_rows=10),
        )

    # XLSX: raw row count exceeding max_raw_rows (patch _raw_caps to keep test fast)
    from unittest.mock import patch
    wb_tall = openpyxl.Workbook()
    wb_tall.active.cell(row=1, column=1, value="A")
    wb_tall.active.cell(row=20, column=1, value="   ")
    buf_tall = io.BytesIO()
    wb_tall.save(buf_tall)
    with patch("app.services.documents.excel._raw_caps", return_value=(10, 50)):
        with pytest.raises(ExcelLimitExceededError):
            await parse_document(buf_tall.getvalue(), "tall.xlsx")


async def test_xlsx_charts_merged_cells_uncached_formulas_and_embedded_images() -> None:
    from openpyxl.chart import BarChart, Reference
    from openpyxl.drawing.image import Image as XLImage
    from PIL import Image as PILImage

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Dashboard"
    # Horizontal merged header + vertical merged category
    ws["A1"] = "Summary"
    ws.merge_cells("A1:B1")
    ws["C1"] = "Notes"
    ws["A2"] = "Q1"
    ws["B2"] = 100
    ws["C2"] = "OK"
    ws["A3"] = "Q2"
    ws["B3"] = 250
    ws["C3"] = "=SUM(B2:B3)"  # uncached formula (no <v> saved by openpyxl)

    # Native bar chart referencing Dashboard data
    chart = BarChart()
    chart.title = "Quarterly Sales"
    data_ref = Reference(ws, min_col=2, min_row=1, max_row=3)
    cats_ref = Reference(ws, min_col=1, min_row=2, max_row=3)
    chart.add_data(data_ref, titles_from_data=True)
    chart.set_categories(cats_ref)
    ws.add_chart(chart, "E2")

    # Embedded PNG image + duplicate copy to verify sha256 deduplication
    png_buf1 = io.BytesIO()
    PILImage.new("RGB", (64, 48), (30, 140, 220)).save(png_buf1, format="PNG")
    png_bytes = png_buf1.getvalue()
    ws.add_image(XLImage(io.BytesIO(png_bytes)), "E15")
    ws.add_image(XLImage(io.BytesIO(png_bytes)), "H15")

    # Second sheet with a distinct image
    ws2 = wb.create_sheet("Visuals")
    ws2["A1"] = "Item"
    ws2["B1"] = "Count"
    ws2["A2"] = "Widgets"
    ws2["B2"] = 7
    png_buf2 = io.BytesIO()
    PILImage.new("RGB", (40, 40), (220, 60, 40)).save(png_buf2, format="PNG")
    ws2.add_image(XLImage(io.BytesIO(png_buf2.getvalue())), "D2")

    buf = io.BytesIO()
    wb.save(buf)

    doc = await parse_document(buf.getvalue(), "dashboard.xlsx")
    # Merged cell keeps value in top-left and stays clean
    assert "| Summary |  | Notes |" in doc.markdown
    assert "| Q1 | 100 | OK |" in doc.markdown
    # Uncached formula emits formula_no_cache warning on sheet 1
    assert any(w.code == "formula_no_cache" and w.pages == (1,) for w in doc.warnings)
    # Native chart rendered under Dashboard sheet
    assert "**Chart: Quarterly Sales (bar)**" in doc.markdown
    assert "| Q1 | 100 |" in doc.markdown
    assert "| Q2 | 250 |" in doc.markdown
    # Embedded images deduplicated by sha256 (2 unique images, referenced in markdown)
    assert len(doc.images) == 2
    assert doc.images[0].id == "img-1"
    assert doc.images[0].page == 1
    assert doc.images[0].role == "embedded"
    assert doc.images[1].id == "img-2"
    assert doc.images[1].page == 2
    assert "](doc-image://img-1)" in doc.markdown
    assert "](doc-image://img-2)" in doc.markdown
    assert doc.metadata["image_count"] == 2


async def test_xlsx_chart_warnings_and_image_limit_and_stale_merge_cleanup() -> None:
    from openpyxl.drawing.image import Image as XLImage
    from PIL import Image as PILImage

    # 1. Image limit enforcement
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Pics"
    ws["A1"] = "Label"
    for idx in range(3):
        b = io.BytesIO()
        PILImage.new("RGB", (32, 32), (idx * 80, 40, 120)).save(b, format="PNG")
        ws.add_image(XLImage(io.BytesIO(b.getvalue())), f"C{idx + 1}")
    buf = io.BytesIO()
    wb.save(buf)

    limited = await parse_document(buf.getvalue(), "pics.xlsx", limits=ParseLimits(max_images=2))
    assert len(limited.images) == 2
    assert any(w.code == "images_limit_reached" for w in limited.warnings)

    # 2. Unparsed chart XML + stale duplicate inside merged cell range cleaned to top-left only
    base_wb = openpyxl.Workbook()
    base_ws = base_wb.active
    base_ws.title = "Sheet1"
    base_ws.append(["MergedTitle", "StaleDup", "ColC"])
    base_ws.append(["Left", "Mid", "Right"])
    base_buf = io.BytesIO()
    base_wb.save(base_buf)

    sheet_xml = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        b'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        b"<sheetData>"
        b'<row r="1">'
        b'<c r="A1" t="inlineStr"><is><t>MergedTitle</t></is></c>'
        b'<c r="B1" t="inlineStr"><is><t>StaleDup</t></is></c>'
        b'<c r="C1" t="inlineStr"><is><t>ColC</t></is></c>'
        b"</row>"
        b'<row r="2">'
        b'<c r="A2" t="inlineStr"><is><t>Left</t></is></c>'
        b'<c r="B2" t="inlineStr"><is><t>Mid</t></is></c>'
        b'<c r="C2" t="inlineStr"><is><t>Right</t></is></c>'
        b"</row>"
        b"</sheetData>"
        b'<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>'
        b'<drawing r:id="rDrw1"/>'
        b"</worksheet>"
    )
    sheet_rels = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rDrw1" '
        b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" '
        b'Target="../drawings/drawing1.xml"/>'
        b"</Relationships>"
    )
    drawing_xml = (
        b'<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" '
        b'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" '
        b'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        b'<xdr:twoCellAnchor><xdr:graphicFrame><c:chart r:id="rBadChart"/></xdr:graphicFrame></xdr:twoCellAnchor>'
        b'<xdr:twoCellAnchor><xdr:graphicFrame><c:chart r:id="rGoodChart"/></xdr:graphicFrame></xdr:twoCellAnchor>'
        b"</xdr:wsDr>"
    )
    drawing_rels = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rBadChart" '
        b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" '
        b'Target="../charts/chart1.xml"/>'
        b'<Relationship Id="rGoodChart" '
        b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" '
        b'Target="../charts/chart2.xml"/>'
        b"</Relationships>"
    )
    bad_chart = b'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea/></c:chart></c:chartSpace>'
    trunc_chart = (
        b'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        b"<c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Val</c:v></c:tx>"
        b'<c:cat><c:strRef><c:strCache><c:ptCount val="3"/>'
        b'<c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt><c:pt idx="2"><c:v>C</c:v></c:pt>'
        b"</c:strCache></c:strRef></c:cat>"
        b'<c:val><c:numRef><c:numCache><c:ptCount val="3"/>'
        b'<c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt>'
        b"</c:numCache></c:numRef></c:val>"
        b"</c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>"
    )
    zbuf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(base_buf.getvalue()), "r") as zin, zipfile.ZipFile(
        zbuf, "w", compression=zipfile.ZIP_DEFLATED
    ) as zout:
        for item in zin.infolist():
            if item.filename == "xl/worksheets/sheet1.xml":
                zout.writestr(item.filename, sheet_xml)
            else:
                zout.writestr(item.filename, zin.read(item.filename))
        zout.writestr("xl/worksheets/_rels/sheet1.xml.rels", sheet_rels)
        zout.writestr("xl/drawings/drawing1.xml", drawing_xml)
        zout.writestr("xl/drawings/_rels/drawing1.xml.rels", drawing_rels)
        zout.writestr("xl/charts/chart1.xml", bad_chart)
        zout.writestr("xl/charts/chart2.xml", trunc_chart)

    parsed = await parse_document(
        zbuf.getvalue(), "merge_and_bad_chart.xlsx", limits=ParseLimits(max_chart_points=1)
    )
    assert "| MergedTitle |  | ColC |" in parsed.markdown
    assert "StaleDup" not in parsed.markdown
    assert any(w.code == "chart_unparsed" and w.pages == (1,) for w in parsed.warnings)
    assert any(w.code == "chart_truncated" and w.pages == (1,) for w in parsed.warnings)
    assert "| A | 1 |" in parsed.markdown
    assert "| B | 2 |" not in parsed.markdown


async def test_xlsx_row_indexed_merges_and_chart_only_sheet_warning() -> None:
    import time

    from app.services.documents.excel_ooxml import (
        _is_merged_non_origin,
        _MergeRowTracker,
    )

    # Sweep-line merge tracker answers per-row lookups without expanding rows into memory
    tracker = _MergeRowTracker(((1, 1, 1_048_576, 2), (5, 3, 5, 4)), max_row=10)
    assert tracker.merge_count == 2
    r1 = tracker.active_for_row(1)
    assert _is_merged_non_origin(1, 1, r1) is False
    assert _is_merged_non_origin(1, 2, r1) is True
    assert _is_merged_non_origin(2, 1, tracker.active_for_row(2)) is True
    r5 = tracker.active_for_row(5)
    assert _is_merged_non_origin(5, 4, r5) is True
    assert _is_merged_non_origin(5, 5, r5) is False
    # Non-monotonic lookup resets cleanly
    assert _is_merged_non_origin(1, 1, tracker.active_for_row(1)) is False

    # Adversarial 10k merge ranges spanning 10k rows must stay O(M) memory and fast
    t0 = time.perf_counter()
    adv_merges = tuple((1, i + 1, 10_000, i + 1) for i in range(10_000))
    adv_tracker = _MergeRowTracker(adv_merges, max_row=10_000)
    assert adv_tracker.merge_count == 10_000
    assert _is_merged_non_origin(1, 1, adv_tracker.active_for_row(1)) is False
    assert _is_merged_non_origin(10_000, 1, adv_tracker.active_for_row(10_000)) is True
    assert adv_tracker.active_for_row(10_001) == []
    assert time.perf_counter() - t0 < 1.0

    # Sheet 1 has ONLY an unparsed chart (grid=None), sheet 2 has data -> chart_unparsed MUST be kept
    wb = openpyxl.Workbook()
    ws1 = wb.active
    ws1.title = "ChartOnly"
    ws2 = wb.create_sheet("Data")
    ws2.append(["Key", "Val"])
    ws2.append(["x", 1])
    base_buf = io.BytesIO()
    wb.save(base_buf)

    sheet1_xml = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        b'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        b"<sheetData/>"
        b'<drawing r:id="rDr1"/>'
        b"</worksheet>"
    )
    sheet1_rels = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rDr1" '
        b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" '
        b'Target="../drawings/drawing1.xml"/>'
        b"</Relationships>"
    )
    drawing_xml = (
        b'<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" '
        b'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" '
        b'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        b'<xdr:twoCellAnchor><xdr:graphicFrame><c:chart r:id="rBad"/></xdr:graphicFrame></xdr:twoCellAnchor>'
        b"</xdr:wsDr>"
    )
    drawing_rels = (
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rBad" '
        b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" '
        b'Target="../charts/chart1.xml"/>'
        b"</Relationships>"
    )
    bad_chart = b'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea/></c:chart></c:chartSpace>'
    zbuf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(base_buf.getvalue()), "r") as zin, zipfile.ZipFile(
        zbuf, "w", compression=zipfile.ZIP_DEFLATED
    ) as zout:
        for item in zin.infolist():
            if item.filename == "xl/worksheets/sheet1.xml":
                zout.writestr(item.filename, sheet1_xml)
            else:
                zout.writestr(item.filename, zin.read(item.filename))
        zout.writestr("xl/worksheets/_rels/sheet1.xml.rels", sheet1_rels)
        zout.writestr("xl/drawings/drawing1.xml", drawing_xml)
        zout.writestr("xl/drawings/_rels/drawing1.xml.rels", drawing_rels)
        zout.writestr("xl/charts/chart1.xml", bad_chart)

    parsed = await parse_document(zbuf.getvalue(), "chart_only.xlsx")
    assert any(w.code == "chart_unparsed" for w in parsed.warnings)
    assert "| Key | Val |" in parsed.markdown
