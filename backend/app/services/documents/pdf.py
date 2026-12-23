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
    _ImageStore,
    _close_owned_bitmap,
    _collect_page_images as _collect_page_images_impl,
    _extract_bitmap_pil,
    _finalize_images,
)
from .pdf_layout import (
    _Block,
    _PdfLine,
    _build_pdf_line,
    _clean_pdf_text,
    _compute_doc_body_font_size,
    _extract_page_columns,
    _extract_tables,
    _group_column_lines,
    _join_page_blocks,
    _strip_running_hf_lines,
)
from .types import (
    DocumentCorruptError,
    DocumentEncryptedError,
    DocumentParseError,
    EmptyDocumentError,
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


def parse_pdf_sync(data: bytes, *, limits: ParseLimits) -> ParsedDocument:
    pdf = _open_pdfium(data)
    warnings: list[ParseWarning] = []
    image_store = _ImageStore()
    try:
        try:
            triage = _triage_pdf_document(pdf, limits)
        except DocumentParseError:
            raise
        except Exception as exc:
            raise DocumentCorruptError("Не удалось разобрать PDF-файл.") from exc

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
        extra = tables_by_page.get(pnum, []) + img_blocks_by_page.get(pnum, [])
        combined = _assemble_page_blocks(col_groups, extra, body_font_size, known_sections)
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
