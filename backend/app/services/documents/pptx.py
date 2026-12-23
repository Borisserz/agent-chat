"""PPTX extractor orchestration: slides, charts, embedded pictures, notes, and selective renders."""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import zipfile
from dataclasses import dataclass, field
from typing import Any

from lxml import etree
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER

from .charts import _EmbeddedWorkbookReader, parse_chart_xml, render_chart_markdown
from .ooxml import lookup_zip_target, parse_core_metadata, parse_part_rels, sanitize_alt
from .pptx_render import (
    SlideRenderCandidate,
    extract_smartart_text,
    has_smartart_element,
    is_slide_diagram_like,
    render_problematic_slides,
)
from .pptx_shapes import (
    BULLET_PLACEHOLDERS,
    extract_slide_notes,
    extract_table_blocks,
    extract_text_frame,
    extract_title_shape,
    placeholder_type,
    safe_shape_type,
    sorted_shapes,
)
from .security import (
    open_safe_zip,
    safe_read_zip_member,
    safe_xml_frombytes,
    validate_image_bytes,
)
from .types import (
    DocumentCorruptError,
    EmptyDocumentError,
    ExtractedImage,
    PageContent,
    ParsedDocument,
    ParseLimits,
    ParseWarning,
    TooManyPagesError,
    ZipBombError,
    truncate_markdown,
)
from .utils import xml_local_name

logger = logging.getLogger(__name__)

_C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_P_CNVPR = "{http://schemas.openxmlformats.org/presentationml/2006/main}cNvPr"
_MAX_GROUP_DEPTH = 10


@dataclass
class _SlideResult:
    slide_number: int
    visible_index: int
    title: str
    blocks: list[str]
    notes: str = ""
    has_meaningful_content: bool = False


@dataclass
class _PptxSyncState:
    slides: list[_SlideResult] = field(default_factory=list)
    images: list[ExtractedImage] = field(default_factory=list)
    warnings: list[ParseWarning] = field(default_factory=list)
    render_candidates: list[SlideRenderCandidate] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)
    total_slides: int = 0
    image_limit_warned: bool = False


@dataclass
class _ExtractContext:
    zf: zipfile.ZipFile
    zip_names: set[str]
    zip_names_lower: dict[str, str]
    limits: ParseLimits
    images: list[ExtractedImage] = field(default_factory=list)
    image_id_by_digest: dict[str, str] = field(default_factory=dict)
    warnings: list[ParseWarning] = field(default_factory=list)
    image_limit_warned: bool = False
    chart_truncated_slides: list[int] = field(default_factory=list)
    chart_unparsed_slides: list[int] = field(default_factory=list)
    workbook_readers: dict[str, _EmbeddedWorkbookReader] = field(default_factory=dict)

    def warn_image_limit(self) -> None:
        if self.image_limit_warned:
            return
        self.image_limit_warned = True
        self.warnings.append(
            ParseWarning(
                code="images_limit_reached",
                message=(
                    f"Embedded image limit ({self.limits.max_images}) reached; "
                    "extra images were skipped."
                ),
            )
        )


def _is_hidden_slide(slide: Any) -> bool:
    show = slide._element.get("show")
    return show is not None and show.strip().lower() in ("0", "false")


