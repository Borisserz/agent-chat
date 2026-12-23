"""Pure safe-lxml DOCX extractor orchestration: tables, notes, block assembly, and DocxExtractor."""

from __future__ import annotations

import asyncio
import zipfile

from lxml import etree

from .docx_inline import (
    _NS,
    _DocxContext,
    _OutBlock,
    _StyleIndex,
    _collect_inline_segments,
    _find_zip_member,
    _heading_markdown,
    _is_list_block,
    _iter_effective_children,
    _paragraph_heading_level,
    _paragraph_style_id,
    _parse_core_metadata,
    _parse_rels,
    _read_optional_zip_member,
    _render_segments,
    _split_on_page_breaks,
    _split_segments_at_plain_offset,
    _wq,
)
from .headings import heading_level, section_number, split_glued_heading
from .numbering import Numbering, list_bullet
from .security import open_safe_zip, safe_read_zip_member, safe_xml_frombytes
from .tables import TableCell, render_table
from .types import (
    DocumentCorruptError,
    EmptyDocumentError,
    PageContent,
    ParsedDocument,
    ParseLimits,
    truncate_markdown,
)
from .utils import format_code_fence, safe_int, xml_local_name

_MAX_TABLE_SPAN = 64
_SKIP_NOTE_TYPES = frozenset(("separator", "continuationSeparator", "continuationNotice"))


def _process_paragraph(p: etree._Element, ctx: _DocxContext) -> list[_OutBlock]:
    para_style_id = _paragraph_style_id(p)
    txbx_nodes: list[etree._Element] = []
    segments = _collect_inline_segments(p, para_style_id, ctx, txbx_nodes)
    chunks = _split_on_page_breaks(segments)
    style_level = _paragraph_heading_level(p, para_style_id, ctx)

    blocks: list[_OutBlock] = []
    marker: str | None = None
    ilvl = 0
    marker_resolved = False

    for chunk in chunks:
        md_text, plain_text, whole_bold, has_block_math, is_mono, code_text = _render_segments(chunk)
        if not md_text and not code_text:
            continue

        if not marker_resolved:
            marker, ilvl = ctx.numbering.marker_with_level(p)
            marker_resolved = True

        if style_level is not None and (plain_text or md_text):
            clean_heading = _heading_markdown(chunk, plain_text, whole_bold=whole_bold)
            if marker:
                clean_heading = f"{marker} {clean_heading}"
            if sec := section_number(plain_text if not marker else f"{marker} {plain_text}"):
                ctx.known_sections.add(sec)
            blocks.append(_OutBlock(f"{'#' * style_level} {clean_heading}"))
            continue

        if marker is not None:
            indent = "  " * min(ilvl, 6)
            blocks.append(_OutBlock(f"{indent}{list_bullet(marker)} {md_text}", kind="list"))
            continue

        if is_mono and code_text.strip():
            blocks.append(_OutBlock(code_text, kind="code"))
            continue

        if not has_block_math and plain_text and not md_text.startswith("!["):
            glued = split_glued_heading(plain_text, known=ctx.known_sections)
            if glued is not None:
                lvl, heading_txt, body_txt = glued
                if sec := section_number(heading_txt):
                    ctx.known_sections.add(sec)
                body_offset = plain_text.find(body_txt)
                if body_offset > 0:
                    _, body_segs = _split_segments_at_plain_offset(chunk, body_offset)
                    body_md, _, _, _, _, _ = _render_segments(body_segs)
                    body_out = body_md or body_txt
                else:
                    body_out = body_txt
                blocks.append(_OutBlock(f"{'#' * lvl} {heading_txt}"))
                blocks.append(_OutBlock(body_out))
                continue

            detected = heading_level(
                plain_text, bold=whole_bold, in_list=False, known=ctx.known_sections
            )
            if detected is not None:
                if sec := section_number(plain_text):
                    ctx.known_sections.add(sec)
                clean_heading = _heading_markdown(chunk, plain_text, whole_bold=whole_bold)
                blocks.append(_OutBlock(f"{'#' * detected} {clean_heading}"))
                continue

        blocks.append(_OutBlock(md_text))

    for txbx in txbx_nodes:
        _walk_body(txbx, ctx, blocks)
    return blocks


def _flatten_nested_table(tbl: etree._Element, ctx: _DocxContext) -> list[str]:
    lines: list[str] = []
    for child in _iter_effective_children(tbl):
        if xml_local_name(child.tag) != "tr":
            continue
        row_texts: list[str] = []
        for tc in _iter_effective_children(child):
            if xml_local_name(tc.tag) != "tc":
                continue
            cell_parts: list[str] = []
            txbx_nodes: list[etree._Element] = []
            for item in _iter_effective_children(tc):
                itag = xml_local_name(item.tag)
                if itag == "p":
                    segs = _collect_inline_segments(item, _paragraph_style_id(item), ctx, txbx_nodes)
                    md_t, _, _, _, _, _ = _render_segments(segs)
                    if md_t:
                        cell_parts.append(md_t)
                elif itag == "tbl":
                    cell_parts.extend(_flatten_nested_table(item, ctx))
            for txbx in txbx_nodes:
                txbx_blocks: list[_OutBlock] = []
                _walk_body(txbx, ctx, txbx_blocks)
                cell_parts.extend(b.text for b in txbx_blocks if b.text.strip())
            if (joined := " ".join(cell_parts).strip()):
                row_texts.append(joined)
        if row_texts:
            lines.append("; ".join(dict.fromkeys(row_texts)))
    return lines


