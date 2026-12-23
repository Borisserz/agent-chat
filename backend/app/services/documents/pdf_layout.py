"""PDF font-aware layout analysis, table extraction, 2-column reading order, and HF stripping."""

from __future__ import annotations

import re
import statistics
from collections import Counter
from dataclasses import dataclass
from typing import Any, Literal

from .headings import heading_level, section_number
from .symbols import clean_pua_text, decode_symbol_char
from .tables import TableCell, render_table
from .utils import MONO_FONT_RE, format_code_fence

_TABLE_PAD = 1.0
_HF_MIN_PAGES = 3
_HF_MAX_LEN = 150
_HF_SHARE = 0.6
_HF_BAND_FRAC = 0.18
_HF_MAX_BAND_LINES = 6
_STYLE_MAJORITY = 0.65
_BOLD_HEADING_RATIO = 0.85
_MAX_BOLD_HEADING_LEN = 120
_FALLBACK_MAX_COLS = 12
_FALLBACK_MIN_DENSITY = 0.35
_LINE_X_TOLERANCE = 2
_MAX_VECTOR_OBJECTS_FOR_TABLES = 5_000
_HF_GUTTER_BAND_FRAC = 0.10

_TEXT_REPLACEMENTS = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\ufb05": "st",
        "\ufb06": "st",
        "\u00ad": None,
        "\u037e": ";",
        "\x00": None,
    }
)
_DIGITS = re.compile(r"\d+")
_MULTI_SPACE = re.compile(r"[ \t\u00a0]+")
_HYPHEN_END = re.compile(r"[A-Za-zА-Яа-яЁё]-$")
_LOWER_START = re.compile(r"^[a-zа-яё]")
_TOC_LEADER = re.compile(r"(?:\.\s*){4,}")
_UNORDERED_BULLET = re.compile(r"^[•●▪◦–—\-\*\uf0b7\uf02d\uf0a7]\s+(.+)$")
_ORDERED_BULLET = re.compile(r"^(\d+[.)]|[a-zа-яё]\)|\[\d+\])\s+(.+)$", re.IGNORECASE)
_BOLD_FONT = re.compile(r"bold|medi|demi|semi|black|heavy|[-_]bd\b|cmbx|lmbx", re.IGNORECASE)
_SENTENCE_END_CHARS = frozenset(".,;:")


@dataclass(frozen=True)
class _PdfLine:
    top: float
    bottom: float
    x0: float
    x1: float
    text: str
    font_size: float
    is_bold: bool
    bold_ratio: float
    is_mono: bool
    char_count: int
    avg_char_width: float


@dataclass(frozen=True)
class _Block:
    top: float
    x0: float
    text: str
    kind: Literal["prose", "table", "image", "code", "list", "heading"]


# --- Text, list, hyphenation, and header/footer normalization helpers ---


def _decode_line_text(raw_text: str, raw_chars: Any) -> str:
    """Decode PUA glyphs using each character's actual font name before collapsing whitespace."""
    if not any(0xF000 <= ord(ch) <= 0xF0FF for ch in raw_text):
        return raw_text
    pua_fonts: dict[str, list[str]] = {}
    for c in raw_chars or ():
        t = str(c.get("text", ""))
        if len(t) == 1 and 0xF000 <= ord(t) <= 0xF0FF:
            pua_fonts.setdefault(t, []).append(str(c.get("fontname", "")))
    out: list[str] = []
    for ch in raw_text:
        if 0xF000 <= ord(ch) <= 0xF0FF:
            fonts = pua_fonts.get(ch)
            font_name = fonts.pop(0) if fonts else ""
            out.append(decode_symbol_char(ch, font_name))
        else:
            out.append(ch)
    return "".join(out)


def _clean_pdf_text(text: str) -> str:
    decoded = clean_pua_text(text.translate(_TEXT_REPLACEMENTS))
    return _MULTI_SPACE.sub(" ", decoded).strip()


