"""PPTX shape helpers: reading-order sorting, inline runs, lists, hyperlinks, notes, and tables."""

from __future__ import annotations

import re
from typing import Any

from lxml import etree
from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER

from .tables import TableCell, render_table
from .utils import safe_int, xml_local_name

_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

_Y_BAND_EMU = 228_600  # 0.25 inch quantization to smooth vertical jitter on same-row shapes
_MAX_TABLE_SPAN = 64
_SAFE_URL_SCHEMES = ("http://", "https://", "mailto:")
TITLE_PLACEHOLDERS = frozenset((PP_PLACEHOLDER.TITLE, PP_PLACEHOLDER.CENTER_TITLE))
BULLET_PLACEHOLDERS = frozenset((PP_PLACEHOLDER.BODY, PP_PLACEHOLDER.OBJECT))


def safe_shape_type(shape: Any) -> MSO_SHAPE_TYPE | None:
    """Safely read python-pptx shape.shape_type, returning None on unrecognized minimal <p:sp>."""
    try:
        return shape.shape_type
    except NotImplementedError:
        return None


def clean_inline(text: str) -> str:
    """Collapse horizontal whitespace and strip edges."""
    return re.sub(r"[ \t]+", " ", text).strip()


def placeholder_type(shape: Any) -> PP_PLACEHOLDER | None:
    """Return the PowerPoint placeholder type for a shape, or None if not a placeholder."""
    if not getattr(shape, "is_placeholder", False):
        return None
    try:
        return shape.placeholder_format.type
    except Exception:
        return None


def _shape_sort_key(shape: Any, idx: int) -> tuple[int, int, int]:
    top = shape.top if getattr(shape, "top", None) is not None else 0
    left = shape.left if getattr(shape, "left", None) is not None else 0
    return (round(top / _Y_BAND_EMU), int(left), idx)


def sorted_shapes(shapes: Any) -> list[Any]:
    """Order shapes top-to-bottom, left-to-right with slight Y jitter quantized."""
    indexed = list(enumerate(shapes))
    indexed.sort(key=lambda pair: _shape_sort_key(pair[1], pair[0]))
    return [shape for _, shape in indexed]


def _resolve_hyperlink(
    rpr: etree._Element | None,
    slide_rels: dict[str, tuple[str, str, str]],
) -> str | None:
    if rpr is None:
        return None
    hlink = rpr.find(f"{{{_A}}}hlinkClick")
    if hlink is None:
        return None
    rid = hlink.get(f"{{{_R}}}id")
    if not rid or rid not in slide_rels:
        return None
    target, mode, _ = slide_rels[rid]
    url = target.strip()
    if mode.lower() == "external" and url.lower().startswith(_SAFE_URL_SCHEMES):
        return url
    return None


def _wrap_styled(text: str, bold: bool, italic: bool) -> str:
    if not text or not text.strip():
        return text
    if not (bold or italic) or not any(ch.isalnum() for ch in text):
        return text
    lead_len = len(text) - len(text.lstrip(" \t"))
    trail_len = len(text) - len(text.rstrip(" \t"))
    lead = text[:lead_len]
    trail = text[len(text) - trail_len :] if trail_len else ""
    core = text[lead_len : len(text) - trail_len if trail_len else len(text)]
    if bold and italic:
        return f"{lead}***{core}***{trail}"
    if bold:
        return f"{lead}**{core}**{trail}"
    return f"{lead}*{core}*{trail}"