def _extract_chart_shape(
    shape_el: etree._Element,
    slide_part_path: str,
    slide_rels: dict[str, tuple[str, str, str]],
    slide_num: int,
    ctx: _ExtractContext,
) -> tuple[str | None, bool]:
    """Parse a chart graphicFrame via charts.py. Return (markdown_or_None, chart_failed)."""
    chart_ref = shape_el.find(f".//{{{_C}}}chart")
    if chart_ref is None:
        return None, True
    rid = chart_ref.get(f"{{{_R}}}id")
    if not rid or rid not in slide_rels:
        return None, True
    target, mode, _ = slide_rels[rid]
    if mode.lower() == "external":
        return None, True

    chart_member = lookup_zip_target(
        ctx.zip_names, ctx.zip_names_lower, target, base_part=slide_part_path
    )
    if chart_member is None:
        return None, True

    try:
        chart_xml = safe_read_zip_member(ctx.zf, chart_member, max_bytes=10 * 1024 * 1024)
    except ZipBombError:
        raise
    except Exception as exc:
        logger.debug("Failed to read PPTX chart '%s': %s", chart_member, exc)
        return None, True

    workbook_reader: _EmbeddedWorkbookReader | None = None
    chart_rels = parse_part_rels(ctx.zf, ctx.zip_names_lower, chart_member)
    for rel_target, rel_mode, _ in chart_rels.values():
        if rel_mode.lower() == "external" or not rel_target.lower().endswith(".xlsx"):
            continue
        xlsx_member = lookup_zip_target(
            ctx.zip_names, ctx.zip_names_lower, rel_target, base_part=chart_member
        )
        if xlsx_member is not None:
            workbook_reader = ctx.workbook_readers.get(xlsx_member)
            if workbook_reader is None:
                try:
                    embedded_xlsx = safe_read_zip_member(
                        ctx.zf, xlsx_member, max_bytes=ctx.limits.max_file_bytes
                    )
                except ZipBombError:
                    raise
                except Exception as exc:
                    logger.debug(
                        "Failed to read PPTX embedded workbook '%s': %s", xlsx_member, exc
                    )
                    embedded_xlsx = None
                workbook_reader = _EmbeddedWorkbookReader(embedded_xlsx)
                ctx.workbook_readers[xlsx_member] = workbook_reader
            break

    chart_data = parse_chart_xml(
        chart_xml,
        max_series=ctx.limits.max_chart_series,
        max_points=ctx.limits.max_chart_points,
        workbook_reader=workbook_reader,
    )
    if chart_data is None:
        return None, True

    if chart_data.truncated and slide_num not in ctx.chart_truncated_slides:
        ctx.chart_truncated_slides.append(slide_num)
    rendered = render_chart_markdown(chart_data)
    return (rendered, False) if rendered else (None, True)


def _picture_alt_hint(shape: Any) -> str:
    nv_pr = shape._element.find(f".//{_P_CNVPR}")
    alt_hint = ""
    if nv_pr is not None:
        alt_hint = (nv_pr.get("descr") or nv_pr.get("title") or "").strip()
    if not alt_hint:
        alt_hint = (getattr(shape, "name", "") or "").strip()
    return alt_hint


def _extract_picture_shape(shape: Any, slide_num: int, ctx: _ExtractContext) -> str | None:
    """Validate, sha256-deduplicate, and store an embedded slide picture."""
    try:
        raw = shape.image.blob
    except ZipBombError:
        raise
    except Exception as exc:
        logger.debug("Failed to read PPTX picture blob on slide %d: %s", slide_num, exc)
        return None
    if not raw or len(raw) > ctx.limits.max_image_bytes:
        return None
    validated = validate_image_bytes(raw, ctx.limits.max_image_bytes)
    if validated is None:
        return None

    digest = hashlib.sha256(raw).hexdigest()
    existing_id = ctx.image_id_by_digest.get(digest)
    if existing_id is not None:
        alt = sanitize_alt(
            _picture_alt_hint(shape),
            f"Слайд {slide_num}, изображение {existing_id.removeprefix('img-')}",
        )
        return f"![{alt}](doc-image://{existing_id})"
    if len(ctx.images) >= ctx.limits.max_images:
        ctx.warn_image_limit()
        return None

    mime_type, ext, width, height = validated
    idx = len(ctx.images) + 1
    img_id = f"img-{idx}"
    alt = sanitize_alt(_picture_alt_hint(shape), f"Слайд {slide_num}, изображение {idx}")

    ctx.image_id_by_digest[digest] = img_id
    ctx.images.append(
        ExtractedImage(
            id=img_id,
            filename=f"image-{idx}{ext}",
            mime_type=mime_type,
            data=raw,
            width=width,
            height=height,
            page=slide_num,
            alt=alt,
            role="embedded",
        )
    )
    return f"![{alt}](doc-image://{img_id})"