def _join_wrapped_lines(prev: str, nxt: str) -> str:
    if _HYPHEN_END.search(prev) and _LOWER_START.match(nxt):
        return prev[:-1] + nxt
    return f"{prev} {nxt}"


def _parse_list_item(text: str) -> tuple[str, str] | None:
    if (m := _UNORDERED_BULLET.match(text)):
        return "-", m.group(1).strip()
    if (m := _ORDERED_BULLET.match(text)):
        return m.group(1), m.group(2).strip()
    return None


def _is_list_start(text: str) -> bool:
    return _parse_list_item(text) is not None


def _norm_hf(text: str) -> str:
    return _DIGITS.sub("#", text).strip().lower()


# --- Table extraction (bordered + horizontal-rule fallback + merged cells) ---


def _clean_cell_lines(raw: str | None) -> tuple[str, ...]:
    if not raw:
        return ()
    parts = [p for p in (_clean_pdf_text(ln) for ln in raw.splitlines()) if p]
    if not parts:
        return ()
    grouped: list[str] = [parts[0]]
    for part in parts[1:]:
        if _is_list_start(part):
            grouped.append(part)
        else:
            grouped[-1] = _join_wrapped_lines(grouped[-1], part)
    return tuple(grouped)


def _cell_bbox_owner(
    tbl_rows: list[Any], raw_rows: list[list[str | None]], r: int, c: int
) -> tuple[int, int] | None:
    """Resolve merged None cell (r, c) to its owning origin using pdfplumber cell bboxes."""
    if r >= len(tbl_rows):
        return None
    row_cells = tbl_rows[r].cells
    if c >= len(row_cells) or row_cells[c] is not None:
        return None
    xs = [(b[0] + b[2]) / 2.0 for tr in tbl_rows if c < len(tr.cells) and (b := tr.cells[c]) is not None]
    ys = [(b[1] + b[3]) / 2.0 for b in row_cells if b is not None]
    if not xs or not ys:
        return None
    mx, my = statistics.median(xs), statistics.median(ys)
    for rr in range(r, -1, -1):
        rc = tbl_rows[rr].cells
        for cc in range(min(c, len(rc) - 1), -1, -1):
            b = rc[cc]
            if b is None or rr >= len(raw_rows) or cc >= len(raw_rows[rr]):
                continue
            if b[0] - 1.0 <= mx <= b[2] + 1.0 and b[1] - 1.0 <= my <= b[3] + 1.0:
                return (rr, cc)
    return None


def _table_to_grid(raw_rows: list[list[str | None]], tbl: Any | None = None) -> list[list[TableCell]]:
    tbl_rows = list(getattr(tbl, "rows", None) or ()) if tbl is not None else []
    grid: list[list[TableCell]] = []
    for r, row in enumerate(raw_rows):
        cells: list[TableCell] = []
        for c, raw in enumerate(row):
            if raw is None:
                owner = _cell_bbox_owner(tbl_rows, raw_rows, r, c) if tbl_rows else None
                if owner is None and not tbl_rows:
                    if c > 0 and (
                        r == 0
                        or (cells[c - 1].lines and (c >= len(grid[r - 1]) or not grid[r - 1][c].lines))
                    ):
                        owner = cells[c - 1].origin
                    elif r > 0 and c < len(grid[r - 1]) and grid[r - 1][c].lines:
                        owner = grid[r - 1][c].origin
                if owner is not None and owner != (r, c):
                    orig_r, orig_c = owner
                    orig_cell = grid[orig_r][orig_c] if orig_r < r else cells[orig_c]
                    cells.append(
                        TableCell(
                            lines=orig_cell.lines,
                            bold=orig_cell.bold,
                            origin=orig_cell.origin,
                            h_cont=c > orig_cell.origin[1],
                            v_cont=r > orig_cell.origin[0],
                        )
                    )
                    continue
            cells.append(TableCell(lines=_clean_cell_lines(raw), bold=False, origin=(r, c)))
        grid.append(cells)
    return grid


