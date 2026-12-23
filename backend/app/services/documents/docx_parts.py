"""DOCX auxiliary OOXML parts: native charts, SmartArt, headers/footers, comments, and notes."""

from __future__ import annotations

import posixpath
import re
import zipfile
from collections.abc import Callable

from lxml import etree

from .charts import parse_chart_xml, render_chart_markdown
from .docx_inline import (
    _NS,
    _DocxContext,
    _OutBlock,
    _iter_effective_children,
    _iter_effective_descendants,
    _rq,
    _wq,
)
from .ooxml import (
    lookup_zip_target,
    parse_part_rels,
    read_optional_zip_member,
)
from .security import safe_read_zip_member, safe_xml_frombytes
from .types import DocumentCorruptError, ParseWarning
from .utils import xml_local_name

_SKIP_DIAGRAM_PT_TYPES = frozenset(("pres", "sibTrans", "parTrans"))
_DIAGRAM_GRAPHIC_URI = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
_SKIP_NOTE_TYPES = frozenset(("separator", "continuationSeparator", "continuationNotice"))
_NUM_PART_RE = re.compile(r"(\d+)")

_WalkBodyFn = Callable[[etree._Element, _DocxContext, list[_OutBlock]], None]
_JoinBlocksFn = Callable[[list[_OutBlock]], str]


def _natural_sort_key(name: str) -> tuple[tuple[int, int | str], ...]:
    return tuple(
        (0, int(part)) if part.isdigit() else (1, part.lower())
        for part in _NUM_PART_RE.split(name)
        if part
    )


def _extract_smartart_lines(xml_bytes: bytes) -> list[str]:
    """Extract clean non-empty text lines from a SmartArt diagram data*.xml part."""
    root = safe_xml_frombytes(xml_bytes)
    lines: list[str] = []
    for pt in root.findall(".//dgm:pt", _NS):
        pt_type = (pt.get("type") or "node").strip()
        if pt_type in _SKIP_DIAGRAM_PT_TYPES:
            continue
        for p_el in pt.findall(".//a:p", _NS):
            text = re.sub(
                r"\s+", " ", "".join(t.text or "" for t in p_el.findall(".//a:t", _NS))
            ).strip()
            if text:
                lines.append(text)
    if lines:
        return lines

    # Fallback: scan all a:p nodes deduplicated in order when pt types are non-standard.
    seen: set[str] = set()
    for p_el in root.findall(".//a:p", _NS):
        text = re.sub(
            r"\s+", " ", "".join(t.text or "" for t in p_el.findall(".//a:t", _NS))
        ).strip()
        if text and text not in seen:
            seen.add(text)
            lines.append(text)
    return lines


def _read_chart_embedded_xlsx(
    chart_root: etree._Element, chart_path: str, ctx: _DocxContext
) -> bytes | None:
    """Read an optional embedded .xlsx workbook linked from a DOCX chart part."""
    chart_rels = parse_part_rels(ctx.zf, ctx.zip_names_lower, chart_path)
    if not chart_rels:
        return None

    target_path: str | None = None
    ext_data = chart_root.find(".//c:externalData", _NS)
    if ext_data is not None:
        rid = ext_data.get(_rq("id"))
        if rid and rid in chart_rels:
            target, mode, _ = chart_rels[rid]
            if mode.lower() != "external":
                target_path = lookup_zip_target(
                    ctx.zip_names, ctx.zip_names_lower, target, base_part=chart_path
                )

    if target_path is None:
        for target, mode, _ in chart_rels.values():
            if mode.lower() != "external" and target.lower().endswith(".xlsx"):
                target_path = lookup_zip_target(
                    ctx.zip_names, ctx.zip_names_lower, target, base_part=chart_path
                )
                if target_path:
                    break

    if not target_path:
        return None
    try:
        return safe_read_zip_member(
            ctx.zf, target_path, max_bytes=min(ctx.limits.max_file_bytes, 10_000_000)
        )
    except DocumentCorruptError:
        return None


