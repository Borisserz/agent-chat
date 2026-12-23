"""PDF bitmap extraction, image store buffering caps, and margin banner deduplication."""

from __future__ import annotations

import hashlib
import io
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c
from PIL import Image

from .pdf_layout import _Block
from .security import _MAX_IMAGE_PIXELS, _MAX_IMAGE_SIDE, validate_image_bytes
from .types import ExtractedImage, ParseLimits, ParseWarning

_MAX_OBJECT_DEPTH = 5
SCAN_COVERAGE = 0.5
_HF_MIN_PAGES = 3
_HF_SHARE = 0.6
_IMG_MARGIN_FRAC = 0.15
_MAX_STRIP_ASPECT = 12.0
_MAX_STRIP_MIN_PX = 120
_RENDER_TARGET_SCALE = 2.0
_RENDER_MAX_SIDE = 2048


@dataclass(frozen=True)
class _RenderedPage:
    page_num: int
    mime_type: str
    ext: str
    width: int
    height: int
    data: bytes
    alt: str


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
    total_bytes: int = 0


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


def _render_page_image(
    pdf_page: pdfium.PdfPage,
    page_num: int,
    *,
    alt: str,
    limits: ParseLimits,
) -> _RenderedPage | None:
    """Render a full PDF page via pypdfium2 to a validated PNG/JPEG for multimodal vision."""
    bmp = None
    pil_img = None
    try:
        page_w, page_h = pdf_page.get_size()
        scale = min(
            _RENDER_TARGET_SCALE,
            _RENDER_MAX_SIDE / max(float(page_w), float(page_h), 1.0),
        )
        scale = max(scale, 0.1)
        bmp = pdf_page.render(scale=scale)
        pil_img = bmp.to_pil().copy()
        img_bytes = _encode_pil_image(pil_img, limits.max_image_bytes)
        if img_bytes is None:
            return None
        validated = validate_image_bytes(img_bytes, limits.max_image_bytes)
        if validated is None:
            return None
        mime_type, ext, width, height = validated
        return _RenderedPage(
            page_num=page_num,
            mime_type=mime_type,
            ext=ext,
            width=width or pil_img.width,
            height=height or pil_img.height,
            data=img_bytes,
            alt=alt,
        )
    except Exception:
        return None
    finally:
        if pil_img is not None:
            pil_img.close()
        _close_owned_bitmap(bmp)


def _is_thin_strip(width: int, height: int) -> bool:
    min_dim = min(width, height)
    max_dim = max(width, height)
    return min_dim < _MAX_STRIP_MIN_PX and (max_dim / max(min_dim, 1)) > _MAX_STRIP_ASPECT


def _collect_page_images(
    pdf_page: pdfium.PdfPage,
    page_info: Any,
    limits: ParseLimits,
    store: _ImageStore,
    *,
    bitmap_extractor: Callable[[Any], Image.Image] = _extract_bitmap_pil,
) -> None:
    page_w, page_h = pdf_page.get_size()
    page_area = max(float(page_w) * float(page_h), 1.0)
    is_hybrid = page_info.kind == "hybrid"

    max_blobs = max(limits.max_images * 3, 1)
    max_total_bytes = max(limits.max_images * limits.max_image_bytes, limits.max_image_bytes)

    for obj in pdf_page.get_objects(max_depth=_MAX_OBJECT_DEPTH):
        if obj.type != pdfium_c.FPDF_PAGEOBJ_IMAGE:
            continue
        if len(store.blobs) >= max_blobs or store.total_bytes >= max_total_bytes:
            break
        try:
            px_w, px_h = obj.get_px_size()
            if px_w < limits.min_pdf_image_px or px_h < limits.min_pdf_image_px:
                continue
            if max(px_w, px_h) > _MAX_IMAGE_SIDE or px_w * px_h > _MAX_IMAGE_PIXELS:
                continue
            if _is_thin_strip(px_w, px_h):
                continue

            left, bottom, right, top = obj.get_bounds()
            img_w = max(min(right, page_w) - max(left, 0.0), 0.0)
            img_h = max(min(top, page_h) - max(bottom, 0.0), 0.0)
            if is_hybrid and (img_w * img_h) / page_area >= SCAN_COVERAGE:
                continue

            pil_img = bitmap_extractor(obj)
            try:
                img_bytes = _encode_pil_image(pil_img, limits.max_image_bytes)
            finally:
                pil_img.close()
            if img_bytes is None:
                continue
            validated = validate_image_bytes(img_bytes, limits.max_image_bytes)
            if validated is None:
                continue
            mime_type, ext, width, height = validated
            if _is_thin_strip(width or px_w, height or px_h):
                continue

            digest = hashlib.sha256(img_bytes).hexdigest()
            if digest not in store.blobs:
                if (
                    len(store.blobs) >= max_blobs
                    or store.total_bytes + len(img_bytes) > max_total_bytes
                ):
                    continue
                store.blobs[digest] = (mime_type, ext, width or px_w, height or px_h, img_bytes)
                store.total_bytes += len(img_bytes)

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
    *,
    reserved_slots: int = 0,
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
    limit_warned = any(w.code == "images_limit_reached" for w in warnings)
    embedded_cap = max(limits.max_images - reserved_slots, 0)

    for cand in store.candidates:
        if cand.digest in banner_digests:
            continue
        page_key = (cand.page_num, cand.digest)
        if page_key in seen_on_page:
            continue
        seen_on_page.add(page_key)

        img_id = id_by_digest.get(cand.digest)
        if img_id is None:
            if len(images) >= embedded_cap:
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
                    role="embedded",
                )
            )
            id_by_digest[cand.digest] = img_id
        else:
            alt = f"Изображение (стр. {cand.page_num})"

        blocks_by_page.setdefault(cand.page_num, []).append(
            _Block(cand.top, cand.x0, f"![{alt}](doc-image://{img_id})", "image")
        )
    return images, blocks_by_page