def _count_horizontal_rules(pl_page: Any) -> int:
    y_levels: set[int] = set()
    for line in getattr(pl_page, "lines", None) or ():
        if abs(float(line["top"]) - float(line["bottom"])) <= 2.0 and abs(float(line["x1"]) - float(line["x0"])) >= 40.0:
            y_levels.add(round(float(line["top"]) / 2.0))
    for rect in getattr(pl_page, "rects", None) or ():
        if abs(float(rect["bottom"]) - float(rect["top"])) <= 3.0 and abs(float(rect["x1"]) - float(rect["x0"])) >= 40.0:
            y_levels.add(round(float(rect["top"]) / 2.0))
    return len(y_levels)


def _is_valid_table(raw_rows: list[list[str | None]], *, fallback: bool) -> bool:
    if len(raw_rows) < 2:
        return False
    max_cols = max((len(r) for r in raw_rows if r), default=0)
    if max_cols < 2:
        return False
    if not fallback:
        return True
    if max_cols > _FALLBACK_MAX_COLS:
        return False

    non_empty = 0
    total = len(raw_rows) * max_cols
    col0_lens: list[int] = []
    col1_lens: list[int] = []
    for row in raw_rows:
        for c, cell in enumerate(row):
            cleaned = _clean_pdf_text(cell or "")
            if cleaned:
                non_empty += 1
                if c == 0:
                    col0_lens.append(len(cleaned))
                elif c == 1:
                    col1_lens.append(len(cleaned))
    if total == 0 or (non_empty / total) < _FALLBACK_MIN_DENSITY:
        return False
    if max_cols == 2 and col0_lens and col1_lens:
        if statistics.median(col0_lens) > 80 and statistics.median(col1_lens) > 80:
            return False
    return True


def _extract_tables(pl_page: Any) -> tuple[list[_Block], list[tuple[float, float, float, float]]]:
    blocks: list[_Block] = []
    bboxes: list[tuple[float, float, float, float]] = []

    vector_count = (
        len(getattr(pl_page, "lines", None) or ())
        + len(getattr(pl_page, "rects", None) or ())
        + len(getattr(pl_page, "curves", None) or ())
    )
    if vector_count > _MAX_VECTOR_OBJECTS_FOR_TABLES:
        return blocks, bboxes

    def collect(found: list[Any], *, fallback: bool) -> None:
        for tbl in found:
            raw_rows = tbl.extract() or []
            if not _is_valid_table(raw_rows, fallback=fallback):
                continue
            rendered = render_table(_table_to_grid(raw_rows, tbl), bordered=not fallback)
            if not rendered:
                continue
            x0, top, x1, bottom = tbl.bbox
            bboxes.append((x0 - _TABLE_PAD, top - _TABLE_PAD, x1 + _TABLE_PAD, bottom + _TABLE_PAD))
            blocks.append(_Block(top=top, x0=x0, text="\n\n".join(rendered), kind="table"))

    bordered = pl_page.find_tables(
        table_settings={"vertical_strategy": "lines", "horizontal_strategy": "lines"}
    )
    collect(bordered, fallback=False)

    if not blocks and _count_horizontal_rules(pl_page) >= 3:
        for min_words_v in (6, 2):
            fallback = pl_page.find_tables(
                table_settings={
                    "vertical_strategy": "text",
                    "horizontal_strategy": "lines",
                    "snap_tolerance": 3,
                    "join_tolerance": 3,
                    "min_words_vertical": min_words_v,
                    "intersection_y_tolerance": 10,
                }
            )
            collect(fallback, fallback=True)
            if blocks:
                break
    return blocks, bboxes


# --- Font-aware prose lines, HF stripping, 2-column ordering, grouping ---