def _walk_shapes(
    shapes: Any,
    *,
    title_shape: Any | None,
    slide_part_path: str,
    slide_rels: dict[str, tuple[str, str, str]],
    slide_num: int,
    ctx: _ExtractContext,
    blocks: list[str],
    flags: dict[str, Any],
    depth: int = 0,
) -> None:
    if depth > _MAX_GROUP_DEPTH:
        return

    for shape in sorted_shapes(shapes):
        if title_shape is not None and shape._element is title_shape._element:
            continue

        ph_type = placeholder_type(shape)
        if ph_type == PP_PLACEHOLDER.SLIDE_NUMBER:
            continue

        stype = safe_shape_type(shape)
        if stype == MSO_SHAPE_TYPE.GROUP:
            _walk_shapes(
                shape.shapes,
                title_shape=None,
                slide_part_path=slide_part_path,
                slide_rels=slide_rels,
                slide_num=slide_num,
                ctx=ctx,
                blocks=blocks,
                flags=flags,
                depth=depth + 1,
            )
            continue

        if getattr(shape, "has_table", False):
            tbl_blocks, chars = extract_table_blocks(shape.table._tbl, slide_rels)
            blocks.extend(tbl_blocks)
            flags["text_chars"] += chars
            continue

        if getattr(shape, "has_chart", False) or shape._element.find(f".//{{{_C}}}chart") is not None:
            chart_md, failed = _extract_chart_shape(
                shape._element, slide_part_path, slide_rels, slide_num, ctx
            )
            if chart_md:
                blocks.append(chart_md)
                flags["text_chars"] += len(chart_md)
            if failed:
                flags["unparsed_chart"] = True
                if slide_num not in ctx.chart_unparsed_slides:
                    ctx.chart_unparsed_slides.append(slide_num)
            continue

        if has_smartart_element(shape._element):
            flags["has_smartart"] = True
            sa_lines = extract_smartart_text(
                ctx.zf,
                ctx.zip_names,
                ctx.zip_names_lower,
                slide_part_path,
                slide_rels,
                shape._element,
            )
            if sa_lines:
                blocks.append("\n".join(f"- {ln}" for ln in sa_lines))
                flags["text_chars"] += sum(len(ln) for ln in sa_lines)
            continue

        if stype == MSO_SHAPE_TYPE.PICTURE or xml_local_name(shape._element.tag) == "pic":
            if (img_md := _extract_picture_shape(shape, slide_num, ctx)):
                blocks.append(img_md)
                flags["has_image"] = True
            continue

        if getattr(shape, "has_text_frame", False):
            text_blocks, chars = extract_text_frame(
                shape.text_frame._txBody,
                slide_rels,
                is_bullet_placeholder=(ph_type in BULLET_PLACEHOLDERS),
            )
            blocks.extend(text_blocks)
            flags["text_chars"] += chars


def _extract_pptx_slides_sync(data: bytes, *, limits: ParseLimits) -> _PptxSyncState:
    with open_safe_zip(data) as zf:
        zip_names = set(zf.namelist())
        zip_names_lower = {name.lower(): name for name in zip_names}
        pres_member = zip_names_lower.get("ppt/presentation.xml")
        if pres_member is None:
            raise DocumentCorruptError("PPTX archive is missing ppt/presentation.xml.")
        safe_xml_frombytes(safe_read_zip_member(zf, pres_member))

        try:
            prs = Presentation(io.BytesIO(data))
        except Exception as exc:
            raise DocumentCorruptError(f"Failed to read PPTX presentation: {exc}") from exc

        total_slides = len(prs.slides)
        if total_slides > limits.max_pages:
            raise TooManyPagesError(
                f"Presentation has {total_slides} slides (limit: {limits.max_pages})."
            )

        ctx = _ExtractContext(
            zf=zf, zip_names=zip_names, zip_names_lower=zip_names_lower, limits=limits
        )
        metadata = parse_core_metadata(zf, zip_names_lower)
        hidden_slides: list[int] = []
        slide_results: list[_SlideResult] = []
        render_candidates: list[SlideRenderCandidate] = []
        visible_index = 0

        try:
            for slide_num, slide in enumerate(prs.slides, start=1):
                if _is_hidden_slide(slide):
                    hidden_slides.append(slide_num)
                    continue

                slide_part_path = str(slide.part.partname).lstrip("/")
                slide_rels = parse_part_rels(zf, zip_names_lower, slide_part_path)
                title_shape, title_text = extract_title_shape(slide)
                blocks: list[str] = []
                flags: dict[str, Any] = {
                    "text_chars": len(title_text),
                    "has_smartart": False,
                    "unparsed_chart": False,
                    "has_image": False,
                }
                _walk_shapes(
                    slide.shapes,
                    title_shape=title_shape,
                    slide_part_path=slide_part_path,
                    slide_rels=slide_rels,
                    slide_num=slide_num,
                    ctx=ctx,
                    blocks=blocks,
                    flags=flags,
                )
                notes = extract_slide_notes(slide)

                reason: str | None = None
                if flags["has_smartart"]:
                    reason = "smartart"
                elif flags["unparsed_chart"]:
                    reason = "unparsed_chart"
                elif is_slide_diagram_like(slide.shapes, flags["text_chars"]):
                    reason = "diagram"

                if reason is not None:
                    render_candidates.append(
                        SlideRenderCandidate(
                            slide_number=slide_num,
                            visible_index=visible_index,
                            reason=reason,
                        )
                    )

                slide_results.append(
                    _SlideResult(
                        slide_number=slide_num,
                        visible_index=visible_index,
                        title=title_text,
                        blocks=blocks,
                        notes=notes,
                        has_meaningful_content=bool(
                            title_text or blocks or notes or flags["has_image"]
                        ),
                    )
                )
                visible_index += 1
        finally:
            for reader in ctx.workbook_readers.values():
                reader.close()

        if hidden_slides:
            ctx.warnings.append(
                ParseWarning(
                    code="hidden_slides",
                    message=f"Hidden slides were skipped: {hidden_slides}.",
                    pages=tuple(hidden_slides),
                )
            )
        if ctx.chart_truncated_slides:
            ctx.warnings.append(
                ParseWarning(
                    code="chart_truncated",
                    message=(
                        f"Chart data exceeded limits and was truncated on slides: "
                        f"{ctx.chart_truncated_slides}."
                    ),
                    pages=tuple(ctx.chart_truncated_slides),
                )
            )
        if ctx.chart_unparsed_slides:
            ctx.warnings.append(
                ParseWarning(
                    code="chart_unparsed",
                    message=(
                        f"One or more charts could not be parsed on slides: "
                        f"{ctx.chart_unparsed_slides}."
                    ),
                    pages=tuple(ctx.chart_unparsed_slides),
                )
            )

        return _PptxSyncState(
            slides=slide_results,
            images=ctx.images,
            warnings=ctx.warnings,
            render_candidates=render_candidates,
            metadata=metadata,
            total_slides=total_slides,
            image_limit_warned=ctx.image_limit_warned,
        )


