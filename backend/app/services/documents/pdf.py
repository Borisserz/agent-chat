"""Born-digital PDF extractor using pypdfium2 triage/images and pdfplumber bbox-filtered layout."""

from __future__ import annotations

import asyncio
import io
import re
from collections import Counter
from dataclasses import dataclass
from typing import Any, Literal

import pdfplumber
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c
from PIL import Image

from .security import validate_image_bytes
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
_TABLE_PAD = 1.0
_HF_MIN_PAGES = 3
_HF_MAX_LEN = 80
_HF_SHARE = 0.6

_LIGATURES = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\ufb05": "st",
        "\ufb06": "st",
        "\u00ad": None,
    }
)
_DIGITS = re.compile(r"\d+")
_MULTI_SPACE = re.compile(r"[ \t\u00a0]+")


@dataclass(frozen=True)
class _TriagePage:
    number: int
    kind: PageKind
    chars: int
    image_coverage: float


@dataclass
class _Block:
    top: float
    x0: float
    text: str
    kind: Literal["prose", "table", "image"]


def _clean_pdf_text(text: str) -> str:
    return _MULTI_SPACE.sub(" ", text.translate(_LIGATURES)).strip()


def _classify_page(page: pdfium.PdfPage) -> tuple[PageKind, int, float]:
    width, height = page.get_size()
    area = max(width * height, 1.0)
    covered = 0.0
    drawn = False
    texts = 0
    invisible = 0
    for obj in page.get_objects():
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
        # Guard texts > 0 so Form XObject pages with 0 top-level text objects aren't misclassified.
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


def _table_to_grid(raw_rows: list[list[str | None]]) -> list[list[TableCell]]:
    grid: list[list[TableCell]] = []
    for r, row in enumerate(raw_rows):
        cells: list[TableCell] = []
        for c, raw in enumerate(row):
            cleaned_lines = tuple(
                ln for ln in (_clean_pdf_text(part) for part in (raw or "").splitlines()) if ln
            )
            cells.append(TableCell(lines=cleaned_lines, bold=False, origin=(r, c)))
        grid.append(cells)
    return grid


def _extract_tables(pl_page: Any) -> tuple[list[_Block], list[tuple[float, float, float, float]]]:
    blocks: list[_Block] = []
    bboxes: list[tuple[float, float, float, float]] = []
    found = pl_page.find_tables(
        table_settings={"vertical_strategy": "lines", "horizontal_strategy": "lines"}
    )
    for tbl in found:
        raw_rows = tbl.extract() or []
        if len(raw_rows) < 2:
            continue
        max_cols = max((len(r) for r in raw_rows if r), default=0)
        if max_cols < 2:
            continue
        rendered = render_table(_table_to_grid(raw_rows))
        if not rendered:
            continue
        x0, top, x1, bottom = tbl.bbox
        bboxes.append((x0 - _TABLE_PAD, top - _TABLE_PAD, x1 + _TABLE_PAD, bottom + _TABLE_PAD))
        blocks.append(_Block(top=top, x0=x0, text="\n\n".join(rendered), kind="table"))
    return blocks, bboxes