def _build_pdf_line(raw: dict[str, Any]) -> _PdfLine | None:
    raw_chars = raw.get("chars") or ()
    text = _clean_pdf_text(_decode_line_text(raw.get("text", ""), raw_chars))
    if not text:
        return None
    top = float(raw["top"])
    bottom = float(raw["bottom"])
    x0 = float(raw["x0"])
    x1 = float(raw["x1"])

    chars = [c for c in raw_chars if not str(c.get("text", "")).isspace()]
    sizes = [float(c["size"]) for c in chars if float(c.get("size", 0) or 0) > 0]
    font_size = statistics.median(sizes) if sizes else max(bottom - top, 1.0)
    widths = [float(c["width"]) for c in chars if float(c.get("width", 0) or 0) > 0]
    avg_char_w = statistics.median(widths) if widths else max(font_size * 0.6, 3.0)

    alnum_chars = [c for c in chars if any(ch.isalnum() for ch in str(c.get("text", "")))]
    bold_basis = alnum_chars or chars
    bold_hits = sum(1 for c in bold_basis if _BOLD_FONT.search(str(c.get("fontname", ""))))
    mono_hits = sum(1 for c in chars if MONO_FONT_RE.search(str(c.get("fontname", ""))))

    bold_ratio = (bold_hits / len(bold_basis)) if bold_basis else 0.0

    return _PdfLine(
        top=top,
        bottom=bottom,
        x0=x0,
        x1=x1,
        text=text,
        font_size=font_size,
        is_bold=bold_ratio >= _STYLE_MAJORITY,
        bold_ratio=bold_ratio,
        is_mono=bool(chars) and (mono_hits / len(chars)) >= _STYLE_MAJORITY,
        char_count=len(chars) or len(text),
        avg_char_width=avg_char_w,
    )


def _is_wide_title_row(row: list[dict[str, Any]], mid_lo: float, mid_hi: float) -> bool:
    """True when a row spans across the page middle without a column-sized horizontal gap."""
    ordered = sorted(row, key=lambda w: float(w["x0"]))
    if float(ordered[0]["x0"]) >= mid_lo or float(ordered[-1]["x1"]) <= mid_hi:
        return False
    for a, b in zip(ordered, ordered[1:], strict=False):
        gap_lo, gap_hi = float(a["x1"]), float(b["x0"])
        if gap_hi - gap_lo >= 20.0 and gap_hi > mid_lo and gap_lo < mid_hi:
            return False
    return True


def _split_two_column_crops(target: Any, page_width: float, page_height: float) -> list[list[_PdfLine]] | None:
    """Detect a clear 2-column gutter at word level before pdfplumber merges same-Y lines."""
    words = target.extract_words(keep_blank_chars=False, x_tolerance=_LINE_X_TOLERANCE) or []
    if len(words) < 6 or page_width <= 0 or page_height <= 0:
        return None

    top_band = _HF_GUTTER_BAND_FRAC * page_height
    bot_band = (1.0 - _HF_GUTTER_BAND_FRAC) * page_height
    filtered_words = [
        w for w in words if float(w["bottom"]) > top_band and float(w["top"]) < bot_band
    ]
    detect_words = filtered_words if len(filtered_words) >= 6 else words

    mid_lo = 0.40 * page_width
    mid_hi = 0.60 * page_width
    min_gutter = max(page_width * 0.02, 10.0)

    rows_by_y: dict[int, list[dict[str, Any]]] = {}
    for w in detect_words:
        rows_by_y.setdefault(round(float(w["top"]) / 6.0), []).append(w)
    ordered_rows = [rows_by_y[k] for k in sorted(rows_by_y)]
    wide_top_bottom = 0.0
    start_idx = 0
    for row in ordered_rows[:2]:
        if _is_wide_title_row(row, mid_lo, mid_hi):
            wide_top_bottom = max(wide_top_bottom, max(float(w["bottom"]) for w in row) + 1.0)
            start_idx += 1
        else:
            break

    body_words = [w for row in ordered_rows[start_idx:] for w in row]
    left_words = [w for w in body_words if float(w["x1"]) <= mid_hi]
    right_words = [w for w in body_words if float(w["x0"]) >= mid_lo]
    if not left_words or not right_words or len(left_words) + len(right_words) != len(body_words):
        return None

    gutter_lo = max(float(w["x1"]) for w in left_words)
    gutter_hi = min(float(w["x0"]) for w in right_words)
    if gutter_hi - gutter_lo < min_gutter:
        return None
    if any(float(w["x0"]) < gutter_hi and float(w["x1"]) > gutter_lo for w in body_words):
        return None

    overlap = min(
        max(float(w["bottom"]) for w in left_words),
        max(float(w["bottom"]) for w in right_words),
    ) - max(
        min(float(w["top"]) for w in left_words),
        min(float(w["top"]) for w in right_words),
    )
    if overlap <= 0:
        return None

    gutter_mid = (gutter_lo + gutter_hi) / 2.0
    body_top = max(wide_top_bottom, 0.0)
    line_opts = {"return_chars": True, "strip": True, "x_tolerance": _LINE_X_TOLERANCE}
    left_raw = target.crop((0.0, body_top, gutter_mid, page_height)).extract_text_lines(**line_opts) or []
    right_raw = target.crop((gutter_mid, body_top, page_width, page_height)).extract_text_lines(**line_opts) or []
    left_lines = [ln for raw in left_raw if (ln := _build_pdf_line(raw)) is not None]
    right_lines = [ln for raw in right_raw if (ln := _build_pdf_line(raw)) is not None]
    if len(left_lines) < 3 or len(right_lines) < 3:
        return None

    groups = [left_lines, right_lines]
    if body_top > 0.0:
        top_raw = target.crop((0.0, 0.0, page_width, body_top)).extract_text_lines(**line_opts) or []
        top_lines = [ln for raw in top_raw if (ln := _build_pdf_line(raw)) is not None]
        if top_lines:
            groups.insert(0, top_lines)
    return groups