def _format_slide_markdown(slide: _SlideResult) -> str:
    heading = (
        f"## Slide {slide.slide_number}: {slide.title}"
        if slide.title
        else f"## Slide {slide.slide_number}"
    )
    parts = [heading, *slide.blocks]
    if slide.notes:
        parts.append(slide.notes)
    return "\n\n".join(parts)


class PptxExtractor:
    """Async PowerPoint (.pptx) extractor with selective slide rendering."""

    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        state = await asyncio.to_thread(_extract_pptx_slides_sync, data, limits=limits)

        rendered_by_slide: dict[int, ExtractedImage] = {}
        if state.render_candidates:
            rendered_by_slide, render_limit_hit = await render_problematic_slides(
                data,
                state.render_candidates,
                filename=filename,
                total_slides=state.total_slides,
                visible_slides=len(state.slides),
                limits=limits,
                existing_image_count=len(state.images),
                warnings=state.warnings,
            )
            if render_limit_hit and not state.image_limit_warned:
                state.warnings.append(
                    ParseWarning(
                        code="images_limit_reached",
                        message=(
                            f"Image limit ({limits.max_images}) reached; "
                            "extra images were skipped."
                        ),
                    )
                )
            for slide_num in sorted(rendered_by_slide):
                state.images.append(rendered_by_slide[slide_num])

        pages: list[PageContent] = []
        any_meaningful = False
        for slide in state.slides:
            render_img = rendered_by_slide.get(slide.slide_number)
            if render_img is not None:
                slide.blocks.append(f"![{render_img.alt}](doc-image://{render_img.id})")
                slide.has_meaningful_content = True
            if slide.has_meaningful_content:
                any_meaningful = True
            slide_md = _format_slide_markdown(slide)
            pages.append(
                PageContent(page_number=slide.slide_number, markdown=slide_md, status="ok")
            )

        if not pages or (not any_meaningful and not state.images):
            raise EmptyDocumentError("PPTX presentation contains no readable text or images.")

        raw_markdown = "\n\n---\n\n".join(page.markdown for page in pages)
        markdown = truncate_markdown(raw_markdown, limits, state.warnings)
        metadata = {
            **state.metadata,
            "slide_count": len(pages),
            "image_count": len(state.images),
        }
        return ParsedDocument(
            format="pptx",
            markdown=markdown,
            pages=tuple(pages),
            page_count=len(pages),
            char_count=len(markdown),
            warnings=tuple(state.warnings),
            images=tuple(state.images),
            metadata=metadata,
        )
