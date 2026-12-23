"""Selective slide PNG rendering and SmartArt/diagram detection for PPTX extraction."""

from __future__ import annotations

import asyncio
import logging
import zipfile
from dataclasses import dataclass
from typing import Any

import pypdfium2 as pdfium
from lxml import etree
from pptx.enum.shapes import MSO_SHAPE_TYPE

from . import convert_doc
from .image import MAX_RENDER_PIXELS, compute_render_scale, encode_pil_image
from .ooxml import extract_smartart_lines, lookup_zip_target, parse_rels_xml
from .pptx_shapes import safe_shape_type
from .security import open_safe_zip, safe_read_zip_member, validate_image_bytes
from .types import (
    DocumentCorruptError,
    DocumentParseError,
    ExtractedImage,
    ParseLimits,
    ParseWarning,
    ZipBombError,
)
from .utils import xml_local_name

logger = logging.getLogger(__name__)

_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram"

_RENDER_SCALE = 150.0 / 72.0
_MAX_RENDER_SIDE = 1600
_MAX_GROUP_DEPTH = 10
_DIAGRAM_LOW_TEXT_CHARS = 200
_DIAGRAM_AVG_CHARS_PER_SHAPE = 40
_DIAGRAM_NODE_MAX_LABEL_CHARS = 40


@dataclass(frozen=True)
class SlideRenderCandidate:
    slide_number: int
    visible_index: int
    reason: str


def has_smartart_element(shape_el: etree._Element) -> bool:
    """Return True if a graphicFrame shape element references a DrawingML SmartArt diagram."""
    for gd in shape_el.iter(f"{{{_A}}}graphicData"):
        if "diagram" in (gd.get("uri") or "").lower():
            return True
    return shape_el.find(f".//{{{_DGM}}}relIds") is not None


def extract_smartart_text(
    zf: zipfile.ZipFile,
    zip_names: set[str],
    zip_names_lower: dict[str, str],
    slide_part_path: str,
    slide_rels: dict[str, tuple[str, str, str]],
    shape_el: etree._Element,
) -> list[str]:
    """Safely extract text nodes from SmartArt ppt/diagrams/data*.xml referenced by dgm:relIds."""
    rel_ids = shape_el.find(f".//{{{_DGM}}}relIds")
    if rel_ids is None:
        return []
    dm_rid = rel_ids.get(f"{{{_R}}}dm")
    if not dm_rid or dm_rid not in slide_rels:
        return []
    target, mode, _ = slide_rels[dm_rid]
    if mode.lower() == "external":
        return []
    member = lookup_zip_target(zip_names, zip_names_lower, target, base_part=slide_part_path)
    if member is None:
        return []
    try:
        raw = safe_read_zip_member(zf, member, max_bytes=10 * 1024 * 1024)
        return extract_smartart_lines(raw, dedupe=True)
    except DocumentCorruptError as exc:
        logger.debug("Failed to extract SmartArt part '%s': %s", member, exc)
        return []


def _is_meaningful_diagram_shape(shape: Any) -> bool:
    """Return True if an auto-shape/freeform looks like a diagram node rather than a bare accent rect."""
    prst_el = shape._element.find(f".//{{{_A}}}prstGeom")
    prst = (prst_el.get("prst") or "").lower() if prst_el is not None else ""
    if prst and prst != "rect":
        return True
    if not prst and shape.shape_type == MSO_SHAPE_TYPE.FREEFORM:
        return True
    if getattr(shape, "has_text_frame", False):
        text = (shape.text_frame.text or "").strip()
        if 0 < len(text) <= _DIAGRAM_NODE_MAX_LABEL_CHARS:
            return True
    return False


def _count_diagram_elements(shapes: Any, depth: int = 0) -> tuple[int, int, int, int]:
    """Return (connectors, visual_auto_shapes, diagram_nodes, free_text_boxes) across shapes/groups."""
    if depth > _MAX_GROUP_DEPTH:
        return 0, 0, 0, 0
    connectors = 0
    visual_shapes = 0
    diagram_nodes = 0
    text_boxes = 0
    for shape in shapes:
        stype = safe_shape_type(shape)
        if stype == MSO_SHAPE_TYPE.GROUP:
            c, v, d, t = _count_diagram_elements(shape.shapes, depth + 1)
            connectors += c
            visual_shapes += v
            diagram_nodes += d
            text_boxes += t
            continue
        local_tag = xml_local_name(shape._element.tag)
        if local_tag == "cxnSp" or stype == MSO_SHAPE_TYPE.LINE:
            connectors += 1
        elif stype in (MSO_SHAPE_TYPE.AUTO_SHAPE, MSO_SHAPE_TYPE.FREEFORM):
            if not getattr(shape, "is_placeholder", False):
                visual_shapes += 1
                if _is_meaningful_diagram_shape(shape):
                    diagram_nodes += 1
        elif stype == MSO_SHAPE_TYPE.TEXT_BOX and not getattr(shape, "is_placeholder", False):
            text_boxes += 1
    return connectors, visual_shapes, diagram_nodes, text_boxes


def is_slide_diagram_like(shapes: Any, slide_text_chars: int) -> bool:
    """Heuristically identify slides dominated by flowcharts, connectors, or low-text shape diagrams."""
    connectors, visual_shapes, diagram_nodes, text_boxes = _count_diagram_elements(shapes)
    if connectors >= 3:
        return True
    if connectors >= 1 and (visual_shapes + text_boxes) >= 2:
        return True
    if (
        diagram_nodes >= 3
        and slide_text_chars < _DIAGRAM_LOW_TEXT_CHARS
        and (slide_text_chars / max(diagram_nodes, 1)) < _DIAGRAM_AVG_CHARS_PER_SHAPE
    ):
        return True
    return False