def _extract_cell_content(tc: etree._Element, ctx: _DocxContext) -> tuple[tuple[str, ...], bool]:
    lines: list[str] = []
    txbx_nodes: list[etree._Element] = []
    all_bold = True
    any_text = False
    for child in _iter_effective_children(tc):
        tag = xml_local_name(child.tag)
        if tag == "p":
            segs = _collect_inline_segments(child, _paragraph_style_id(child), ctx, txbx_nodes)
            md_text, plain_text, p_bold, _, _, _ = _render_segments(segs)
            if not md_text:
                continue
            marker, _ = ctx.numbering.marker_with_level(child)
            if marker is not None:
                md_text = f"{list_bullet(marker)} {md_text}"
            lines.append(md_text)
            if plain_text:
                any_text = True
                if not p_bold:
                    all_bold = False
        elif tag == "tbl":
            lines.extend(_flatten_nested_table(child, ctx))
    for txbx in txbx_nodes:
        txbx_blocks: list[_OutBlock] = []
        _walk_body(txbx, ctx, txbx_blocks)
        lines.extend(b.text for b in txbx_blocks if b.text.strip())
    return tuple(lines), (any_text and all_bold)


def _process_table(tbl: etree._Element, ctx: _DocxContext) -> list[_OutBlock]:
    grid: list[list[TableCell]] = []
    row_elements = [c for c in _iter_effective_children(tbl) if xml_local_name(c.tag) == "tr"]

    for r_idx, tr in enumerate(row_elements):
        row_cells: list[TableCell] = []
        trpr = tr.find("w:trPr", _NS)
        gb_el = trpr.find("w:gridBefore", _NS) if trpr is not None else None
        grid_before = min(
            max(safe_int(gb_el.get(_wq("val")) if gb_el is not None else None, 0), 0),
            _MAX_TABLE_SPAN,
        )
        for _ in range(grid_before):
            row_cells.append(TableCell((), False, (r_idx, len(row_cells)), False, False))

        for tc in _iter_effective_children(tr):
            if xml_local_name(tc.tag) != "tc":
                continue
            tcpr = tc.find("w:tcPr", _NS)
            span_el = tcpr.find("w:gridSpan", _NS) if tcpr is not None else None
            col_span = min(
                max(safe_int(span_el.get(_wq("val")) if span_el is not None else None, 1), 1),
                _MAX_TABLE_SPAN,
            )
            vmerge_el = tcpr.find("w:vMerge", _NS) if tcpr is not None else None
            vmerge_val = (vmerge_el.get(_wq("val")) or "continue").lower() if vmerge_el is not None else None

            start_col = len(row_cells)
            if vmerge_val == "continue" and r_idx > 0 and start_col < len(grid[r_idx - 1]):
                above = grid[r_idx - 1][start_col]
                for offset in range(col_span):
                    row_cells.append(
                        TableCell(above.lines, above.bold, above.origin, offset > 0, True)
                    )
            else:
                lines, bold = _extract_cell_content(tc, ctx)
                origin = (r_idx, start_col)
                for offset in range(col_span):
                    row_cells.append(TableCell(lines, bold, origin, offset > 0, False))
        grid.append(row_cells)

    return [
        _OutBlock(part, kind="list" if _is_list_block(part) else "block")
        for part in render_table(grid, bordered=True)
    ]


def _walk_body(container: etree._Element, ctx: _DocxContext, blocks: list[_OutBlock]) -> None:
    for child in _iter_effective_children(container):
        tag = xml_local_name(child.tag)
        if tag == "p":
            blocks.extend(_process_paragraph(child, ctx))
        elif tag == "tbl":
            blocks.extend(_process_table(child, ctx))


def _join_blocks(blocks: list[_OutBlock]) -> str:
    """Join blocks using tight newlines for lists and fenced blocks for consecutive monospace lines."""
    out: list[str] = []
    list_buf: list[str] = []
    code_buf: list[str] = []

    def flush() -> None:
        if list_buf:
            out.append("\n".join(list_buf))
            list_buf.clear()
        if code_buf:
            out.append(format_code_fence(code_buf))
            code_buf.clear()

    for blk in blocks:
        if not blk.text.strip():
            continue
        is_list_like = blk.kind == "list" or (
            blk.kind == "block" and _is_list_block(blk.text)
        )
        if is_list_like:
            if code_buf:
                flush()
            list_buf.append(blk.text)
        elif blk.kind == "code":
            if list_buf:
                flush()
            code_buf.append(blk.text)
        else:
            flush()
            out.append(blk.text)
    flush()
    return "\n\n".join(out)


