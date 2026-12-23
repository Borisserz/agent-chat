"""Born-digital PDF extractor with font-aware layout, tables, code blocks, and banner dedup."""

from __future__ import annotations

import asyncio
import hashlib
import io
import re
import statistics
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Literal

import pdfplumber
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c
from PIL import Image

from .headings import heading_level, section_number
from .security import validate_image_bytes
from .symbols import clean_pua_text, decode_symbol_char
from .tables import TableCell, render_table
from .types import (
    DocumentCorruptError,
    DocumentEncryptedError,
    DocumentParseError,
    EmptyDocumentError,
    ExtractedImage,
    PageContent,
    ParsedDocument,
    ParseLimits,
    ParseWarning,
    ScannedPdfError,
    TooManyPagesError,
    truncate_markdown,
)

PageKind = Literal["digital", "hybrid", "full_scan", "blank"]

MIN_CHARS = 20
SCAN_COVERAGE = 0.5
GARBAGE_SHARE = 0.3
INVISIBLE_SHARE = 0.8
_MAX_OBJECT_DEPTH = 5
_TABLE_PAD = 1.0
_HF_MIN_PAGES = 3
_HF_MAX_LEN = 150
_HF_SHARE = 0.6
_HF_BAND_FRAC = 0.18
_HF_MAX_BAND_LINES = 6
_IMG_MARGIN_FRAC = 0.15
_MAX_STRIP_ASPECT = 12.0
_MAX_STRIP_MIN_PX = 120
_STYLE_MAJORITY = 0.65
_BOLD_HEADING_RATIO = 0.85
_MAX_BOLD_HEADING_LEN = 120
_FALLBACK_MAX_COLS = 12
_FALLBACK_MIN_DENSITY = 0.35
_LINE_X_TOLERANCE = 2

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
    }
)
_DIGITS = re.compile(r"\d+")
_MULTI_SPACE = re.compile(r"[ \t\u00a0]+")
_HYPHEN_END = re.compile(r"[A-Za-zА-Яа-яЁё]-$")
_LOWER_START = re.compile(r"^[a-zа-яё]")
_TOC_LEADER = re.compile(r"(?:\.\s*){4,}")
_UNORDERED_BULLET = re.compile(r"^[•●▪◦–—\-\*\uf0b7\uf02d\uf0a7]\s+(.+)$")
_ORDERED_BULLET = re.compile(r"^(\d+[.)]|[a-zа-яё]\)|\[\d+\])\s+(.+)$", re.IGNORECASE)
_MONO_FONT = re.compile(
    r"courier|consolas|menlo|monaco|mono|fira\s*code|jetbrains|source\s*code"
    r"|lucida\s*console|inconsolata|cmtt|lmtt|nimbusmono",
    re.IGNORECASE,
)
_BOLD_FONT = re.compile(r"bold|medi|demi|semi|black|heavy|[-_]bd\b|cmbx|lmbx", re.IGNORECASE)
_SENTENCE_END_CHARS = frozenset(".,;:")


@dataclass(frozen=True)
class _TriagePage:
    number: int
    kind: PageKind
    chars: int
    image_coverage: float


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


@dataclass(frozen=True)
class _ImageCandidate:
    page_num: int
    top: float
    x0: float
    is_margin_band: bool
    digest: str


@dataclass
class _ImageStore:
    """Stores unique extracted image blobs keyed by sha256 so repeated banners stay cheap."""

    blobs: dict[str, tuple[str, str, int, int, bytes]] = field(default_factory=dict)
    candidates: list[_ImageCandidate] = field(default_factory=list)


# --- Text, list, hyphenation, and code helpers ---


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