def has_external_non_hyperlink_rels(pptx_bytes: bytes) -> bool:
    """Return True if any PPTX .rels member contains an External non-hyperlink relationship."""
    with open_safe_zip(pptx_bytes) as zf:
        for info in zf.infolist():
            if not info.filename.lower().endswith(".rels"):
                continue
            raw = safe_read_zip_member(zf, info, max_bytes=2 * 1024 * 1024)
            try:
                rels = parse_rels_xml(raw)
            except DocumentCorruptError as exc:
                logger.debug("Ignoring malformed rels '%s' during pre-render scan: %s", info.filename, exc)
                continue
            for _target, mode, rel_type in rels.values():
                if mode.strip().lower() != "external":
                    continue
                if rel_type.strip().lower().endswith("/hyperlink"):
                    continue
                return True
    return False


def render_pdf_slides_sync(
    pdf_bytes: bytes,
    candidates: list[SlideRenderCandidate],
    *,
    total_slides: int,
    visible_slides: int,
    limits: ParseLimits,
    existing_image_count: int,
) -> tuple[dict[int, ExtractedImage], bool]:
    """Render ONLY candidate slide indices from a LibreOffice-exported PDF via pypdfium2."""
    rendered: dict[int, ExtractedImage] = {}
    limit_reached = False
    pdf_doc = pdfium.PdfDocument(pdf_bytes)
    try:
        pdf_page_count = len(pdf_doc)
        next_idx = existing_image_count + 1
        for cand in candidates:
            if existing_image_count + len(rendered) >= limits.max_images:
                limit_reached = True
                break

            if pdf_page_count == total_slides:
                pdf_idx = cand.slide_number - 1
            elif pdf_page_count == visible_slides:
                pdf_idx = cand.visible_index
            elif 0 <= cand.visible_index < pdf_page_count:
                pdf_idx = cand.visible_index
            else:
                continue

            if not (0 <= pdf_idx < pdf_page_count):
                continue

            page = pdf_doc[pdf_idx]
            bitmap = None
            try:
                page_w, page_h = page.get_size()
                scale = compute_render_scale(
                    page_w,
                    page_h,
                    target_scale=_RENDER_SCALE,
                    max_side=_MAX_RENDER_SIDE,
                    max_pixels=MAX_RENDER_PIXELS,
                )
                if scale is None:
                    continue
                bitmap = page.render(scale=scale)
                pil_img = bitmap.to_pil()
                try:
                    if pil_img.width < 1 or pil_img.height < 1:
                        continue
                    raw = encode_pil_image(pil_img, limits.max_image_bytes)
                finally:
                    pil_img.close()
            finally:
                if bitmap is not None:
                    bitmap.close()
                page.close()

            if raw is None:
                continue
            validated = validate_image_bytes(raw, limits.max_image_bytes)
            if validated is None:
                continue
            mime_type, ext, width, height = validated
            img_id = f"img-{next_idx}"
            next_idx += 1
            rendered[cand.slide_number] = ExtractedImage(
                id=img_id,
                filename=f"slide-{cand.slide_number}{ext}",
                mime_type=mime_type,
                data=raw,
                width=width,
                height=height,
                page=cand.slide_number,
                alt=f"Слайд {cand.slide_number} (визуал)",
                role="slide_render",
            )
    finally:
        pdf_doc.close()
    return rendered, limit_reached


async def render_problematic_slides(
    pptx_bytes: bytes,
    candidates: list[SlideRenderCandidate],
    *,
    filename: str,
    total_slides: int,
    visible_slides: int,
    limits: ParseLimits,
    existing_image_count: int,
    warnings: list[ParseWarning],
) -> tuple[dict[int, ExtractedImage], bool]:
    """Convert PPTX->PDF once via LibreOffice and render only problematic slides to images."""
    if not candidates:
        return {}, False
    if existing_image_count >= limits.max_images:
        return {}, True

    try:
        if await asyncio.to_thread(has_external_non_hyperlink_rels, pptx_bytes):
            slide_nums = tuple(c.slide_number for c in candidates)
            warnings.append(
                ParseWarning(
                    code="slide_render_unavailable",
                    message=(
                        f"Visual slide rendering skipped for slides {list(slide_nums)}: "
                        "presentation contains external linked resources."
                    ),
                    pages=slide_nums,
                )
            )
            return {}, False
        pdf_bytes = await convert_doc.convert_pptx_to_pdf_bytes(
            pptx_bytes, filename=filename, limits=limits
        )
        return await asyncio.to_thread(
            render_pdf_slides_sync,
            pdf_bytes,
            candidates,
            total_slides=total_slides,
            visible_slides=visible_slides,
            limits=limits,
            existing_image_count=existing_image_count,
        )
    except ZipBombError:
        raise
    except (DocumentParseError, Exception) as exc:
        logger.debug("Visual slide rendering unavailable for '%s': %s", filename, exc)
        slide_nums = tuple(c.slide_number for c in candidates)
        warnings.append(
            ParseWarning(
                code="slide_render_unavailable",
                message=(
                    f"Visual slide rendering unavailable for slides {list(slide_nums)}: {exc}"
                ),
                pages=slide_nums,
            )
        )
        return {}, False
