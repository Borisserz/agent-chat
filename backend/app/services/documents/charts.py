"""Pure safe-lxml OOXML chart parser and Markdown renderer shared by PPTX, DOCX, and XLSX."""

from __future__ import annotations

import io
import logging
import math
import re
from dataclasses import dataclass
from typing import Any

import openpyxl
from lxml import etree
from openpyxl.utils import column_index_from_string

from .security import (
    MAX_ZIP_UNCOMPRESSED_BYTES,
    _check_xml_no_dtd,
    _looks_like_xml,
    open_safe_zip,
    safe_read_zip_member,
    safe_xml_frombytes,
)
from .tables import md_cell
from .types import DocumentCorruptError, ZipBombError
from .utils import safe_int, xml_local_name

logger = logging.getLogger(__name__)

_C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_NS = {"c": _C, "a": _A}

_PLOT_TYPES: dict[str, str] = {
    "barChart": "bar",
    "bar3DChart": "bar",
    "lineChart": "line",
    "line3DChart": "line",
    "pieChart": "pie",
    "pie3DChart": "pie",
    "ofPieChart": "pie",
    "areaChart": "area",
    "area3DChart": "area",
    "scatterChart": "scatter",
    "doughnutChart": "doughnut",
    "radarChart": "radar",
    "bubbleChart": "bubble",
}

# Matches Excel range references like Sheet1!$A$2:$A$5 or 'Sales ''24'!$B$1:$D$1
_FORMULA_RANGE_RE = re.compile(
    r"^(?:'((?:[^']|'')+)'|([^'!]+))!"
    r"\$?([A-Za-z]{1,3})\$?(\d+)"
    r"(?::\$?([A-Za-z]{1,3})\$?(\d+))?$"
)
_QUOTED_FORMAT_SEGMENT_RE = re.compile(r'"[^"]*"')
_MAX_XLSX_MEMBER_BYTES = 10 * 1024 * 1024
_MAX_FORMULA_CELLS = 2_000


@dataclass(frozen=True)
class ChartSeries:
    name: str
    values: tuple[str, ...]


@dataclass(frozen=True)
class ChartData:
    chart_type: str
    title: str
    categories: tuple[str, ...]
    series: tuple[ChartSeries, ...]
    truncated: bool = False


