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
    from app.services.documents.excel import _format_cell, _format_xlrd_cell
    import xlrd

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