def _extract_drawing_blocks(drawing: etree._Element, ctx: _DocxContext) -> list[_OutBlock]:
    """Extract native OOXML charts and SmartArt diagrams referenced inside a w:drawing."""
    blocks: list[_OutBlock] = []
    descendants = _iter_effective_descendants(drawing)
    has_diagram_graphic = False
    handled_diagram = False

    for el in descendants:
        local = xml_local_name(el.tag)
        if local == "graphicData" and (el.get("uri") or "").strip() == _DIAGRAM_GRAPHIC_URI:
            has_diagram_graphic = True
            continue

        if local == "chart":
            rid = el.get(_rq("id"))
            rel = ctx.rels.get(rid) if rid else None
            chart_path = (
                lookup_zip_target(ctx.zip_names, ctx.zip_names_lower, rel[0], base_dir="word")
                if rel is not None and rel[1].lower() != "external"
                else None
            )
            if not chart_path:
                ctx.warnings.append(
                    ParseWarning(
                        code="chart_unparsed",
                        message="A chart inside the DOCX document could not be resolved.",
                    )
                )
                continue
            if chart_path in ctx.seen_charts:
                continue
            ctx.seen_charts.add(chart_path)
            try:
                chart_bytes = safe_read_zip_member(ctx.zf, chart_path, max_bytes=10_000_000)
                chart_root = safe_xml_frombytes(chart_bytes)
            except DocumentCorruptError:
                ctx.warnings.append(
                    ParseWarning(
                        code="chart_unparsed",
                        message=f"Chart '{posixpath.basename(chart_path)}' could not be parsed.",
                    )
                )
                continue

            embedded_xlsx = _read_chart_embedded_xlsx(chart_root, chart_path, ctx)
            chart = parse_chart_xml(
                chart_bytes,
                max_series=ctx.limits.max_chart_series,
                max_points=ctx.limits.max_chart_points,
                embedded_xlsx=embedded_xlsx,
            )
            if chart is None:
                ctx.warnings.append(
                    ParseWarning(
                        code="chart_unparsed",
                        message=f"Chart '{posixpath.basename(chart_path)}' has no extractable data.",
                    )
                )
                continue
            if chart.truncated:
                ctx.warnings.append(
                    ParseWarning(
                        code="chart_truncated",
                        message=(
                            f"Chart '{chart.title or posixpath.basename(chart_path)}' "
                            "was truncated to limits."
                        ),
                    )
                )
            if (md_chart := render_chart_markdown(chart)):
                blocks.append(_OutBlock(md_chart))

        elif local == "relIds":
            handled_diagram = True
            dm_rid = el.get(_rq("dm"))
            rel = ctx.rels.get(dm_rid) if dm_rid else None
            data_path = (
                lookup_zip_target(ctx.zip_names, ctx.zip_names_lower, rel[0], base_dir="word")
                if rel is not None and rel[1].lower() != "external"
                else None
            )
            if not data_path:
                ctx.warnings.append(
                    ParseWarning(
                        code="smartart_unparsed",
                        message="SmartArt diagram data part could not be resolved.",
                    )
                )
                continue
            if data_path in ctx.seen_diagrams:
                continue
            ctx.seen_diagrams.add(data_path)
            try:
                data_bytes = safe_read_zip_member(ctx.zf, data_path, max_bytes=10_000_000)
                lines = _extract_smartart_lines(data_bytes)
            except DocumentCorruptError:
                lines = []
            if lines:
                blocks.append(_OutBlock("\n".join(f"- {ln}" for ln in lines), kind="list"))
            else:
                ctx.warnings.append(
                    ParseWarning(
                        code="smartart_unparsed",
                        message="SmartArt diagram contains no extractable text.",
                    )
                )

    if has_diagram_graphic and not handled_diagram:
        ctx.warnings.append(
            ParseWarning(
                code="smartart_unparsed",
                message="SmartArt diagram contains no extractable text.",
            )
        )
    return blocks


def _collect_hf_parts(
    doc_root: etree._Element,
    ctx: _DocxContext,
    ref_tag: str,
    prefix: str,
) -> list[str]:
    """Collect unique header or footer ZIP member paths in document order + archive fallback."""
    parts: list[str] = []
    seen: set[str] = set()
    for ref in doc_root.findall(f".//w:{ref_tag}", _NS):
        rid = ref.get(_rq("id"))
        rel = ctx.rels.get(rid) if rid else None
        if rel is None or rel[1].lower() == "external":
            continue
        zip_path = lookup_zip_target(ctx.zip_names, ctx.zip_names_lower, rel[0], base_dir="word")
        if zip_path and zip_path not in seen:
            seen.add(zip_path)
            parts.append(zip_path)

    pattern = re.compile(rf"^word/{prefix}\d*\.xml$", re.IGNORECASE)
    for name in sorted(ctx.zip_names, key=_natural_sort_key):
        if pattern.match(name) and name not in seen:
            seen.add(name)
            parts.append(name)
    return parts