class _EmbeddedWorkbookReader:
    """Lazy, security-validated openpyxl reader for resolving chart c:f range references."""

    def __init__(self, xlsx_bytes: bytes | None, *, skip_validation: bool = False) -> None:
        self._raw = xlsx_bytes
        self._skip_validation = skip_validation
        self._wb: openpyxl.Workbook | None = None
        self._failed = False

    def _ensure_loaded(self) -> openpyxl.Workbook | None:
        if self._wb is not None:
            return self._wb
        if self._failed or not self._raw:
            return None
        try:
            if not self._skip_validation:
                self._validate_embedded_xlsx(self._raw)
            self._wb = openpyxl.load_workbook(
                io.BytesIO(self._raw), read_only=True, data_only=True
            )
            return self._wb
        except ZipBombError:
            raise
        except Exception as exc:
            logger.debug("Failed to load embedded chart workbook: %s", exc)
            self._failed = True
            return None

    @staticmethod
    def _validate_embedded_xlsx(raw: bytes) -> None:
        with open_safe_zip(raw) as zf:
            remaining = MAX_ZIP_UNCOMPRESSED_BYTES
            for info in zf.infolist():
                cap = min(_MAX_XLSX_MEMBER_BYTES, remaining)
                if cap <= 0:
                    raise ZipBombError("Embedded chart workbook exceeds uncompressed limit.")
                member_bytes = safe_read_zip_member(zf, info, max_bytes=cap)
                remaining -= len(member_bytes)
                if _looks_like_xml(info.filename, member_bytes):
                    _check_xml_no_dtd(member_bytes)

    def read_range(self, formula: str, *, max_points: int) -> tuple[list[str], bool]:
        """Resolve an Excel A1 range formula into formatted cell strings and truncation flag."""
        parsed = _parse_range_formula(formula)
        if parsed is None:
            return [], False
        sheet_name, c1, r1, c2, r2 = parsed
        wb = self._ensure_loaded()
        if wb is None or sheet_name not in wb.sheetnames:
            return [], False

        ws = wb[sheet_name]
        min_col, max_col = min(c1, c2), max(c1, c2)
        min_row, max_row = min(r1, r2), max(r1, r2)
        width = max_col - min_col + 1
        height = max_row - min_row + 1
        total_cells = width * height
        if total_cells <= 0:
            return [], False

        limit = min(max(max_points, 1), _MAX_FORMULA_CELLS)
        truncated = total_cells > max_points

        # Cap iteration bounds so huge formulas like A1:A1048576 stay fast and bounded.
        if width == 1 and height > limit:
            max_row = min_row + limit - 1
        elif height == 1 and width > limit:
            max_col = min_col + limit - 1
        elif total_cells > _MAX_FORMULA_CELLS:
            max_rows_allowed = max(1, limit // max(width, 1))
            max_row = min(max_row, min_row + max_rows_allowed - 1)
            truncated = True

        values: list[str] = []
        for row in ws.iter_rows(
            min_row=min_row,
            max_row=max_row,
            min_col=min_col,
            max_col=max_col,
            values_only=True,
        ):
            for cell in row:
                if len(values) >= max_points:
                    return values, True
                values.append(_format_xlsx_cell(cell))
        return values, truncated

    def close(self) -> None:
        if self._wb is not None:
            try:
                self._wb.close()
            except Exception as exc:
                logger.debug("Failed to close embedded chart workbook: %s", exc)
            self._wb = None


def _parse_range_formula(formula: str) -> tuple[str, int, int, int, int] | None:
    match = _FORMULA_RANGE_RE.match(formula.strip().lstrip("="))
    if not match:
        return None
    quoted_sheet, plain_sheet, col1_s, row1_s, col2_s, row2_s = match.groups()
    sheet = quoted_sheet.replace("''", "'") if quoted_sheet is not None else plain_sheet
    try:
        c1 = column_index_from_string(col1_s.upper())
        r1 = int(row1_s)
        c2 = column_index_from_string(col2_s.upper()) if col2_s else c1
        r2 = int(row2_s) if row2_s else r1
    except ValueError:
        return None
    if r1 <= 0 or r2 <= 0 or c1 <= 0 or c2 <= 0:
        return None
    return sheet, c1, r1, c2, r2


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _format_xlsx_cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return _format_numeric_float(value, is_percent=False)
    return _clean_text(str(value))


def _is_percent_format(format_code: str | None) -> bool:
    return bool(format_code) and "%" in _QUOTED_FORMAT_SEGMENT_RE.sub("", format_code or "")


def _format_numeric_float(val: float, *, is_percent: bool) -> str:
    if not math.isfinite(val):
        return ""
    if is_percent:
        formatted = _format_numeric_float(val * 100.0, is_percent=False)
        return f"{formatted}%" if formatted else ""
    if val == 0.0:
        return "0"
    abs_v = abs(val)
    if abs_v >= 1e15 or abs_v < 1e-6:
        return f"{val:g}"
    rendered = f"{val:.10f}".rstrip("0").rstrip(".")
    return "0" if rendered == "-0" else rendered


def _format_chart_value(raw: str, format_code: str | None = None) -> str:
    text = _clean_text(raw)
    if not text:
        return ""
    is_pct = _is_percent_format(format_code)
    if not is_pct and re.fullmatch(r"[+-]?\d+", text):
        return text
    try:
        val = float(text)
    except ValueError:
        return text
    return _format_numeric_float(val, is_percent=is_pct)


def _read_indexed_pts(
    parent: etree._Element,
    *,
    max_points: int,
    numeric: bool = False,
    format_code: str | None = None,
    skip_empty: bool = False,
) -> tuple[dict[int, str], int, bool]:
    """Read c:pt/@idx -> c:v entries under parent, enforcing OOM-safe max_points bounds."""
    by_idx: dict[int, str] = {}
    max_seen_idx = -1
    truncated = False
    for seq_idx, pt in enumerate(parent.findall("c:pt", _NS)):
        idx = safe_int(pt.get("idx"), seq_idx)
        if idx < 0:
            continue
        if idx >= max_points:
            truncated = True
            continue
        v_el = pt.find("c:v", _NS)
        raw_val = v_el.text if v_el is not None and v_el.text is not None else ""
        val = _format_chart_value(raw_val, format_code) if numeric else _clean_text(raw_val)
        if not skip_empty or val:
            by_idx[idx] = val
        if idx > max_seen_idx:
            max_seen_idx = idx
    return by_idx, max_seen_idx, truncated


def _declared_pt_count(container: etree._Element, max_points: int) -> tuple[int, bool]:
    pt_count_el = container.find("c:ptCount", _NS)
    declared = safe_int(pt_count_el.get("val") if pt_count_el is not None else None, 0)
    return declared, declared > max_points


def _extract_pt_container(
    container: etree._Element, *, max_points: int, numeric: bool = False
) -> tuple[list[str], bool]:
    """Extract indexed c:pt/c:v items from strCache/numCache/strLit/numLit."""
    format_code_el = container.find("c:formatCode", _NS) if numeric else None
    format_code = (
        format_code_el.text.strip()
        if format_code_el is not None and format_code_el.text
        else None
    )
    declared, trunc_count = _declared_pt_count(container, max_points)
    by_idx, max_seen, trunc_pts = _read_indexed_pts(
        container, max_points=max_points, numeric=numeric, format_code=format_code
    )
    truncated = trunc_count or trunc_pts
    if max_seen < 0:
        return [], truncated
    length = min(max(max_seen + 1, min(declared, max_points)), max_points)
    return [by_idx.get(i, "") for i in range(length)], truncated


def _extract_multi_lvl_str_cache(
    cache: etree._Element, *, max_points: int
) -> tuple[list[str], bool]:
    """Extract hierarchical category labels from c:multiLvlStrCache."""
    declared, truncated = _declared_pt_count(cache, max_points)
    levels: list[dict[int, str]] = []
    max_seen = -1
    for lvl in cache.findall("c:lvl", _NS):
        lvl_map, lvl_max, lvl_trunc = _read_indexed_pts(
            lvl, max_points=max_points, skip_empty=True
        )
        truncated = truncated or lvl_trunc
        if lvl_max > max_seen:
            max_seen = lvl_max
        if lvl_map:
            levels.append(lvl_map)

    if max_seen < 0:
        return [], truncated

    length = min(max(max_seen + 1, min(declared, max_points)), max_points)
    # In OOXML, levels are innermost-first; outer levels carry forward group names.
    outer_to_inner = list(reversed(levels))
    active_outer = [""] * len(outer_to_inner)
    result: list[str] = []
    for i in range(length):
        parts: list[str] = []
        for lvl_idx, lvl_map in enumerate(outer_to_inner):
            is_innermost = lvl_idx == len(outer_to_inner) - 1
            if i in lvl_map:
                active_outer[lvl_idx] = lvl_map[i]
                parts.append(lvl_map[i])
            elif not is_innermost and active_outer[lvl_idx]:
                parts.append(active_outer[lvl_idx])
        result.append(" / ".join(parts))
    return result, truncated


def _extract_data_ref(
    parent: etree._Element | None,
    *,
    max_points: int,
    workbook: _EmbeddedWorkbookReader,
    prefer_numeric: bool = False,
) -> tuple[list[str], bool]:
    """Extract a vector of strings from c:cat, c:val, c:xVal, c:yVal, or c:bubbleSize."""
    if parent is None:
        return [], False

    ml_ref = parent.find("c:multiLvlStrRef", _NS)
    if ml_ref is not None:
        ml_cache = ml_ref.find("c:multiLvlStrCache", _NS)
        if ml_cache is not None:
            vals, trunc = _extract_multi_lvl_str_cache(ml_cache, max_points=max_points)
            if vals:
                return vals, trunc
        f_el = ml_ref.find("c:f", _NS)
        if f_el is not None and f_el.text:
            return workbook.read_range(f_el.text, max_points=max_points)

    num_specs = (("c:numRef", "c:numCache", True), ("c:numLit", "", True))
    str_specs = (("c:strRef", "c:strCache", False), ("c:strLit", "", False))
    ordered_specs = (num_specs + str_specs) if prefer_numeric else (str_specs + num_specs)

    fallback_formula: str | None = None
    for ref_tag, cache_tag, is_num in ordered_specs:
        el = parent.find(ref_tag, _NS)
        if el is None:
            continue
        target = el.find(cache_tag, _NS) if cache_tag else el
        if target is not None:
            vals, trunc = _extract_pt_container(target, max_points=max_points, numeric=is_num)
            if vals:
                return vals, trunc
        if cache_tag and fallback_formula is None:
            f_el = el.find("c:f", _NS)
            if f_el is not None and f_el.text:
                fallback_formula = f_el.text

    if fallback_formula:
        return workbook.read_range(fallback_formula, max_points=max_points)
    return [], False


def _extract_tx_text(
    tx_el: etree._Element | None,
    workbook: _EmbeddedWorkbookReader,
    *,
    max_points: int = 10,
) -> str:
    """Extract plain text from a c:tx element (c:rich, c:strRef/c:strCache/c:f, or c:v)."""
    if tx_el is None:
        return ""
    rich = tx_el.find("c:rich", _NS)
    if rich is not None:
        paragraphs = [
            _clean_text("".join(t.text for t in p.findall(".//a:t", _NS) if t.text))
            for p in rich.findall("a:p", _NS)
        ]
        return " ".join(p for p in paragraphs if p)
    v_el = tx_el.find("c:v", _NS)
    if v_el is not None and v_el.text and _clean_text(v_el.text):
        return _clean_text(v_el.text)
    str_ref = tx_el.find("c:strRef", _NS)
    if str_ref is not None:
        cache = str_ref.find("c:strCache", _NS)
        if cache is not None:
            vals, _ = _extract_pt_container(cache, max_points=max_points, numeric=False)
            text = _clean_text(" ".join(v for v in vals if v))
            if text:
                return text
        f_el = str_ref.find("c:f", _NS)
        if f_el is not None and f_el.text:
            vals, _ = workbook.read_range(f_el.text, max_points=max_points)
            return _clean_text(" ".join(v for v in vals if v))
    return ""


def _align_scatter_series(
    raw_entries: list[tuple[str, list[str], list[str]]], *, max_points: int
) -> tuple[list[str], list[ChartSeries], bool]:
    """Align multiple XY/bubble series onto a shared category axis when X coords differ."""
    if not raw_entries:
        return [], [], False

    first_x = raw_entries[0][1]
    if all(not x_vals or x_vals == first_x for _, x_vals, _ in raw_entries):
        return (
            first_x,
            [ChartSeries(name=name, values=tuple(y_vals)) for name, _, y_vals in raw_entries],
            False,
        )

    can_union = all(
        len(x_vals) == len(set(x_vals)) and all(x != "" for x in x_vals)
        for _, x_vals, _ in raw_entries
        if x_vals
    )
    if not can_union:
        longest_x = max((x_vals for _, x_vals, _ in raw_entries), key=len, default=[])
        return (
            longest_x,
            [ChartSeries(name=name, values=tuple(y_vals)) for name, _, y_vals in raw_entries],
            False,
        )

    union_x: list[str] = []
    seen_x: set[str] = set()
    truncated = False
    for _, x_vals, _ in raw_entries:
        for x in x_vals:
            if x not in seen_x:
                if len(union_x) >= max_points:
                    truncated = True
                    continue
                seen_x.add(x)
                union_x.append(x)

    aligned: list[ChartSeries] = []
    for name, x_vals, y_vals in raw_entries:
        mapping = {x_vals[i]: (y_vals[i] if i < len(y_vals) else "") for i in range(len(x_vals))}
        aligned.append(ChartSeries(name=name, values=tuple(mapping.get(x, "") for x in union_x)))
    return union_x, aligned, truncated


def parse_chart_xml(
    xml_bytes: bytes,
    *,
    max_series: int = 20,
    max_points: int = 200,
    embedded_xlsx: bytes | None = None,
    workbook_reader: _EmbeddedWorkbookReader | None = None,
) -> ChartData | None:
    """Parse OOXML chart XML safely into structured ChartData, or None if unsupported/empty."""
    if not xml_bytes or max_series <= 0 or max_points <= 0:
        return None
    try:
        root = safe_xml_frombytes(xml_bytes)
    except DocumentCorruptError:
        return None

    chart_el = root.find("c:chart", _NS)
    if chart_el is None and xml_local_name(root.tag) == "chart":
        chart_el = root
    plot_area = chart_el.find("c:plotArea", _NS) if chart_el is not None else None
    if chart_el is None or plot_area is None:
        return None

    owns_workbook = workbook_reader is None
    workbook = workbook_reader if workbook_reader is not None else _EmbeddedWorkbookReader(embedded_xlsx)
    try:
        title_el = chart_el.find("c:title", _NS)
        title = _extract_tx_text(
            title_el.find("c:tx", _NS) if title_el is not None else None, workbook, max_points=10
        )
        plot_types: list[str] = []
        categories: list[str] = []
        series_list: list[ChartSeries] = []
        scatter_entries: list[tuple[str, list[str], list[str]]] = []
        truncated = False
        series_counter = 0

        for child in plot_area:
            plot_type = _PLOT_TYPES.get(xml_local_name(child.tag))
            if plot_type is None:
                continue
            plot_types.append(plot_type)
            is_xy = plot_type in ("scatter", "bubble")

            for ser_el in child.findall("c:ser", _NS):
                series_counter += 1
                if len(series_list) + len(scatter_entries) >= max_series:
                    truncated = True
                    continue

                ser_name = (
                    _extract_tx_text(ser_el.find("c:tx", _NS), workbook, max_points=5)
                    or f"Series {series_counter}"
                )
                if is_xy:
                    x_vals, x_t = _extract_data_ref(
                        ser_el.find("c:xVal", _NS),
                        max_points=max_points,
                        workbook=workbook,
                        prefer_numeric=True,
                    )
                    y_vals, y_t = _extract_data_ref(
                        ser_el.find("c:yVal", _NS),
                        max_points=max_points,
                        workbook=workbook,
                        prefer_numeric=True,
                    )
                    truncated = truncated or x_t or y_t
                    if any(v != "" for v in y_vals) or any(x != "" for x in x_vals):
                        scatter_entries.append((ser_name, x_vals, y_vals))
                    if plot_type == "bubble":
                        b_vals, b_t = _extract_data_ref(
                            ser_el.find("c:bubbleSize", _NS),
                            max_points=max_points,
                            workbook=workbook,
                            prefer_numeric=True,
                        )
                        truncated = truncated or b_t
                        if any(v != "" for v in b_vals):
                            if len(series_list) + len(scatter_entries) < max_series:
                                scatter_entries.append((f"{ser_name} (size)", x_vals, b_vals))
                            else:
                                truncated = True
                else:
                    cat_vals, c_t = _extract_data_ref(
                        ser_el.find("c:cat", _NS),
                        max_points=max_points,
                        workbook=workbook,
                        prefer_numeric=False,
                    )
                    val_vals, v_t = _extract_data_ref(
                        ser_el.find("c:val", _NS),
                        max_points=max_points,
                        workbook=workbook,
                        prefer_numeric=True,
                    )
                    truncated = truncated or c_t or v_t
                    if cat_vals and (not categories or len(cat_vals) > len(categories)):
                        categories = cat_vals
                    if any(v != "" for v in val_vals):
                        series_list.append(ChartSeries(name=ser_name, values=tuple(val_vals)))

        if scatter_entries:
            xy_cats, xy_series, xy_trunc = _align_scatter_series(
                scatter_entries, max_points=max_points
            )
            truncated = truncated or xy_trunc
            if not categories:
                categories = xy_cats
            series_list.extend(xy_series)

        if not plot_types or not series_list:
            return None

        unique_types = list(dict.fromkeys(plot_types))
        chart_type = unique_types[0] if len(unique_types) == 1 else "+".join(unique_types)
        return ChartData(
            chart_type=chart_type,
            title=title,
            categories=tuple(categories[:max_points]),
            series=tuple(series_list[:max_series]),
            truncated=truncated,
        )
    finally:
        if owns_workbook:
            workbook.close()


def render_chart_markdown(chart: ChartData) -> str:
    """Render a ChartData object as a bold title header followed by a clean GFM table."""
    if not chart.series:
        return ""

    heading = (
        f"**Chart: {chart.title} ({chart.chart_type})**"
        if chart.title
        else f"**Chart ({chart.chart_type})**"
    )
    first_col = "X" if chart.chart_type in ("scatter", "bubble") else "Category"
    headers = [first_col, *(s.name or f"Series {i}" for i, s in enumerate(chart.series, 1))]
    row_count = max(len(chart.categories), *(len(s.values) for s in chart.series))
    if row_count == 0:
        return ""

    lines = [
        heading,
        "",
        "| " + " | ".join(md_cell(h) for h in headers) + " |",
        "|" + "|".join(["---"] * len(headers)) + "|",
    ]
    for r in range(row_count):
        cat = chart.categories[r] if r < len(chart.categories) and chart.categories[r] else str(r + 1)
        row_cells = [cat, *(s.values[r] if r < len(s.values) else "" for s in chart.series)]
        lines.append("| " + " | ".join(md_cell(c) for c in row_cells) + " |")
    return "\n".join(lines)
