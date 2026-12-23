"""Excel (.xlsx via openpyxl, .xls via xlrd) extractor with strict limits, charts, images, and GFM tables."""

from __future__ import annotations

import asyncio
import io
import math
import re
import zipfile
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any, Literal

import openpyxl
import xlrd
from openpyxl.utils.exceptions import InvalidFileException

from .charts import _EmbeddedWorkbookReader
from .excel_ooxml import (
    _extract_xlsx_drawing_assets,
    _inspect_xlsx_sheet_xml,
    _is_merged_non_origin,
    _map_xlsx_sheet_paths,
    _MergeRowTracker,
    _XlsxImageCollector,
)
from .security import open_safe_zip
from .tables import md_cell
from .types import (
    DocumentCorruptError,
    DocumentEncryptedError,
    EmptyDocumentError,
    ExcelLimitExceededError,
    ExtractedImage,
    PageContent,
    ParsedDocument,
    ParseLimits,
    ParseWarning,
    ZipBombError,
    truncate_markdown,
)

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")


def _sanitize_sheet_name(name: str) -> str:
    cleaned = _CONTROL_CHARS_RE.sub(" ", name or "").replace("-->", "—>").strip()
    return cleaned or "Лист"


def _format_number(value: float) -> str:
    if math.isnan(value) or math.isinf(value):
        return str(value)
    if value.is_integer() and abs(value) < 1e15:
        return str(int(value))
    abs_val = abs(value)
    if 1e-6 <= abs_val < 1e15:
        return f"{value:.10f}".rstrip("0").rstrip(".") or "0"
    return f"{value:.12g}"


def _format_cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return _format_number(value)
    if isinstance(value, datetime):
        try:
            if (value.hour, value.minute, value.second, value.microsecond) == (0, 0, 0, 0):
                return value.strftime("%Y-%m-%d")
            return value.strftime("%Y-%m-%d %H:%M:%S")
        except (ValueError, OverflowError):
            return str(value).replace("\x00", "").strip()
    if isinstance(value, date):
        try:
            return value.strftime("%Y-%m-%d")
        except (ValueError, OverflowError):
            return str(value).replace("\x00", "").strip()
    if isinstance(value, time):
        try:
            return value.strftime("%H:%M:%S")
        except (ValueError, OverflowError):
            return str(value).replace("\x00", "").strip()
    return str(value).replace("\x00", "").strip()


def _format_xlrd_cell(cell: xlrd.sheet.Cell, datemode: int) -> str:
    ctype = cell.ctype
    if ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK):
        return ""
    if ctype == xlrd.XL_CELL_TEXT:
        return str(cell.value).replace("\x00", "").strip()
    if ctype == xlrd.XL_CELL_NUMBER:
        return _format_number(float(cell.value))
    if ctype == xlrd.XL_CELL_BOOLEAN:
        return "TRUE" if cell.value else "FALSE"
    if ctype == xlrd.XL_CELL_DATE:
        try:
            dt = xlrd.xldate_as_datetime(cell.value, datemode)
        except (ValueError, OverflowError):
            return _format_number(float(cell.value))
        return _format_cell(dt)
    if ctype == xlrd.XL_CELL_ERROR:
        return xlrd.error_text_from_code.get(cell.value, f"#ERR{cell.value}")
    return str(cell.value).replace("\x00", "").strip()