def _extract_page_columns(
    pl_page: Any, table_bboxes: list[tuple[float, float, float, float]]
) -> list[list[_PdfLine]]:
    def keep_obj(obj: dict[str, Any]) -> bool:
        if obj.get("object_type") != "char":
            return True
        matrix = obj.get("matrix")
        if matrix and len(matrix) >= 4 and abs(float(matrix[0])) > 0.05 and abs(float(matrix[1])) > 0.05:
            return False
        if table_bboxes:
            cx = (obj["x0"] + obj["x1"]) / 2.0
            cy = (obj["top"] + obj["bottom"]) / 2.0
            if any(x0 <= cx <= x1 and top <= cy <= bottom for x0, top, x1, bottom in table_bboxes):
                return False
        return True

    target = pl_page.filter(keep_obj)

    two_col = _split_two_column_crops(target, float(pl_page.width), float(pl_page.height))
    if two_col is not None:
        return two_col

    raw_lines = target.extract_text_lines(return_chars=True, strip=True, x_tolerance=_LINE_X_TOLERANCE) or []
    lines = [ln for raw in raw_lines if (ln := _build_pdf_line(raw)) is not None]
    return [lines]


def _band_lines(lines: list[_PdfLine], page_height: float) -> tuple[list[_PdfLine], list[_PdfLine]]:
    top_limit = _HF_BAND_FRAC * page_height
    bot_limit = (1.0 - _HF_BAND_FRAC) * page_height
    top_band = sorted((ln for ln in lines if ln.top <= top_limit), key=lambda x: x.top)[:_HF_MAX_BAND_LINES]
    bot_band = sorted((ln for ln in lines if ln.bottom >= bot_limit), key=lambda x: -x.bottom)[:_HF_MAX_BAND_LINES]
    return top_band, bot_band