def _extract_hf_block(
    parts: list[str],
    label: str,
    ctx: _DocxContext,
    *,
    walk_body: _WalkBodyFn,
    join_blocks: _JoinBlocksFn,
) -> _OutBlock | None:
    """Extract unique non-empty header/footer text across parts (deduplicated once)."""
    seen_norm: set[str] = set()
    unique_texts: list[str] = []
    for part_path in parts:
        try:
            part_xml = safe_read_zip_member(ctx.zf, part_path, max_bytes=5_000_000)
            root = safe_xml_frombytes(part_xml)
        except DocumentCorruptError:
            continue
        part_rels = parse_part_rels(ctx.zf, ctx.zip_names_lower, part_path) or ctx.rels
        part_ctx = ctx.with_rels(part_rels)
        part_blocks: list[_OutBlock] = []
        walk_body(root, part_ctx, part_blocks)
        ctx.image_limit_warned = part_ctx.image_limit_warned
        joined = join_blocks(part_blocks).strip()
        if not joined:
            continue
        norm = re.sub(r"\s+", " ", joined).strip().lower()
        if norm and norm not in seen_norm:
            seen_norm.add(norm)
            unique_texts.append(joined)

    if not unique_texts:
        return None
    formatted: list[str] = []
    for text in unique_texts:
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        if len(lines) == 1:
            formatted.append(f"> **{label}:** {lines[0]}")
        else:
            formatted.append(f"> **{label}:**\n" + "\n".join(f"> {ln}" for ln in lines))
    return _OutBlock("\n\n".join(formatted))


def _extract_unreferenced_smartart_blocks(ctx: _DocxContext) -> list[_OutBlock]:
    """Extract any word/diagrams/data*.xml parts not already referenced via dgm:relIds."""
    pattern = re.compile(r"^word/diagrams/data\d*\.xml$", re.IGNORECASE)
    out: list[_OutBlock] = []
    for name in sorted(ctx.zip_names, key=_natural_sort_key):
        if not pattern.match(name) or name in ctx.seen_diagrams:
            continue
        ctx.seen_diagrams.add(name)
        try:
            raw = safe_read_zip_member(ctx.zf, name, max_bytes=10_000_000)
            lines = _extract_smartart_lines(raw)
        except DocumentCorruptError:
            continue
        if lines:
            out.append(_OutBlock("\n".join(f"- {ln}" for ln in lines), kind="list"))
    return out


def _extract_comments_blocks(
    zf: zipfile.ZipFile,
    zip_names_lower: dict[str, str],
    ctx: _DocxContext,
    *,
    walk_body: _WalkBodyFn,
) -> list[_OutBlock]:
    """Extract author/date/text comments from word/comments.xml as a clean section."""
    comments_xml = read_optional_zip_member(zf, zip_names_lower, "word/comments.xml")
    if not comments_xml:
        return []
    try:
        root = safe_xml_frombytes(comments_xml)
    except DocumentCorruptError:
        return []

    comment_rels = parse_part_rels(zf, zip_names_lower, "word/comments.xml") or ctx.rels
    comment_ctx = ctx.with_rels(comment_rels)

    lines: list[str] = []
    for comment in _iter_effective_children(root):
        if xml_local_name(comment.tag) != "comment":
            continue
        author = (comment.get(_wq("author")) or "").strip()
        raw_date = (comment.get(_wq("date")) or "").strip()
        date_str = raw_date.split("T", 1)[0] if "T" in raw_date else raw_date
        inner: list[_OutBlock] = []
        walk_body(comment, comment_ctx, inner)
        text = " ".join(b.text.strip() for b in inner if b.text.strip())
        if not text:
            continue
        if author and date_str:
            prefix = f"**{author}** ({date_str}): "
        elif author:
            prefix = f"**{author}**: "
        elif date_str:
            prefix = f"({date_str}): "
        else:
            prefix = ""
        lines.append(f"> {prefix}{text}")
    ctx.image_limit_warned = comment_ctx.image_limit_warned
    if not lines:
        return []
    return [_OutBlock("## Comments"), _OutBlock("\n".join(lines))]


def _extract_notes_blocks(
    zf: zipfile.ZipFile,
    zip_names_lower: dict[str, str],
    part_name: str,
    note_tag: str,
    ctx: _DocxContext,
    *,
    walk_body: _WalkBodyFn,
) -> list[_OutBlock]:
    """Extract footnote or endnote blocks from word/footnotes.xml or word/endnotes.xml."""
    notes_xml = read_optional_zip_member(zf, zip_names_lower, part_name)
    if not notes_xml:
        return []
    try:
        root = safe_xml_frombytes(notes_xml)
    except DocumentCorruptError:
        return []

    note_rels = parse_part_rels(zf, zip_names_lower, part_name) or ctx.rels
    note_ctx = ctx.with_rels(note_rels)
    out: list[_OutBlock] = []
    for note in _iter_effective_children(root):
        if xml_local_name(note.tag) != note_tag:
            continue
        ntype = note.get(_wq("type")) or ""
        if ntype in _SKIP_NOTE_TYPES:
            continue
        note_id = (note.get(_wq("id")) or "").strip()
        inner: list[_OutBlock] = []
        walk_body(note, note_ctx, inner)
        text = " ".join(b.text.strip() for b in inner if b.text.strip())
        if text:
            label = f"[^{note_id}]: " if note_id else "- "
            out.append(_OutBlock(f"{label}{text}"))
    ctx.image_limit_warned = note_ctx.image_limit_warned
    return out