def _extract_prose_blocks(
    pl_page: Any, table_bboxes: list[tuple[float, float, float, float]]
) -> list[_Block]:
    if table_bboxes:
        def keep_obj(obj: dict[str, Any]) -> bool:
            if obj.get("object_type") != "char":
                return True
            cx = (obj["x0"] + obj["x1"]) / 2.0
            cy = (obj["top"] + obj["bottom"]) / 2.0
            return not any(
                x0 <= cx <= x1 and top <= cy <= bottom for x0, top, x1, bottom in table_bboxes
            )

        target_page = pl_page.filter(keep_obj)
    else:
        target_page = pl_page

    lines = target_page.extract_text_lines(return_chars=False, strip=True) or []
    cleaned_lines: list[tuple[float, float, float, str]] = []
    for ln in lines:
        txt = _clean_pdf_text(ln.get("text", ""))
        if txt:
            cleaned_lines.append((float(ln["top"]), float(ln["bottom"]), float(ln["x0"]), txt))
    if not cleaned_lines:
        return []

    heights = sorted(max(b - t, 1.0) for t, b, _, _ in cleaned_lines)
    median_h = heights[len(heights) // 2]

    blocks: list[_Block] = []
    cur_top, cur_bottom, cur_x0, cur_text = cleaned_lines[0]
    para_lines = [cur_text]
    for top, bottom, x0, txt in cleaned_lines[1:]:
        gap = top - cur_bottom
        # Start a new paragraph on large vertical gaps or clear bullet boundaries
        if gap > 0.65 * median_h or txt.startswith(("- ", "• ", "* ")):
            blocks.append(_Block(top=cur_top, x0=cur_x0, text=" ".join(para_lines), kind="prose"))
            cur_top, cur_x0 = top, x0
            para_lines = [txt]
        else:
            para_lines.append(txt)
        cur_bottom = max(cur_bottom, bottom)
    blocks.append(_Block(top=cur_top, x0=cur_x0, text=" ".join(para_lines), kind="prose"))
    return blocks


def _encode_pil_image(pil_img: Image.Image, max_bytes: int) -> bytes | None:
    if pil_img.mode not in ("RGB", "RGBA", "L"):
        pil_img = pil_img.convert("RGB")
    buf = io.BytesIO()
    pil_img.save(buf, format="PNG")
    data = buf.getvalue()
    if len(data) <= max_bytes:
        return data
    # Fallback to JPEG if lossless PNG exceeds per-image limit
    rgb = pil_img.convert("RGB")
    buf = io.BytesIO()
    rgb.save(buf, format="JPEG", quality=85)
    data = buf.getvalue()
    return data if len(data) <= max_bytes else None


def _extract_pdf_images(
    pdf_page: pdfium.PdfPage,
    page_num: int,
    limits: ParseLimits,
    images: list[ExtractedImage],
    warnings: list[ParseWarning],
    limit_warned: list[bool],
) -> list[_Block]:
    blocks: list[_Block] = []
    page_height = pdf_page.get_height()
    for obj in pdf_page.get_objects():
        if obj.type != pdfium_c.FPDF_PAGEOBJ_IMAGE:
            continue
        try:
            px_w, px_h = obj.get_px_size()
            if px_w < limits.min_pdf_image_px or px_h < limits.min_pdf_image_px:
                continue
            if len(images) >= limits.max_images:
                if not limit_warned[0]:
                    limit_warned[0] = True
                    warnings.append(
                        ParseWarning(
                            code="images_limit_reached",
                            message=(
                                f"Embedded image limit ({limits.max_images}) reached; "
                                "extra images were skipped."
                            ),
                        )
                    )
                break
            try:
                bmp = obj.get_bitmap(render=False)
                pil_img = bmp.to_pil().copy()
            except Exception:
                bmp = obj.get_bitmap(render=True)
                pil_img = bmp.to_pil().copy()

            img_bytes = _encode_pil_image(pil_img, limits.max_image_bytes)
            if img_bytes is None:
                continue
            validated = validate_image_bytes(img_bytes, limits.max_image_bytes)
            if validated is None:
                continue
            mime_type, ext, width, height = validated

            left, _bottom, _right, top = obj.get_bounds()
            y_top = max(float(page_height) - float(top), 0.0)
            idx = len(images) + 1
            img_id = f"img-{idx}"
            alt = f"Изображение (стр. {page_num})"
            images.append(
                ExtractedImage(
                    id=img_id,
                    filename=f"image-{idx}{ext}",
                    mime_type=mime_type,
                    data=img_bytes,
                    width=width,
                    height=height,
                    page=page_num,
                    alt=alt,
                )
            )
            blocks.append(
                _Block(top=y_top, x0=float(left), text=f"![{alt}](doc-image://{img_id})", kind="image")
            )
        except Exception:
            # Never allow a malformed PDF image stream to fail text extraction
            continue
    return blocks


def _norm_hf(text: str) -> str:
    return _DIGITS.sub("#", text).strip().lower()


def _strip_running_headers_footers(page_blocks: dict[int, list[_Block]]) -> None:
    if len(page_blocks) < _HF_MIN_PAGES:
        return
    threshold = _HF_SHARE * len(page_blocks)
    first_counts: Counter[str] = Counter()
    last_counts: Counter[str] = Counter()
    for blocks in page_blocks.values():
        if not blocks:
            continue
        if blocks[0].kind == "prose" and len(blocks[0].text) <= _HF_MAX_LEN:
            first_counts[_norm_hf(blocks[0].text)] += 1
        if blocks[-1].kind == "prose" and len(blocks[-1].text) <= _HF_MAX_LEN:
            last_counts[_norm_hf(blocks[-1].text)] += 1

    drop_first = {k for k, v in first_counts.items() if v >= threshold}
    drop_last = {k for k, v in last_counts.items() if v >= threshold}

    for blocks in page_blocks.values():
        if blocks and blocks[0].kind == "prose" and len(blocks[0].text) <= _HF_MAX_LEN:
            if _norm_hf(blocks[0].text) in drop_first:
                blocks.pop(0)
        if blocks and blocks[-1].kind == "prose" and len(blocks[-1].text) <= _HF_MAX_LEN:
            if _norm_hf(blocks[-1].text) in drop_last:
                blocks.pop()


def parse_pdf_sync(data: bytes, *, limits: ParseLimits) -> ParsedDocument:
    pdf = _open_pdfium(data)
    warnings: list[ParseWarning] = []
    images: list[ExtractedImage] = []
    limit_warned = [False]
    try:
        triage = _triage_pdf_document(pdf, limits)
        usable_pages = [p for p in triage if p.kind in ("digital", "hybrid")]
        scan_pages = [p.number for p in triage if p.kind == "full_scan"]
        hybrid_pages = [p.number for p in triage if p.kind == "hybrid"]

        if not usable_pages:
            if scan_pages:
                raise ScannedPdfError(
                    "PDF appears to be scanned with no usable text layer."
                )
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

        page_blocks: dict[int, list[_Block]] = {}
        try:
            with pdfplumber.open(io.BytesIO(data)) as pl_pdf:
                for info in usable_pages:
                    idx = info.number - 1
                    pl_page = pl_pdf.pages[idx]
                    table_blocks, table_bboxes = _extract_tables(pl_page)
                    prose_blocks = _extract_prose_blocks(pl_page, table_bboxes)
                    pdf_page = pdf[idx]
                    try:
                        img_blocks = _extract_pdf_images(
                            pdf_page, info.number, limits, images, warnings, limit_warned
                        )
                    finally:
                        pdf_page.close()
                    combined = table_blocks + prose_blocks + img_blocks
                    combined.sort(key=lambda b: (b.top, b.x0))
                    page_blocks[info.number] = combined
        except DocumentParseError:
            raise
        except Exception as exc:
            raise DocumentCorruptError("Не удалось разобрать PDF-файл.") from exc
    finally:
        pdf.close()

    _strip_running_headers_footers(page_blocks)

    pages_out: list[PageContent] = []
    non_empty_pages: list[str] = []
    for info in triage:
        if info.kind == "full_scan":
            pages_out.append(PageContent(info.number, "", "skipped_scan"))
            continue
        if info.kind == "blank":
            pages_out.append(PageContent(info.number, "", "blank"))
            continue
        blocks = page_blocks.get(info.number, [])
        page_md = "\n\n".join(b.text for b in blocks if b.text.strip())
        status = "hybrid" if info.kind == "hybrid" else "ok"
        pages_out.append(PageContent(info.number, page_md, status))
        if page_md.strip():
            non_empty_pages.append(page_md)

    raw_markdown = "\n\n".join(non_empty_pages)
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