def _collect_sheet_grid(
    rows_iter: Iterable[Sequence[str]],
    *,
    sheet_name: str,
    limits: ParseLimits,
) -> list[list[str]] | None:
    """Keep non-empty rows and columns while rejecting sheets exceeding row or column caps."""
    sparse_rows: list[dict[int, str]] = []
    used_cols: set[int] = set()

    for formatted in rows_iter:
        row_map: dict[int, str] = {}
        for idx, text in enumerate(formatted):
            if text:
                row_map[idx] = text
        if not row_map:
            continue
        if len(row_map) > limits.max_excel_cols:
            raise ExcelLimitExceededError(
                f"Sheet '{sheet_name}' exceeds max columns ({limits.max_excel_cols})."
            )
        used_cols.update(row_map)
        if len(used_cols) > limits.max_excel_cols:
            raise ExcelLimitExceededError(
                f"Sheet '{sheet_name}' exceeds max columns ({limits.max_excel_cols})."
            )
        sparse_rows.append(row_map)
        if len(sparse_rows) > limits.max_excel_rows:
            raise ExcelLimitExceededError(
                f"Sheet '{sheet_name}' exceeds max rows ({limits.max_excel_rows})."
            )

    if not sparse_rows:
        return None
    kept_cols = sorted(used_cols)
    return [[row_map.get(col_idx, "") for col_idx in kept_cols] for row_map in sparse_rows]


def _render_gfm_table(rows: list[list[str]]) -> str:
    """Render normalized rows directly as a GFM Markdown table without layout heuristics."""
    cols = len(rows[0])
    header = rows[0]
    body = rows[1:]
    lines = [
        "| " + " | ".join(md_cell(c) for c in header) + " |",
        "|" + "|".join(["---"] * cols) + "|",
    ]
    for row in body:
        lines.append("| " + " | ".join(md_cell(c) for c in row) + " |")
    return "\n".join(lines)


@dataclass(frozen=True)
class _SheetSection:
    name: str
    grid: list[list[str]] | None
    extra_blocks: tuple[str, ...] = ()


def _finalize_sheets(
    fmt: Literal["xlsx", "xls"],
    sheets: list[_SheetSection],
    *,
    skipped_hidden: int,
    limits: ParseLimits,
    images: tuple[ExtractedImage, ...] = (),
    extra_warnings: list[ParseWarning] | None = None,
) -> ParsedDocument:
    if not sheets:
        raise EmptyDocumentError("Excel workbook contains no non-empty visible sheets.")

    pages: list[PageContent] = []
    sheet_names: list[str] = []
    for index, section in enumerate(sheets, start=1):
        safe_name = _sanitize_sheet_name(section.name)
        sheet_names.append(safe_name)
        parts: list[str] = [f"<!-- sheet: {safe_name} -->"]
        if section.grid is not None:
            parts.append(_render_gfm_table(section.grid))
        parts.extend(section.extra_blocks)
        block = "\n\n".join(parts)
        pages.append(PageContent(page_number=index, markdown=block, status="ok"))

    full_markdown = "\n\n".join(page.markdown for page in pages)
    warnings: list[ParseWarning] = list(extra_warnings or ())
    markdown = truncate_markdown(full_markdown, limits, warnings)
    return ParsedDocument(
        format=fmt,
        markdown=markdown,
        pages=tuple(pages),
        page_count=len(pages),
        char_count=len(markdown),
        warnings=tuple(warnings),
        images=images,
        metadata={
            "sheet_names": sheet_names,
            "sheet_count": len(pages),
            "skipped_hidden_sheets": skipped_hidden,
            "image_count": len(images),
        },
    )


def _is_encrypted_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "encrypted" in msg or "password" in msg


def _raw_caps(limits: ParseLimits) -> tuple[int, int]:
    """Return hard (max_raw_rows, max_raw_cols) caps to defeat sparse-dimension DoS."""
    return max(limits.max_excel_rows * 20, 10_000), limits.max_excel_cols * 10


def _iter_xlsx_rows(
    ws: Any,
    *,
    sheet_name: str,
    max_raw_rows: int,
    max_raw_cols: int,
    merges: tuple[tuple[int, int, int, int], ...] = (),
) -> Iterable[Sequence[str]]:
    ws.reset_dimensions()
    merge_tracker = _MergeRowTracker(merges, max_row=max_raw_rows) if merges else None
    for raw_row_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
        if raw_row_idx > max_raw_rows:
            raise ExcelLimitExceededError(
                f"Sheet '{sheet_name}' exceeds max scanned rows ({max_raw_rows})."
            )
        if len(row) > max_raw_cols:
            raise ExcelLimitExceededError(
                f"Sheet '{sheet_name}' exceeds max scanned columns ({max_raw_cols})."
            )
        if any(v is not None for v in row):
            row_merges = (
                merge_tracker.active_for_row(raw_row_idx) if merge_tracker is not None else ()
            )
            if row_merges:
                yield [
                    ""
                    if v is None or _is_merged_non_origin(raw_row_idx, c_idx, row_merges)
                    else _format_cell(v)
                    for c_idx, v in enumerate(row, start=1)
                ]
            else:
                yield [_format_cell(v) for v in row]
        else:
            yield ()