def render_paragraph_inline(
    p_el: etree._Element,
    slide_rels: dict[str, tuple[str, str, str]],
) -> tuple[str, str, bool]:
    """Render an <a:p> element into (markdown_text, plain_text, all_bold)."""
    spans: list[tuple[str, bool, bool, str | None]] = []
    for child in p_el:
        tag = xml_local_name(child.tag)
        if tag in ("r", "fld"):
            t_el = child.find(f"{{{_A}}}t")
            txt = t_el.text if t_el is not None and t_el.text else ""
            if not txt:
                continue
            rpr = child.find(f"{{{_A}}}rPr")
            bold = (rpr.get("b") or "").lower() in ("1", "true") if rpr is not None else False
            italic = (rpr.get("i") or "").lower() in ("1", "true") if rpr is not None else False
            url = _resolve_hyperlink(rpr, slide_rels)
            if spans and spans[-1][1:] == (bold, italic, url):
                prev_txt, pb, pi, pu = spans[-1]
                spans[-1] = (prev_txt + txt, pb, pi, pu)
            else:
                spans.append((txt, bold, italic, url))
        elif tag == "br":
            spans.append(("\n", False, False, None))

    md_parts: list[str] = []
    plain_parts: list[str] = []
    any_non_ws = False
    all_bold = True
    for txt, bold, italic, url in spans:
        plain_parts.append(txt)
        if txt.strip():
            any_non_ws = True
            if not bold:
                all_bold = False
        if url and txt.strip():
            safe_label = txt.strip().replace("]", r"\]")
            safe_url = url.replace("(", "%28").replace(")", "%29")
            lead = txt[: len(txt) - len(txt.lstrip(" \t"))]
            trail = txt[len(txt.rstrip(" \t")) :]
            md_parts.append(f"{lead}[{safe_label}]({safe_url}){trail}")
        else:
            md_parts.append(_wrap_styled(txt, bold, italic))

    md_text = "\n".join(clean_inline(ln) for ln in "".join(md_parts).split("\n")).strip()
    plain_text = "\n".join(clean_inline(ln) for ln in "".join(plain_parts).split("\n")).strip()
    return md_text, plain_text, (any_non_ws and all_bold)


def paragraph_list_marker(
    p_el: etree._Element,
    *,
    is_bullet_placeholder: bool,
) -> tuple[str | None, int]:
    """Determine list marker ('-' or '1.') and nesting level for an <a:p> element."""
    ppr = p_el.find(f"{{{_A}}}pPr")
    level = min(max(safe_int(ppr.get("lvl") if ppr is not None else None, 0), 0), 6)
    if ppr is not None:
        if ppr.find(f"{{{_A}}}buNone") is not None:
            return None, 0
        if ppr.find(f"{{{_A}}}buAutoNum") is not None:
            return "1.", level
        if ppr.find(f"{{{_A}}}buChar") is not None or ppr.find(f"{{{_A}}}buBlip") is not None:
            return "-", level
    if level > 0 or is_bullet_placeholder:
        return "-", level
    return None, 0


def extract_text_frame(
    tx_body: etree._Element,
    slide_rels: dict[str, tuple[str, str, str]],
    *,
    is_bullet_placeholder: bool,
) -> tuple[list[str], int]:
    """Extract formatted markdown blocks and total plain char count from an <a:txBody>."""
    blocks: list[str] = []
    list_buf: list[str] = []
    total_chars = 0

    def flush_list() -> None:
        if list_buf:
            blocks.append("\n".join(list_buf))
            list_buf.clear()

    for p_el in tx_body.findall(f"{{{_A}}}p"):
        md_text, plain_text, _ = render_paragraph_inline(p_el, slide_rels)
        if not md_text:
            continue
        total_chars += len(plain_text)
        marker, level = paragraph_list_marker(p_el, is_bullet_placeholder=is_bullet_placeholder)
        if marker is not None:
            indent = "  " * level
            flat = md_text.replace("\n", " ")
            list_buf.append(f"{indent}{marker} {flat}")
        else:
            flush_list()
            blocks.append(md_text)
    flush_list()
    return blocks, total_chars