def _strip_running_hf_lines(
    columns_by_page: dict[int, list[list[_PdfLine]]], page_heights: dict[int, float]
) -> None:
    if len(columns_by_page) < _HF_MIN_PAGES:
        return
    threshold = _HF_SHARE * len(columns_by_page)
    top_counts: Counter[str] = Counter()
    bot_counts: Counter[str] = Counter()
    bands_by_page: dict[int, tuple[list[_PdfLine], list[_PdfLine]]] = {}

    for pnum, cols in columns_by_page.items():
        all_lines = [ln for col in cols for ln in col]
        top_band, bot_band = _band_lines(all_lines, page_heights[pnum])
        bands_by_page[pnum] = (top_band, bot_band)
        for key in {_norm_hf(ln.text) for ln in top_band if len(ln.text) <= _HF_MAX_LEN}:
            top_counts[key] += 1
        for key in {_norm_hf(ln.text) for ln in bot_band if len(ln.text) <= _HF_MAX_LEN}:
            bot_counts[key] += 1

    drop_top = {k for k, v in top_counts.items() if v >= threshold}
    drop_bot = {k for k, v in bot_counts.items() if v >= threshold}
    if not drop_top and not drop_bot:
        return

    for pnum, cols in columns_by_page.items():
        top_band, bot_band = bands_by_page[pnum]
        to_remove: set[int] = set()
        for ln in top_band:
            if len(ln.text) <= _HF_MAX_LEN and _norm_hf(ln.text) in drop_top:
                to_remove.add(id(ln))
        for ln in bot_band:
            if len(ln.text) <= _HF_MAX_LEN and _norm_hf(ln.text) in drop_bot:
                to_remove.add(id(ln))
        if to_remove:
            columns_by_page[pnum] = [
                [ln for ln in col if id(ln) not in to_remove] for col in cols
            ]


def _compute_doc_body_font_size(page_lines: dict[int, list[_PdfLine]]) -> float:
    sizes: list[float] = []
    for lines in page_lines.values():
        for ln in lines:
            if not ln.is_mono:
                sizes.extend([ln.font_size] * min(ln.char_count, 40))
    if not sizes:
        sizes = [ln.font_size for lines in page_lines.values() for ln in lines]
    return statistics.median(sizes) if sizes else 10.0


def _detect_line_heading_level(
    ln: _PdfLine, body_font_size: float, known_sections: set[str]
) -> int | None:
    if ln.is_mono or _is_list_start(ln.text):
        return None
    if ln.font_size >= 1.45 * body_font_size and len(ln.text) <= 180:
        return 1
    if ln.font_size >= 1.20 * body_font_size and len(ln.text) <= 180:
        return 2
    if (
        ln.is_bold
        and ln.bold_ratio >= _BOLD_HEADING_RATIO
        and len(ln.text) <= _MAX_BOLD_HEADING_LEN
        and ln.text[-1:] not in _SENTENCE_END_CHARS
        and not _HYPHEN_END.search(ln.text)
    ):
        lvl = heading_level(ln.text, bold=True, in_list=False, known=known_sections)
        if lvl is not None:
            return lvl
    return None