def _parse_xlsx_sync(data: bytes, limits: ParseLimits) -> ParsedDocument:
    img_collector = _XlsxImageCollector(limits=limits)
    warnings: list[ParseWarning] = []
    uncached_formula_pages: list[int] = []
    any_uncached_formula = False
    chart_truncated_pages: list[int] = []
    chart_unparsed_pages: list[int] = []
    seen_charts: set[str] = set()

    with open_safe_zip(data) as zf:
        wb = None
        try:
            wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        except Exception as exc:
            if _is_encrypted_error(exc):
                raise DocumentEncryptedError(f"Encrypted XLSX workbook: {exc}") from exc
            if isinstance(exc, (zipfile.BadZipFile, InvalidFileException, KeyError, ValueError, OSError)):
                raise DocumentCorruptError(f"Invalid or corrupted XLSX workbook: {exc}") from exc
            raise DocumentCorruptError(f"Failed to open XLSX workbook: {exc}") from exc

        workbook_reader = _EmbeddedWorkbookReader(data)
        try:
            visible_sheets = [ws for ws in wb.worksheets if ws.sheet_state == "visible"]
            skipped_hidden = len(wb.worksheets) - len(visible_sheets)
            if len(visible_sheets) > limits.max_excel_sheets:
                raise ExcelLimitExceededError(
                    f"Workbook has {len(visible_sheets)} visible sheets (limit: {limits.max_excel_sheets})."
                )

            max_raw_rows, max_raw_cols = _raw_caps(limits)
            collected: list[_SheetSection] = []

            zip_names = set(zf.namelist())
            zip_names_lower = {name.lower(): name for name in zip_names}
            sheet_paths = _map_xlsx_sheet_paths(zf, zip_names, zip_names_lower)

            for ws in visible_sheets:
                extras = _inspect_xlsx_sheet_xml(
                    zf, zip_names, zip_names_lower, sheet_paths.get(ws.title)
                )
                rows_iter = _iter_xlsx_rows(
                    ws,
                    sheet_name=ws.title,
                    max_raw_rows=max_raw_rows,
                    max_raw_cols=max_raw_cols,
                    merges=extras.merges,
                )
                grid = _collect_sheet_grid(rows_iter, sheet_name=ws.title, limits=limits)
                next_page_num = len(collected) + 1
                chart_blocks, image_blocks, c_trunc, c_unparsed = _extract_xlsx_drawing_assets(
                    zf,
                    zip_names,
                    zip_names_lower,
                    extras.drawing_paths,
                    workbook_bytes=data,
                    workbook_reader=workbook_reader,
                    sheet_page=next_page_num,
                    limits=limits,
                    img_collector=img_collector,
                    seen_charts=seen_charts,
                )
                extra_blocks = tuple([*chart_blocks, *image_blocks])
                if grid is not None or extra_blocks:
                    collected.append(_SheetSection(ws.title, grid, extra_blocks))
                    if extras.has_uncached_formula:
                        any_uncached_formula = True
                        uncached_formula_pages.append(next_page_num)
                elif extras.has_uncached_formula:
                    any_uncached_formula = True
                if c_trunc:
                    chart_truncated_pages.append(next_page_num)
                if c_unparsed:
                    chart_unparsed_pages.append(next_page_num)
        except (ExcelLimitExceededError, DocumentEncryptedError, ZipBombError):
            raise
        except Exception as exc:
            if _is_encrypted_error(exc):
                raise DocumentEncryptedError(f"Encrypted XLSX workbook: {exc}") from exc
            raise DocumentCorruptError(f"Failed to read XLSX workbook: {exc}") from exc
        finally:
            workbook_reader.close()
            wb.close()

    if any_uncached_formula:
        warnings.append(
            ParseWarning(
                code="formula_no_cache",
                message=(
                    f"Formula cells without cached values were detected on sheets: {uncached_formula_pages}."
                    if uncached_formula_pages
                    else "Formula cells without cached values were detected."
                ),
                pages=tuple(uncached_formula_pages),
            )
        )
    if chart_truncated_pages:
        warnings.append(
            ParseWarning(
                code="chart_truncated",
                message=f"Charts were truncated to limits on sheets: {chart_truncated_pages}.",
                pages=tuple(chart_truncated_pages),
            )
        )
    if chart_unparsed_pages:
        warnings.append(
            ParseWarning(
                code="chart_unparsed",
                message=f"Charts could not be parsed on sheets: {chart_unparsed_pages}.",
                pages=tuple(chart_unparsed_pages),
            )
        )
    if img_collector.limit_warned:
        warnings.append(
            ParseWarning(
                code="images_limit_reached",
                message=(
                    f"Embedded image limit ({limits.max_images}) reached; "
                    "extra images were skipped."
                ),
            )
        )

    return _finalize_sheets(
        "xlsx",
        collected,
        skipped_hidden=skipped_hidden,
        limits=limits,
        images=tuple(img_collector.images),
        extra_warnings=warnings,
    )


