"""Born-digital PDF extractor orchestration: triage, layout assembly, and image merging."""

from __future__ import annotations

import asyncio
import io
from dataclasses import dataclass
from typing import Literal

import pdfplumber
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from .pdf_images import (
    _MAX_OBJECT_DEPTH,
    SCAN_COVERAGE,
    _close_owned_bitmap,
    _extract_bitmap_pil,
    _finalize_images,
    _ImageStore,
    _render_page_image,
    _RenderedPage,
)
from .pdf_images import _collect_page_images as _collect_page_images_impl
from .pdf_layout import (
    _Block,
    _build_pdf_line,
    _clean_pdf_text,
    _compute_doc_body_font_size,
    _extract_page_columns,
    _extract_tables,
    _group_column_lines,
    _join_page_blocks,
    _PdfLine,
    _strip_running_hf_lines,
)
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

PageKind = Literal["digital", "hybrid", "full_scan", "vector_only", "blank"]

MIN_CHARS = 20
GARBAGE_SHARE = 0.3
INVISIBLE_SHARE = 0.8

# Re-export symbols consumed by tests/documents/test_pdf.py and peer modules.
__all__ = [
    "PdfExtractor",
    "parse_pdf_sync",
    "_ImageStore",
    "_PdfLine",
    "_TriagePage",
    "_build_pdf_line",
    "_classify_page",
    "_clean_pdf_text",
    "_close_owned_bitmap",
    "_collect_page_images",
    "_extract_bitmap_pil",
    "_extract_tables",
    "_group_column_lines",
]


@dataclass(frozen=True)
class _TriagePage:
    number: int
    kind: PageKind
    chars: int
    image_coverage: float


def _collect_page_images(
    pdf_page: pdfium.PdfPage,
    page_info: _TriagePage,
    limits: ParseLimits,
    store: _ImageStore,
) -> None:
    # Forward _extract_bitmap_pil from this module so patch("...pdf._extract_bitmap_pil") works.
    _collect_page_images_impl(
        pdf_page,
        page_info,
        limits,
        store,
        bitmap_extractor=_extract_bitmap_pil,
    )


def _classify_page(page: pdfium.PdfPage) -> tuple[PageKind, int, float]:
    width, height = page.get_size()
    area = max(width * height, 1.0)
    covered = 0.0
    drawn = False
    has_paths = False
    texts = 0
    invisible = 0
    for obj in page.get_objects(max_depth=_MAX_OBJECT_DEPTH):
        if obj.type == pdfium_c.FPDF_PAGEOBJ_TEXT:
            texts += 1
            mode = pdfium_c.FPDFTextObj_GetTextRenderMode(obj.raw)
            invisible += mode == pdfium_c.FPDF_TEXTRENDERMODE_INVISIBLE
            continue
        drawn = True
        if obj.type == pdfium_c.FPDF_PAGEOBJ_PATH:
            has_paths = True
        elif obj.type == pdfium_c.FPDF_PAGEOBJ_IMAGE:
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
    if has_paths:
        return "vector_only", chars, coverage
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


def _assemble_page_blocks(
    col_groups: list[list[_PdfLine]],
    extra_blocks: list[_Block],
    body_font_size: float,
    known_sections: set[str],
) -> list[_Block]:
    if len(col_groups) > 1:
        top_groups = col_groups[:-2]
        left_group, right_group = col_groups[-2], col_groups[-1]
        top_blocks: list[_Block] = []
        for group in top_groups:
            top_blocks.extend(_group_column_lines(group, body_font_size, known_sections))
        left_blocks = _group_column_lines(left_group, body_font_size, known_sections)
        right_blocks = _group_column_lines(right_group, body_font_size, known_sections)
        body_top = min(ln.top for ln in (*left_group, *right_group))
        body_bottom = max(ln.bottom for ln in (*left_group, *right_group))
        gutter_mid = (
            max(ln.x1 for ln in left_group) + min(ln.x0 for ln in right_group)
        ) / 2.0

        above_extra: list[_Block] = []
        below_extra: list[_Block] = []
        for item in extra_blocks:
            if item.top < body_top:
                above_extra.append(item)
            elif item.top >= body_bottom:
                below_extra.append(item)
            elif item.x0 < gutter_mid:
                left_blocks.append(item)
            else:
                right_blocks.append(item)

        top_combined = sorted(top_blocks + above_extra, key=lambda b: (b.top, b.x0))
        left_blocks.sort(key=lambda b: (b.top, b.x0))
        right_blocks.sort(key=lambda b: (b.top, b.x0))
        below_extra.sort(key=lambda b: (b.top, b.x0))
        return top_combined + left_blocks + right_blocks + below_extra
    if col_groups:
        prose_blocks = _group_column_lines(col_groups[0], body_font_size, known_sections)
        return sorted(prose_blocks + extra_blocks, key=lambda b: (b.top, b.x0))
    return sorted(extra_blocks, key=lambda b: (b.top, b.x0))