def _column_metrics(lines: list[_PdfLine], body_font_size: float) -> tuple[float, float, float, float]:
    steps = [
        lines[i].top - lines[i - 1].top
        for i in range(1, len(lines))
        if lines[i].top - lines[i - 1].top > 1.0
    ]
    median_step = statistics.median(steps) if steps else max(body_font_size * 1.25, 12.0)

    prose = [ln for ln in lines if not ln.is_mono] or lines
    xs0 = sorted(ln.x0 for ln in prose)
    xs1 = sorted(ln.x1 for ln in prose)
    if len(prose) >= 5:
        body_left = xs0[max(len(xs0) // 10, 0)]
        body_right = xs1[min(len(xs1) - 1 - len(xs1) // 10, len(xs1) - 1)]
    else:
        body_left, body_right = xs0[0], xs1[-1]
    return median_step, body_left, body_right, max(body_right - body_left, 1.0)


def _group_column_lines(
    lines: list[_PdfLine], body_font_size: float, known_sections: set[str]
) -> list[_Block]:
    if not lines:
        return []
    median_step, body_left, body_right, body_width = _column_metrics(lines, body_font_size)
    para_gap = 1.35 * median_step
    code_gap = 2.6 * median_step
    blocks: list[_Block] = []
    i = 0
    n = len(lines)

    while i < n:
        ln = lines[i]

        if ln.is_mono:
            code_lines = [ln]
            i += 1
            while i < n and lines[i].is_mono and (lines[i].top - code_lines[-1].top) <= code_gap:
                code_lines.append(lines[i])
                i += 1
            min_x0 = min(c.x0 for c in code_lines)
            char_w = max(statistics.median(c.avg_char_width for c in code_lines), 3.0)
            formatted = [
                (" " * round(max(c.x0 - min_x0, 0.0) / char_w)) + c.text
                for c in code_lines
            ]
            blocks.append(_Block(ln.top, ln.x0, format_code_fence(formatted), "code"))
            continue

        hlvl = _detect_line_heading_level(ln, body_font_size, known_sections)
        if hlvl is not None:
            parts = [ln.text]
            joined_len = len(ln.text)
            prev = ln
            i += 1
            while i < n:
                nxt = lines[i]
                if prev.text[-1:] in (",", ";", ":") or joined_len + 1 + len(nxt.text) > 200:
                    break
                if (
                    nxt.top - prev.top <= para_gap
                    and _detect_line_heading_level(nxt, body_font_size, known_sections) == hlvl
                    and abs(nxt.font_size - ln.font_size) <= 1.0
                ):
                    parts.append(nxt.text)
                    joined_len += 1 + len(nxt.text)
                    prev = nxt
                    i += 1
                else:
                    break
            heading_text = " ".join(parts)
            if sec := section_number(heading_text):
                known_sections.add(sec)
            blocks.append(_Block(ln.top, ln.x0, f"{'#' * hlvl} {heading_text}", "heading"))
            continue

        item = _parse_list_item(ln.text)
        if item is not None:
            marker, body = item
            prev = ln
            i += 1
            while i < n:
                nxt = lines[i]
                if (
                    nxt.is_mono
                    or _is_list_start(nxt.text)
                    or _detect_line_heading_level(nxt, body_font_size, known_sections) is not None
                    or (nxt.top - prev.top) > para_gap
                ):
                    break
                indented = nxt.x0 > ln.x0 + 2.0
                prev_wrapped = prev.x1 >= body_right - 0.15 * body_width
                if not (indented or prev_wrapped or len(lines) < 3):
                    break
                body = _join_wrapped_lines(body, nxt.text)
                prev = nxt
                i += 1
            blocks.append(_Block(ln.top, ln.x0, f"{marker} {body}", "list"))
            continue

        para_text = ln.text
        prev = ln
        i += 1
        while i < n:
            nxt = lines[i]
            hyphen_cont = bool(
                _HYPHEN_END.search(prev.text)
                and _LOWER_START.match(nxt.text)
                and (nxt.top - prev.top) <= para_gap
            )
            if (
                nxt.is_mono
                or _is_list_start(nxt.text)
                or _detect_line_heading_level(nxt, body_font_size, known_sections) is not None
                or (nxt.top - prev.top) > para_gap
                or ((nxt.x0 - body_left) > 0.9 * body_font_size and not hyphen_cont)
                or _TOC_LEADER.search(prev.text)
                or _TOC_LEADER.search(nxt.text)
            ):
                break
            if len(lines) >= 3 and body_width > 120 and prev.x1 < body_right - 0.15 * body_width:
                break
            para_text = _join_wrapped_lines(para_text, nxt.text)
            prev = nxt
            i += 1
        blocks.append(_Block(ln.top, ln.x0, para_text, "prose"))

    return blocks


def _join_page_blocks(blocks: list[_Block]) -> str:
    out: list[str] = []
    list_buf: list[str] = []
    for blk in blocks:
        if not blk.text.strip():
            continue
        if blk.kind == "list":
            list_buf.append(blk.text)
        else:
            if list_buf:
                out.append("\n".join(list_buf))
                list_buf.clear()
            out.append(blk.text)
    if list_buf:
        out.append("\n".join(list_buf))
    return "\n\n".join(out)