def _parse_xls_sync(data: bytes, limits: ParseLimits) -> ParsedDocument:
    wb = None
    try:
        wb = xlrd.open_workbook(file_contents=data)
    except Exception as exc:
        if _is_encrypted_error(exc):
            raise DocumentEncryptedError(f"Encrypted XLS workbook: {exc}") from exc
        raise DocumentCorruptError(f"Invalid or corrupted XLS workbook: {exc}") from exc

    try:
        visible_sheets = [sheet for sheet in wb.sheets() if sheet.visibility == 0]
        skipped_hidden = wb.nsheets - len(visible_sheets)
        if len(visible_sheets) > limits.max_excel_sheets:
            raise ExcelLimitExceededError(
                f"Workbook has {len(visible_sheets)} visible sheets (limit: {limits.max_excel_sheets})."
            )

        max_raw_rows, max_raw_cols = _raw_caps(limits)
        collected: list[_SheetSection] = []
        for sheet in visible_sheets:
            if sheet.nrows > max_raw_rows:
                raise ExcelLimitExceededError(
                    f"Sheet '{sheet.name}' exceeds max scanned rows ({max_raw_rows})."
                )
            if sheet.ncols > max_raw_cols:
                raise ExcelLimitExceededError(
                    f"Sheet '{sheet.name}' exceeds max scanned columns ({max_raw_cols})."
                )
            rows_iter = (
                [_format_xlrd_cell(cell, wb.datemode) for cell in sheet.row(row_idx)]
                for row_idx in range(sheet.nrows)
            )
            grid = _collect_sheet_grid(rows_iter, sheet_name=sheet.name, limits=limits)
            if grid is not None:
                collected.append(_SheetSection(sheet.name, grid))
    except (ExcelLimitExceededError, DocumentEncryptedError, ZipBombError):
        raise
    except Exception as exc:
        if _is_encrypted_error(exc):
            raise DocumentEncryptedError(f"Encrypted XLS workbook: {exc}") from exc
        raise DocumentCorruptError(f"Failed to read XLS workbook: {exc}") from exc
    finally:
        wb.release_resources()

    return _finalize_sheets("xls", collected, skipped_hidden=skipped_hidden, limits=limits)


class ExcelExtractor:
    def __init__(self, fmt: Literal["xlsx", "xls"]) -> None:
        self._fmt = fmt

    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        del filename
        if self._fmt == "xlsx":
            return await asyncio.to_thread(_parse_xlsx_sync, data, limits)
        return await asyncio.to_thread(_parse_xls_sync, data, limits)