def extract_table_blocks(
    tbl_el: etree._Element,
    slide_rels: dict[str, tuple[str, str, str]],
) -> tuple[list[str], int]:
    """Build a merged TableCell grid from DrawingML <a:tbl> and render via render_table."""
    rows_el = tbl_el.findall(f"{{{_A}}}tr")
    if not rows_el:
        return [], 0
    num_rows = len(rows_el)
    num_cols = max((len(tr.findall(f"{{{_A}}}tc")) for tr in rows_el), default=0)
    if num_cols == 0:
        return [], 0

    tbl_pr = tbl_el.find(f"{{{_A}}}tblPr")
    first_row_header = (
        (tbl_pr.get("firstRow") or "").lower() in ("1", "true") if tbl_pr is not None else False
    )

    grid: list[list[TableCell | None]] = [[None] * num_cols for _ in range(num_rows)]
    total_chars = 0

    for r_idx, tr in enumerate(rows_el):
        for c_idx, tc in enumerate(tr.findall(f"{{{_A}}}tc")):
            if grid[r_idx][c_idx] is not None:
                continue
            h_merge = (tc.get("hMerge") or "").lower() in ("1", "true")
            v_merge = (tc.get("vMerge") or "").lower() in ("1", "true")

            if h_merge and c_idx > 0:
                left = grid[r_idx][c_idx - 1]
                if left is not None:
                    grid[r_idx][c_idx] = TableCell(
                        left.lines, left.bold, left.origin, True, left.v_cont
                    )
                    continue
            if v_merge and r_idx > 0:
                above = grid[r_idx - 1][c_idx]
                if above is not None:
                    grid[r_idx][c_idx] = TableCell(
                        above.lines, above.bold, above.origin, above.h_cont, True
                    )
                    continue

            tx_body = tc.find(f"{{{_A}}}txBody")
            lines: list[str] = []
            all_bold = True
            any_text = False
            if tx_body is not None:
                for p_el in tx_body.findall(f"{{{_A}}}p"):
                    md_t, plain_t, p_bold = render_paragraph_inline(p_el, slide_rels)
                    if not md_t:
                        continue
                    lines.append(md_t.replace("\n", " "))
                    total_chars += len(plain_t)
                    if plain_t:
                        any_text = True
                        if not p_bold:
                            all_bold = False

            col_span = min(max(safe_int(tc.get("gridSpan"), 1), 1), _MAX_TABLE_SPAN)
            row_span = min(max(safe_int(tc.get("rowSpan"), 1), 1), _MAX_TABLE_SPAN)
            is_bold = (any_text and all_bold) or (
                first_row_header and r_idx == 0 and num_rows >= 2 and any_text
            )
            origin = (r_idx, c_idx)
            cell_lines = tuple(lines)
            for dr in range(row_span):
                rr = r_idx + dr
                if rr >= num_rows:
                    break
                for dc in range(col_span):
                    cc = c_idx + dc
                    if cc >= num_cols:
                        break
                    grid[rr][cc] = TableCell(cell_lines, is_bold, origin, dc > 0, dr > 0)

    final_grid: list[list[TableCell]] = [
        [
            cell if cell is not None else TableCell((), False, (r, c), False, False)
            for c, cell in enumerate(row)
        ]
        for r, row in enumerate(grid)
    ]
    return render_table(final_grid, bordered=True), total_chars


def extract_title_shape(slide: Any) -> tuple[Any | None, str]:
    """Identify the slide title placeholder and return (shape, clean_title_text)."""
    title_shape = getattr(slide.shapes, "title", None)
    if title_shape is None:
        for shape in slide.shapes:
            if placeholder_type(shape) in TITLE_PLACEHOLDERS and shape.has_text_frame:
                title_shape = shape
                break
    if title_shape is None or not getattr(title_shape, "has_text_frame", False):
        return None, ""
    parts = [
        clean_inline(p.text or "")
        for p in title_shape.text_frame.paragraphs
        if clean_inline(p.text or "")
    ]
    return title_shape, " ".join(parts)


def extract_slide_notes(slide: Any) -> str:
    """Extract non-empty speaker notes formatted as a Markdown blockquote."""
    if not getattr(slide, "has_notes_slide", False):
        return ""
    try:
        notes_tf = slide.notes_slide.notes_text_frame
    except Exception:
        return ""
    if notes_tf is None:
        return ""
    lines = [clean_inline(p.text or "") for p in notes_tf.paragraphs if clean_inline(p.text or "")]
    if not lines:
        return ""
    return "\n".join([f"> Notes: {lines[0]}", *(f"> {ln}" for ln in lines[1:])])
