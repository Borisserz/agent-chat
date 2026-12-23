"""Selective slide PNG rendering and SmartArt/diagram detection for PPTX extraction."""

from __future__ import annotations

import asyncio
import io
import re
import zipfile
from dataclasses import dataclass
from typing import Any

import pypdfium2 as pdfium
from lxml import etree
from PIL import Image
from pptx.enum.shapes import MSO_SHAPE_TYPE

from . import convert_doc
from .ooxml import lookup_zip_target
from .pptx_shapes import safe_shape_type
from .security import safe_read_zip_member, safe_xml_frombytes, validate_image_bytes
from .types import (
    DocumentCorruptError,
    DocumentParseError,
    ExtractedImage,
    ParseLimits,
    ParseWarning,
    ZipBombError,
)
from .utils import xml_local_name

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
        root = safe_xml_frombytes(raw)
    except (DocumentCorruptError, ZipBombError):
        return []

    lines: list[str] = []
    seen: set[str] = set()
    for pt in root.findall(f".//{{{_DGM}}}pt"):
        if pt.get("type") == "pres":
            continue
        tx = pt.find(f"{{{_DGM}}}t")
        if tx is None:
            continue
        for p in tx.findall(f"{{{_A}}}p"):
            runs = [t.text for t in p.findall(f".//{{{_A}}}t") if t.text]
            cleaned = re.sub(r"\s+", " ", "".join(runs)).strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                lines.append(cleaned)
    return lines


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


def _encode_slide_image(pil_img: Image.Image, max_bytes: int) -> bytes | None:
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
                max_dim = max(float(page_w), float(page_h), 1.0)
                scale = min(_RENDER_SCALE, _MAX_RENDER_SIDE / max_dim)
                bitmap = page.render(scale=max(scale, 0.5))
                pil_img = bitmap.to_pil()
                try:
                    raw = _encode_slide_image(pil_img, limits.max_image_bytes)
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
    except (DocumentParseError, Exception) as exc:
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