def _extract_notes_blocks(
    zf: zipfile.ZipFile,
    zip_names_lower: dict[str, str],
    part_name: str,
    rels_name: str,
    note_tag: str,
    ctx: _DocxContext,
) -> list[_OutBlock]:
    notes_xml = _read_optional_zip_member(zf, zip_names_lower, part_name)
    if not notes_xml:
        return []
    try:
        root = safe_xml_frombytes(notes_xml)
    except DocumentCorruptError:
        return []

    note_rels_xml = _read_optional_zip_member(zf, zip_names_lower, rels_name)
    note_rels = _parse_rels(note_rels_xml) if note_rels_xml else ctx.rels
    note_ctx = _DocxContext(
        zf=ctx.zf,
        zip_names=ctx.zip_names,
        zip_names_lower=ctx.zip_names_lower,
        rels=note_rels,
        styles=ctx.styles,
        numbering=ctx.numbering,
        limits=ctx.limits,
        images=ctx.images,
        image_by_target=ctx.image_by_target,
        warnings=ctx.warnings,
        image_limit_warned=ctx.image_limit_warned,
        known_sections=ctx.known_sections,
        seen_txbx=ctx.seen_txbx,
    )
    out: list[_OutBlock] = []
    for note in _iter_effective_children(root):
        if xml_local_name(note.tag) != note_tag:
            continue
        ntype = note.get(_wq("type")) or ""
        if ntype in _SKIP_NOTE_TYPES:
            continue
        note_id = (note.get(_wq("id")) or "").strip()
        inner: list[_OutBlock] = []
        _walk_body(note, note_ctx, inner)
        text = " ".join(b.text.strip() for b in inner if b.text.strip())
        if text:
            label = f"[^{note_id}]: " if note_id else "- "
            out.append(_OutBlock(f"{label}{text}"))
    ctx.image_limit_warned = note_ctx.image_limit_warned
    return out


def parse_docx_sync(data: bytes, *, limits: ParseLimits) -> ParsedDocument:
    with open_safe_zip(data) as zf:
        zip_names = set(zf.namelist())
        zip_names_lower = {name.lower(): name for name in zip_names}
        doc_member = _find_zip_member(zip_names_lower, "word/document.xml")
        if doc_member is None:
            raise DocumentCorruptError("DOCX archive is missing word/document.xml.")

        doc_root = safe_xml_frombytes(safe_read_zip_member(zf, doc_member))
        numbering_xml = _read_optional_zip_member(zf, zip_names_lower, "word/numbering.xml")
        styles_xml = _read_optional_zip_member(zf, zip_names_lower, "word/styles.xml")
        styles_root = safe_xml_frombytes(styles_xml) if styles_xml else None
        rels_xml = _read_optional_zip_member(zf, zip_names_lower, "word/_rels/document.xml.rels")
        core_xml = _read_optional_zip_member(
            zf, zip_names_lower, "docProps/core.xml", max_bytes=2 * 1024 * 1024
        )

        body = doc_root.find("w:body", _NS)
        if body is None:
            raise DocumentCorruptError("DOCX document.xml is missing w:body.")

        ctx = _DocxContext(
            zf=zf,
            zip_names=zip_names,
            zip_names_lower=zip_names_lower,
            rels=_parse_rels(rels_xml),
            styles=_StyleIndex(styles_root),
            numbering=Numbering(numbering_xml, styles_root),
            limits=limits,
        )
        blocks: list[_OutBlock] = []
        _walk_body(body, ctx, blocks)
        blocks.extend(
            _extract_notes_blocks(
                zf, zip_names_lower, "word/footnotes.xml", "word/_rels/footnotes.xml.rels", "footnote", ctx
            )
        )
        blocks.extend(
            _extract_notes_blocks(
                zf, zip_names_lower, "word/endnotes.xml", "word/_rels/endnotes.xml.rels", "endnote", ctx
            )
        )
        metadata = _parse_core_metadata(core_xml)
        metadata["image_count"] = len(ctx.images)

    raw_markdown = _join_blocks(blocks)
    if not raw_markdown.strip() and not ctx.images:
        raise EmptyDocumentError("DOCX document contains no readable text or images.")

    markdown = truncate_markdown(raw_markdown, limits, ctx.warnings)
    page = PageContent(page_number=1, markdown=markdown, status="ok")
    return ParsedDocument(
        format="docx",
        markdown=markdown,
        pages=(page,),
        page_count=1,
        char_count=len(markdown),
        warnings=tuple(ctx.warnings),
        images=tuple(ctx.images),
        metadata=metadata,
    )


class DocxExtractor:
    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        return await asyncio.to_thread(parse_docx_sync, data, limits=limits)