def _extract_single_pdf_page(
    pl_page: pdfplumber.page.Page,
    info: _TriagePage,
) -> tuple[tuple[float, float], list[_Block] | None, list[list[_PdfLine]]]:
    """Extract page dimensions, optional tables, and column text lines from a single page."""
    try:
        dims = (float(pl_page.width), float(pl_page.height))
        if info.kind in ("digital", "hybrid"):
            table_blocks, table_bboxes = _extract_tables(pl_page)
            return dims, table_blocks, _extract_page_columns(pl_page, table_bboxes)
        return dims, None, _extract_page_columns(pl_page, [])
    finally:
        pl_page.flush_cache()


def _extract_text_and_images(
    data: bytes,
    pdf: pdfium.PdfDocument,
    text_pages: list[_TriagePage],
    limits: ParseLimits,
    image_store: _ImageStore,
) -> tuple[dict[int, list[_Block]], dict[int, list[list[_PdfLine]]], dict[int, tuple[float, float]]]:
    tables_by_page: dict[int, list[_Block]] = {}
    columns_by_page: dict[int, list[list[_PdfLine]]] = {}
    page_dims: dict[int, tuple[float, float]] = {}
    if not text_pages:
        return tables_by_page, columns_by_page, page_dims

    with pdfplumber.open(io.BytesIO(data)) as pl_pdf:
        for info in text_pages:
            idx = info.number - 1
            dims, table_blocks, columns = _extract_single_pdf_page(pl_pdf.pages[idx], info)
            page_dims[info.number] = dims
            if table_blocks is not None:
                tables_by_page[info.number] = table_blocks
            columns_by_page[info.number] = columns
            if info.kind in ("digital", "hybrid"):
                pdf_page = pdf[idx]
                try:
                    _collect_page_images(pdf_page, info, limits, image_store)
                finally:
                    pdf_page.close()
    return tables_by_page, columns_by_page, page_dims


def _render_target_pages(
    pdf: pdfium.PdfDocument,
    render_targets: list[_TriagePage],
    limits: ParseLimits,
) -> tuple[dict[int, _RenderedPage], bool]:
    rendered_pages: dict[int, _RenderedPage] = {}
    render_limit_reached = False
    for info in render_targets:
        if len(rendered_pages) >= limits.max_images:
            render_limit_reached = True
            continue
        alt = (
            f"Страница {info.number} (скан)"
            if info.kind == "full_scan"
            else f"Страница {info.number} (вектор)"
        )
        pdf_page = pdf[info.number - 1]
        try:
            rendered = _render_page_image(pdf_page, info.number, alt=alt, limits=limits)
        finally:
            pdf_page.close()
        if rendered is not None:
            rendered_pages[info.number] = rendered
    return rendered_pages, render_limit_reached


def _append_rendered_page_images(
    rendered_pages: dict[int, _RenderedPage],
    images: list[ExtractedImage],
) -> dict[int, str]:
    rendered_md_by_page: dict[int, str] = {}
    for pnum in sorted(rendered_pages):
        rp = rendered_pages[pnum]
        idx = len(images) + 1
        img_id = f"img-{idx}"
        images.append(
            ExtractedImage(
                id=img_id,
                filename=f"image-{idx}{rp.ext}",
                mime_type=rp.mime_type,
                data=rp.data,
                width=rp.width,
                height=rp.height,
                page=pnum,
                alt=rp.alt,
                role="page_render",
            )
        )
        rendered_md_by_page[pnum] = f"![{rp.alt}](doc-image://{img_id})"
    return rendered_md_by_page


def _finalize_pdf_pages(
    triage: list[_TriagePage],
    text_pages: list[_TriagePage],
    columns_by_page: dict[int, list[list[_PdfLine]]],
    tables_by_page: dict[int, list[_Block]],
    img_blocks_by_page: dict[int, list[_Block]],
    rendered_md_by_page: dict[int, str],
) -> tuple[list[PageContent], list[str]]:
    flat_lines_by_page = {
        pnum: [ln for col in cols for ln in col] for pnum, cols in columns_by_page.items()
    }
    body_font_size = _compute_doc_body_font_size(flat_lines_by_page)
    known_sections: set[str] = set()
    page_md_by_num: dict[int, str] = {}

    for info in text_pages:
        pnum = info.number
        col_groups = [c for c in columns_by_page.get(pnum, []) if c]
        extra = tables_by_page.get(pnum, []) + img_blocks_by_page.get(pnum, [])
        combined = _assemble_page_blocks(col_groups, extra, body_font_size, known_sections)
        page_md_by_num[pnum] = _join_page_blocks(combined)

    pages_out: list[PageContent] = []
    md_parts: list[str] = []
    for info in triage:
        if info.kind == "full_scan":
            rendered_md = rendered_md_by_page.get(info.number, "")
            if rendered_md:
                pages_out.append(PageContent(info.number, rendered_md, "rendered_scan"))
                md_parts.append(f"<!-- page:{info.number} -->")
                md_parts.append(rendered_md)
            else:
                pages_out.append(PageContent(info.number, "", "skipped_scan"))
            continue
        if info.kind == "blank":
            pages_out.append(PageContent(info.number, "", "blank"))
            continue
        if info.kind == "vector_only":
            parts = [
                p
                for p in (page_md_by_num.get(info.number, ""), rendered_md_by_page.get(info.number, ""))
                if p.strip()
            ]
            page_md = "\n\n".join(parts)
            pages_out.append(PageContent(info.number, page_md, "ok"))
            if page_md.strip():
                if md_parts or (len(triage) > 1 and info.number > 1) or info.number in rendered_md_by_page:
                    md_parts.append(f"<!-- page:{info.number} -->")
                md_parts.append(page_md)
            continue
        page_md = page_md_by_num.get(info.number, "")
        status = "hybrid" if info.kind == "hybrid" else "ok"
        pages_out.append(PageContent(info.number, page_md, status))
        if page_md.strip():
            if md_parts or (len(triage) > 1 and info.number > 1):
                md_parts.append(f"<!-- page:{info.number} -->")
            md_parts.append(page_md)
    return pages_out, md_parts