def _format_code_fence(lines: list[str]) -> str:
    joined = "\n".join(lines)
    longest = max((len(m.group(0)) for m in re.finditer(r"`+", joined)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}\n{joined}\n{fence}"


def _norm_hf(text: str) -> str:
    return _DIGITS.sub("#", text).strip().lower()


# --- PDFium triage & safe bitmap extraction ---


def _classify_page(page: pdfium.PdfPage) -> tuple[PageKind, int, float]:
    width, height = page.get_size()
    area = max(width * height, 1.0)
    covered = 0.0
    drawn = False
    texts = 0
    invisible = 0
    for obj in page.get_objects(max_depth=_MAX_OBJECT_DEPTH):
        if obj.type == pdfium_c.FPDF_PAGEOBJ_TEXT:
            texts += 1
            mode = pdfium_c.FPDFTextObj_GetTextRenderMode(obj.raw)
            invisible += mode == pdfium_c.FPDF_TEXTRENDERMODE_INVISIBLE
            continue
        drawn = True
        if obj.type == pdfium_c.FPDF_PAGEOBJ_IMAGE:
            left, bottom, right, top = obj.get_bounds()
            w = min(right, width) - max(left, 0.0)
            h = min(top, height) - max(bottom, 0.0)
            covered += max(w, 0.0) * max(h, 0.0)
    coverage = min(covered / area, 1.0)

    textpage = page.get_textpage()
    try:
        text = textpage.get_text_range()
    finally:
        textpage.close()
    chars = sum(not c.isspace() for c in text)
    garbage = text.count("\ufffd")

    if chars >= MIN_CHARS:
        if garbage / chars >= GARBAGE_SHARE:
            return "full_scan", chars, coverage
        ocr_layer = (
            coverage >= SCAN_COVERAGE
            and texts > 0
            and invisible >= INVISIBLE_SHARE * texts
        )
        return ("hybrid" if ocr_layer else "digital"), chars, coverage
    if coverage >= SCAN_COVERAGE:
        return "full_scan", chars, coverage
    if chars == 0 and not drawn:
        return "blank", chars, coverage
    return "digital", chars, coverage


def _open_pdfium(data: bytes) -> pdfium.PdfDocument:
    try:
        return pdfium.PdfDocument(data)
    except pdfium.PdfiumError as exc:
        if "password" in str(exc).lower():
            raise DocumentEncryptedError(
                "PDF is password-protected; remove the password and retry."
            ) from exc
        raise DocumentCorruptError(f"Cannot open PDF: {exc}") from exc


def _triage_pdf_document(pdf: pdfium.PdfDocument, limits: ParseLimits) -> list[_TriagePage]:
    page_count = len(pdf)
    if page_count == 0:
        raise EmptyDocumentError("PDF document contains no pages.")
    if page_count > limits.max_pages:
        raise TooManyPagesError(
            f"PDF has {page_count} pages, exceeding limit of {limits.max_pages}."
        )
    pages: list[_TriagePage] = []
    for idx in range(page_count):
        page = pdf[idx]
        try:
            kind, chars, coverage = _classify_page(page)
        finally:
            page.close()
        pages.append(_TriagePage(idx + 1, kind, chars, round(coverage, 3)))
    return pages


def _close_owned_bitmap(bmp: Any) -> None:
    if bmp is not None and not getattr(bmp, "_is_foreign", False):
        bmp.close()


def _extract_bitmap_pil(obj: Any) -> Image.Image:
    bmp = None
    try:
        try:
            bmp = obj.get_bitmap(render=False)
            return bmp.to_pil().copy()
        except Exception:
            _close_owned_bitmap(bmp)
            bmp = None
            bmp = obj.get_bitmap(render=True)
            return bmp.to_pil().copy()
    finally:
        _close_owned_bitmap(bmp)


def _encode_pil_image(pil_img: Image.Image, max_bytes: int) -> bytes | None:
    if pil_img.mode not in ("RGB", "RGBA", "L"):
        pil_img = pil_img.convert("RGB")
    buf = io.BytesIO()
    pil_img.save(buf, format="PNG")
    data = buf.getvalue()
    if len(data) <= max_bytes:
        return data
    buf = io.BytesIO()
    pil_img.convert("RGB").save(buf, format="JPEG", quality=85)
    data = buf.getvalue()
    return data if len(data) <= max_bytes else None


def _is_thin_strip(width: int, height: int) -> bool:
    min_dim = min(width, height)
    max_dim = max(width, height)
    return min_dim < _MAX_STRIP_MIN_PX and (max_dim / max(min_dim, 1)) > _MAX_STRIP_ASPECT


def _collect_page_images(
    pdf_page: pdfium.PdfPage,
    page_info: _TriagePage,
    limits: ParseLimits,
    store: _ImageStore,
) -> None:
    page_w, page_h = pdf_page.get_size()
    page_area = max(float(page_w) * float(page_h), 1.0)
    is_hybrid = page_info.kind == "hybrid"

    for obj in pdf_page.get_objects(max_depth=_MAX_OBJECT_DEPTH):
        if obj.type != pdfium_c.FPDF_PAGEOBJ_IMAGE:
            continue
        try:
            px_w, px_h = obj.get_px_size()
            if px_w < limits.min_pdf_image_px or px_h < limits.min_pdf_image_px:
                continue
            if _is_thin_strip(px_w, px_h):
                continue

            left, bottom, right, top = obj.get_bounds()
            img_w = max(min(right, page_w) - max(left, 0.0), 0.0)
            img_h = max(min(top, page_h) - max(bottom, 0.0), 0.0)
            if is_hybrid and (img_w * img_h) / page_area >= SCAN_COVERAGE:
                continue

            pil_img = _extract_bitmap_pil(obj)
            img_bytes = _encode_pil_image(pil_img, limits.max_image_bytes)
            if img_bytes is None:
                continue
            validated = validate_image_bytes(img_bytes, limits.max_image_bytes)
            if validated is None:
                continue
            mime_type, ext, width, height = validated
            if _is_thin_strip(width or px_w, height or px_h):
                continue

            digest = hashlib.sha256(img_bytes).hexdigest()
            store.blobs.setdefault(digest, (mime_type, ext, width or px_w, height or px_h, img_bytes))

            y_top = max(float(page_h) - float(top), 0.0)
            y_bottom = max(float(page_h) - float(bottom), y_top)
            is_margin = (y_top <= _IMG_MARGIN_FRAC * page_h) or (
                y_bottom >= (1.0 - _IMG_MARGIN_FRAC) * page_h
            )
            store.candidates.append(
                _ImageCandidate(page_info.number, y_top, float(left), is_margin, digest)
            )
        except Exception:
            # Never allow a malformed PDF image stream to fail text extraction.
            continue


def _finalize_images(
    store: _ImageStore,
    usable_count: int,
    limits: ParseLimits,
    warnings: list[ParseWarning],
) -> tuple[list[ExtractedImage], dict[int, list[_Block]]]:
    """Strip repeating margin-band banners, deduplicate hashes, and assign doc-image IDs."""
    banner_digests: set[str] = set()
    if usable_count >= _HF_MIN_PAGES:
        margin_pages: dict[str, set[int]] = {}
        for cand in store.candidates:
            if cand.is_margin_band:
                margin_pages.setdefault(cand.digest, set()).add(cand.page_num)
        threshold = _HF_SHARE * usable_count
        banner_digests = {d for d, pages in margin_pages.items() if len(pages) >= threshold}

    images: list[ExtractedImage] = []
    blocks_by_page: dict[int, list[_Block]] = {}
    id_by_digest: dict[str, str] = {}
    seen_on_page: set[tuple[int, str]] = set()
    limit_warned = False

    for cand in store.candidates:
        if cand.digest in banner_digests:
            continue
        page_key = (cand.page_num, cand.digest)
        if page_key in seen_on_page:
            continue
        seen_on_page.add(page_key)

        img_id = id_by_digest.get(cand.digest)
        if img_id is None:
            if len(images) >= limits.max_images:
                if not limit_warned:
                    limit_warned = True
                    warnings.append(
                        ParseWarning(
                            code="images_limit_reached",
                            message=(
                                f"Embedded image limit ({limits.max_images}) reached; "
                                "extra images were skipped."
                            ),
                        )
                    )
                continue
            mime_type, ext, width, height, img_bytes = store.blobs[cand.digest]
            idx = len(images) + 1
            img_id = f"img-{idx}"
            alt = f"Изображение (стр. {cand.page_num})"
            images.append(
                ExtractedImage(
                    id=img_id,
                    filename=f"image-{idx}{ext}",
                    mime_type=mime_type,
                    data=img_bytes,
                    width=width,
                    height=height,
                    page=cand.page_num,
                    alt=alt,
                )
            )
            id_by_digest[cand.digest] = img_id
        else:
            alt = f"Изображение (стр. {cand.page_num})"

        blocks_by_page.setdefault(cand.page_num, []).append(
            _Block(cand.top, cand.x0, f"![{alt}](doc-image://{img_id})", "image")
        )
    return images, blocks_by_page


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
    # Collect representative x/y bounds from known non-None cells in same col/row.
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
    # Reject 2-column prose paragraphs masquerading as a table.
    if max_cols == 2 and col0_lens and col1_lens:
        if statistics.median(col0_lens) > 80 and statistics.median(col1_lens) > 80:
            return False
    return True


def _extract_tables(pl_page: Any) -> tuple[list[_Block], list[tuple[float, float, float, float]]]:
    blocks: list[_Block] = []
    bboxes: list[tuple[float, float, float, float]] = []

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
        # Prefer min_words_vertical=6 to avoid over-splitting dense lab tables; fall back to 2 for small tables.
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
    mono_hits = sum(1 for c in chars if _MONO_FONT.search(str(c.get("fontname", ""))))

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
    for a, b in zip(ordered, ordered[1:]):
        gap_lo, gap_hi = float(a["x1"]), float(b["x0"])
        if gap_hi - gap_lo >= 20.0 and gap_hi > mid_lo and gap_lo < mid_hi:
            return False
    return True


def _split_two_column_crops(target: Any, page_width: float, page_height: float) -> list[list[_PdfLine]] | None:
    """Detect a clear 2-column gutter at word level before pdfplumber merges same-Y lines."""
    words = target.extract_words(keep_blank_chars=False, x_tolerance=_LINE_X_TOLERANCE) or []
    if len(words) < 6 or page_width <= 0 or page_height <= 0:
        return None

    mid_lo = 0.40 * page_width
    mid_hi = 0.60 * page_width
    min_gutter = max(page_width * 0.02, 10.0)

    # Identify up to 2 full-width title rows strictly above the 2-column body.
    rows_by_y: dict[int, list[dict[str, Any]]] = {}
    for w in words:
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
        if matrix and len(matrix) >= 4 and abs(float(matrix[1])) > 0.05 and abs(float(matrix[2])) > 0.05:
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

        # 1. Monospace code block (tolerates 1 blank line gap, preserves relative indentation)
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
            blocks.append(_Block(ln.top, ln.x0, _format_code_fence(formatted), "code"))
            continue

        # 2. Heading (merge adjacent identical-level wrapped title lines)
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

        # 3. Tight list item with wrapped continuation lines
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

        # 4. Regular prose paragraph with hyphenation rejoin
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


def parse_pdf_sync(data: bytes, *, limits: ParseLimits) -> ParsedDocument:
    pdf = _open_pdfium(data)
    warnings: list[ParseWarning] = []
    image_store = _ImageStore()
    try:
        triage = _triage_pdf_document(pdf, limits)
        usable_pages = [p for p in triage if p.kind in ("digital", "hybrid")]
        scan_pages = [p.number for p in triage if p.kind == "full_scan"]
        hybrid_pages = [p.number for p in triage if p.kind == "hybrid"]

        if not usable_pages:
            if scan_pages:
                raise ScannedPdfError("PDF appears to be scanned with no usable text layer.")
            raise EmptyDocumentError("PDF contains only blank pages.")

        if scan_pages:
            warnings.append(
                ParseWarning(
                    code="partial_scan",
                    message=f"Scanned pages without usable text layer were skipped: {scan_pages}.",
                    pages=tuple(scan_pages),
                )
            )
        if hybrid_pages:
            warnings.append(
                ParseWarning(
                    code="hybrid_ocr_layer",
                    message=f"Pages contain an OCR text layer over scan imagery: {hybrid_pages}.",
                    pages=tuple(hybrid_pages),
                )
            )

        tables_by_page: dict[int, list[_Block]] = {}
        columns_by_page: dict[int, list[list[_PdfLine]]] = {}
        page_dims: dict[int, tuple[float, float]] = {}

        try:
            with pdfplumber.open(io.BytesIO(data)) as pl_pdf:
                for info in usable_pages:
                    idx = info.number - 1
                    pl_page = pl_pdf.pages[idx]
                    try:
                        page_dims[info.number] = (float(pl_page.width), float(pl_page.height))
                        table_blocks, table_bboxes = _extract_tables(pl_page)
                        tables_by_page[info.number] = table_blocks
                        columns_by_page[info.number] = _extract_page_columns(pl_page, table_bboxes)
                    finally:
                        pl_page.flush_cache()

                    pdf_page = pdf[idx]
                    try:
                        _collect_page_images(pdf_page, info, limits, image_store)
                    finally:
                        pdf_page.close()
        except DocumentParseError:
            raise
        except Exception as exc:
            raise DocumentCorruptError("Не удалось разобрать PDF-файл.") from exc
    finally:
        pdf.close()

    # Strip running headers/footers BEFORE merging images so top logos never shield them.
    page_heights = {pnum: h for pnum, (_w, h) in page_dims.items()}
    _strip_running_hf_lines(columns_by_page, page_heights)
    images, img_blocks_by_page = _finalize_images(image_store, len(usable_pages), limits, warnings)

    flat_lines_by_page = {
        pnum: [ln for col in cols for ln in col] for pnum, cols in columns_by_page.items()
    }
    body_font_size = _compute_doc_body_font_size(flat_lines_by_page)
    known_sections: set[str] = set()
    page_md_by_num: dict[int, str] = {}

    for info in usable_pages:
        pnum = info.number
        col_groups = [c for c in columns_by_page.get(pnum, []) if c]
        if len(col_groups) > 1:
            # Preserve left-then-right reading order across multi-column prose while keeping tables/images in flow.
            col_blocks: list[_Block] = []
            for group in col_groups:
                col_blocks.extend(_group_column_lines(group, body_font_size, known_sections))
            extra = sorted(
                tables_by_page.get(pnum, []) + img_blocks_by_page.get(pnum, []),
                key=lambda b: (b.top, b.x0),
            )
            combined = col_blocks + extra
        elif col_groups:
            prose_blocks = _group_column_lines(col_groups[0], body_font_size, known_sections)
            combined = prose_blocks + tables_by_page.get(pnum, []) + img_blocks_by_page.get(pnum, [])
            combined.sort(key=lambda b: (b.top, b.x0))
        else:
            combined = sorted(
                tables_by_page.get(pnum, []) + img_blocks_by_page.get(pnum, []),
                key=lambda b: (b.top, b.x0),
            )
        page_md_by_num[pnum] = _join_page_blocks(combined)

    pages_out: list[PageContent] = []
    md_parts: list[str] = []
    for info in triage:
        if info.kind == "full_scan":
            pages_out.append(PageContent(info.number, "", "skipped_scan"))
            continue
        if info.kind == "blank":
            pages_out.append(PageContent(info.number, "", "blank"))
            continue
        page_md = page_md_by_num.get(info.number, "")
        status = "hybrid" if info.kind == "hybrid" else "ok"
        pages_out.append(PageContent(info.number, page_md, status))
        if page_md.strip():
            if md_parts or (len(triage) > 1 and info.number > 1):
                md_parts.append(f"<!-- page:{info.number} -->")
            md_parts.append(page_md)

    raw_markdown = "\n\n".join(md_parts)
    if not raw_markdown.strip():
        if scan_pages:
            raise ScannedPdfError("PDF contains no extractable text; pages appear scanned.")
        raise EmptyDocumentError("PDF contains no extractable text.")

    markdown = truncate_markdown(raw_markdown, limits, warnings)
    return ParsedDocument(
        format="pdf",
        markdown=markdown,
        pages=tuple(pages_out),
        page_count=len(triage),
        char_count=len(markdown),
        warnings=tuple(warnings),
        images=tuple(images),
        metadata={
            "image_count": len(images),
            "skipped_scan_pages": scan_pages,
            "hybrid_pages": hybrid_pages,
        },
    )


class PdfExtractor:
    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        return await asyncio.to_thread(parse_pdf_sync, data, limits=limits)