def _append_page_warnings(
    warnings: list[ParseWarning],
    *,
    hybrid_pages: list[int],
    vector_pages: list[int],
) -> None:
    if hybrid_pages:
        warnings.append(
            ParseWarning(
                code="hybrid_ocr_layer",
                message=f"Pages contain an OCR text layer over scan imagery: {hybrid_pages}.",
                pages=tuple(hybrid_pages),
            )
        )
    if vector_pages:
        warnings.append(
            ParseWarning(
                code="vector_only",
                message=f"Pages contain vector graphics with minimal text: {vector_pages}.",
                pages=tuple(vector_pages),
            )
        )


def _append_scan_warnings(
    warnings: list[ParseWarning],
    *,
    rendered_scan_pages: list[int],
    skipped_scan_pages: list[int],
) -> None:
    if rendered_scan_pages:
        warnings.append(
            ParseWarning(
                code="scanned_pdf_vision",
                message=f"Scanned pages were rendered as images for vision analysis: {rendered_scan_pages}.",
                pages=tuple(rendered_scan_pages),
            )
        )
    if skipped_scan_pages:
        warnings.append(
            ParseWarning(
                code="partial_scan",
                message=f"Scanned pages without usable text layer were skipped: {skipped_scan_pages}.",
                pages=tuple(skipped_scan_pages),
            )
        )


def parse_pdf_sync(data: bytes, *, limits: ParseLimits) -> ParsedDocument:
    pdf = _open_pdfium(data)
    warnings: list[ParseWarning] = []
    image_store = _ImageStore()
    try:
        try:
            triage = _triage_pdf_document(pdf, limits)
            usable_pages = [p for p in triage if p.kind in ("digital", "hybrid")]
            scan_pages = [p.number for p in triage if p.kind == "full_scan"]
            vector_pages = [p.number for p in triage if p.kind == "vector_only"]
            hybrid_pages = [p.number for p in triage if p.kind == "hybrid"]
            render_targets = [p for p in triage if p.kind in ("full_scan", "vector_only")]
            if not usable_pages and not render_targets:
                raise EmptyDocumentError("PDF contains only blank pages.")

            _append_page_warnings(warnings, hybrid_pages=hybrid_pages, vector_pages=vector_pages)
            text_pages = usable_pages + [
                p for p in triage if p.kind == "vector_only" and p.chars > 0
            ]
            tables_by_page, columns_by_page, page_dims = _extract_text_and_images(
                data, pdf, text_pages, limits, image_store
            )
            rendered_pages, render_limit_reached = _render_target_pages(pdf, render_targets, limits)
        except DocumentParseError:
            raise
        except Exception as exc:
            raise DocumentCorruptError("Не удалось разобрать PDF-файл.") from exc
    finally:
        pdf.close()

    if render_limit_reached:
        warnings.append(
            ParseWarning(
                code="images_limit_reached",
                message=(
                    f"Embedded image limit ({limits.max_images}) reached; "
                    "extra images were skipped."
                ),
            )
        )

    _strip_running_hf_lines(columns_by_page, {pnum: h for pnum, (_w, h) in page_dims.items()})
    images, img_blocks_by_page = _finalize_images(
        image_store,
        len(usable_pages),
        limits,
        warnings,
        reserved_slots=len(rendered_pages),
    )
    rendered_md_by_page = _append_rendered_page_images(rendered_pages, images)
    rendered_scan_pages = [p for p in scan_pages if p in rendered_md_by_page]
    skipped_scan_pages = [p for p in scan_pages if p not in rendered_md_by_page]
    _append_scan_warnings(
        warnings,
        rendered_scan_pages=rendered_scan_pages,
        skipped_scan_pages=skipped_scan_pages,
    )

    pages_out, md_parts = _finalize_pdf_pages(
        triage,
        text_pages,
        columns_by_page,
        tables_by_page,
        img_blocks_by_page,
        rendered_md_by_page,
    )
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
            "rendered_scan_pages": rendered_scan_pages,
            "skipped_scan_pages": skipped_scan_pages,
            "vector_only_pages": vector_pages,
            "hybrid_pages": hybrid_pages,
        },
    )


class PdfExtractor:
    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        return await asyncio.to_thread(parse_pdf_sync, data, limits=limits)
