"""Pure Pillow image processor for chat vision uploads."""

from __future__ import annotations

import io
import math
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps

from .security import (
    _MAX_IMAGE_PIXELS,
    _MAX_IMAGE_SIDE,
    _sniff_image_format,
    validate_image_bytes,
)
from .types import (
    DocumentCorruptError,
    DocumentParseError,
    DocumentTooLargeError,
    EmptyDocumentError,
    ParseWarning,
    UnsupportedFormatError,
)

_ALLOWED_IMAGE_EXTENSIONS: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
_MAX_LLM_SIDE = 1568
_MAX_THUMB_SIDE = 320
_MIN_IMAGE_TOKENS = 256
_MAX_IMAGE_TOKENS = 1600
_STRIP_INFO_KEYS = ("exif", "xmp", "comment")
MAX_RENDER_PIXELS = 2048 * 2048


def compute_render_scale(
    page_w: float,
    page_h: float,
    *,
    target_scale: float,
    max_side: int,
    max_pixels: int = MAX_RENDER_PIXELS,
) -> float | None:
    """Compute a bounded render scale honoring max_side and max_pixels without a floor override."""
    w = float(page_w)
    h = float(page_h)
    if w <= 0 or h <= 0 or max_side <= 0 or max_pixels <= 0:
        return None
    scale = min(target_scale, max_side / max(w, h), math.sqrt(max_pixels / (w * h)))
    if w * scale < 1.0 or h * scale < 1.0:
        return None
    return scale


def encode_pil_image(pil_img: Image.Image, max_bytes: int) -> bytes | None:
    """Encode a PIL image as PNG (fallback JPEG q=85) respecting max_bytes."""
    owned = False
    if pil_img.mode not in ("RGB", "RGBA", "L"):
        pil_img = pil_img.convert("RGB")
        owned = True
    try:
        buf = io.BytesIO()
        pil_img.save(buf, format="PNG")
        data = buf.getvalue()
        if len(data) <= max_bytes:
            return data
        buf = io.BytesIO()
        rgb = pil_img if pil_img.mode == "RGB" else pil_img.convert("RGB")
        try:
            rgb.save(buf, format="JPEG", quality=85)
        finally:
            if rgb is not pil_img:
                rgb.close()
        data = buf.getvalue()
        return data if len(data) <= max_bytes else None
    finally:
        if owned:
            pil_img.close()


@dataclass(frozen=True)
class ProcessedImage:
    ext: str
    mime_type: str
    clean_bytes: bytes
    llm_jpeg_bytes: bytes
    thumb_webp_bytes: bytes
    width: int
    height: int
    llm_width: int
    llm_height: int
    token_estimate: int
    warnings: tuple[ParseWarning, ...]


def _composite_rgb_on_white(img: Image.Image) -> tuple[Image.Image, bool]:
    """Return (rgb_image, owns_copy) compositing alpha channels onto white."""
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        try:
            background.paste(rgba, mask=rgba.getchannel("A"))
        finally:
            rgba.close()
        return background, True
    if img.mode != "RGB":
        return img.convert("RGB"), True
    return img, False


def _normalize_webp_mode(img: Image.Image) -> tuple[Image.Image, bool]:
    if img.mode == "P":
        return img.convert("RGBA" if "transparency" in img.info else "RGB"), True
    if img.mode not in ("RGB", "RGBA", "L", "LA"):
        return img.convert("RGBA" if "A" in img.getbands() else "RGB"), True
    return img, False


def _encode_clean_image(img: Image.Image, mime_type: str, *, max_bytes: int) -> bytes:
    saved_info = {k: img.info.pop(k) for k in _STRIP_INFO_KEYS if k in img.info}
    try:
        if mime_type == "image/png":
            buf = io.BytesIO()
            img.save(buf, format="PNG", optimize=True, compress_level=9)
            result = buf.getvalue()
        elif mime_type == "image/jpeg":
            rgb, owns_rgb = _composite_rgb_on_white(img)
            try:
                result = b""
                for quality in (90, 80, 70, 60, 50, 40):
                    buf = io.BytesIO()
                    rgb.save(buf, format="JPEG", quality=quality, optimize=True)
                    result = buf.getvalue()
                    if len(result) <= max_bytes:
                        break
            finally:
                if owns_rgb:
                    rgb.close()
        elif mime_type == "image/webp":
            webp_img, owns_webp = _normalize_webp_mode(img)
            try:
                result = b""
                for quality in (90, 80, 70, 60, 50):
                    buf = io.BytesIO()
                    webp_img.save(buf, format="WEBP", quality=quality)
                    result = buf.getvalue()
                    if len(result) <= max_bytes:
                        break
            finally:
                if owns_webp:
                    webp_img.close()
        elif mime_type == "image/gif":
            gif_img = img
            owns_gif = False
            save_kwargs: dict[str, int] = {}
            if img.mode == "P":
                transparency = img.info.get("transparency")
                if isinstance(transparency, int) and 0 <= transparency < 256:
                    save_kwargs["transparency"] = transparency
            elif img.mode not in ("L", "1"):
                gif_img = img.convert("P", palette=Image.Palette.ADAPTIVE)
                owns_gif = True
            try:
                buf = io.BytesIO()
                gif_img.save(buf, format="GIF", **save_kwargs)
                result = buf.getvalue()
            finally:
                if owns_gif:
                    gif_img.close()
        else:
            raise DocumentCorruptError(f"Unsupported validated image MIME type: {mime_type}")
    finally:
        img.info.update(saved_info)

    if len(result) > max_bytes:
        raise DocumentTooLargeError(
            f"Re-encoded image size ({len(result)} bytes) exceeds limit ({max_bytes} bytes)."
        )
    return result


def _estimate_image_tokens(width: int, height: int) -> int:
    return min(
        _MAX_IMAGE_TOKENS,
        max(_MIN_IMAGE_TOKENS, (width * height) // 750),
    )


def _encode_llm_jpeg(
    img: Image.Image,
    *,
    max_side: int = _MAX_LLM_SIDE,
    max_bytes: int | None = None,
) -> tuple[bytes, int, int, int] | None:
    """Composite onto white RGB, resize to max_side, and encode an optimized JPEG for LLM vision."""
    llm_img, owns_llm = _composite_rgb_on_white(img)
    try:
        if max(llm_img.size) > max_side:
            if not owns_llm:
                llm_img = llm_img.copy()
                owns_llm = True
            llm_img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
        qualities = (85,) if max_bytes is None else (85, 75, 65, 55, 45, 35)
        llm_jpeg_bytes = b""
        for quality in qualities:
            llm_buf = io.BytesIO()
            llm_img.save(llm_buf, format="JPEG", quality=quality, optimize=True)
            llm_jpeg_bytes = llm_buf.getvalue()
            if max_bytes is None or len(llm_jpeg_bytes) <= max_bytes:
                break
        else:
            if max_bytes is not None and len(llm_jpeg_bytes) > max_bytes:
                return None
        llm_width, llm_height = llm_img.size
    finally:
        if owns_llm:
            llm_img.close()

    token_estimate = _estimate_image_tokens(llm_width, llm_height)
    return llm_jpeg_bytes, llm_width, llm_height, token_estimate


def build_llm_jpeg_derivative(
    raw_bytes: bytes,
    *,
    max_side: int = _MAX_LLM_SIDE,
    max_bytes: int = 2 * 1024 * 1024,
) -> tuple[bytes, int, int, int] | None:
    """Build a white-composited, resized JPEG derivative for LLM vision from raster image bytes.

    Returns (jpeg_bytes, llm_width, llm_height, token_estimate), or None on malformed/oversized input.
    """
    if not raw_bytes or max_side <= 0 or max_bytes <= 0:
        return None
    sniffed = _sniff_image_format(raw_bytes)
    if sniffed is None:
        return None
    expected_fmt, _mime_type, _canonical_ext = sniffed
    transposed: Image.Image | None = None
    try:
        with Image.open(io.BytesIO(raw_bytes)) as raw_img:
            if (raw_img.format or "").upper() != expected_fmt:
                return None
            width, height = raw_img.size
            if (
                width <= 0
                or height <= 0
                or max(width, height) > _MAX_IMAGE_SIDE
                or width * height > _MAX_IMAGE_PIXELS
            ):
                return None
            if getattr(raw_img, "is_animated", False) or getattr(raw_img, "n_frames", 1) > 1:
                raw_img.seek(0)
            raw_img.load()
            transposed = ImageOps.exif_transpose(raw_img)
            transposed.load()
        return _encode_llm_jpeg(transposed, max_side=max_side, max_bytes=max_bytes)
    except Exception:
        return None
    finally:
        if transposed is not None:
            transposed.close()


def _encode_thumb_webp(img: Image.Image) -> bytes:
    thumb, owns_thumb = _normalize_webp_mode(img)
    try:
        if not owns_thumb:
            thumb = thumb.copy()
            owns_thumb = True
        thumb.thumbnail((_MAX_THUMB_SIDE, _MAX_THUMB_SIDE), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        thumb.save(buf, format="WEBP", quality=80)
        return buf.getvalue()
    finally:
        if owns_thumb:
            thumb.close()


def _validate_image_header(data: bytes, expected_mime: str, max_bytes: int) -> tuple[str, str]:
    sniffed = _sniff_image_format(data)
    if sniffed is None:
        raise DocumentCorruptError("Invalid or unsupported image content.")
    expected_fmt, mime_type, canonical_ext = sniffed
    if mime_type != expected_mime:
        raise UnsupportedFormatError(
            f"Image content ({mime_type}) does not match extension."
        )
    try:
        with Image.open(io.BytesIO(data)) as probe:
            if (probe.format or "").upper() != expected_fmt:
                raise DocumentCorruptError("Image header format does not match file signature.")
            w, h = probe.size
    except DocumentParseError:
        raise
    except Exception as exc:
        raise DocumentCorruptError(f"Invalid or corrupted image content: {exc}") from exc

    if w <= 0 or h <= 0:
        raise DocumentCorruptError("Invalid image dimensions.")
    if max(w, h) > _MAX_IMAGE_SIDE or w * h > _MAX_IMAGE_PIXELS:
        raise DocumentTooLargeError(
            f"Image dimensions ({w}x{h}) exceed limits "
            f"(max side {_MAX_IMAGE_SIDE}px, max {_MAX_IMAGE_PIXELS} pixels)."
        )
    if validate_image_bytes(data, max_bytes) is None:
        raise DocumentCorruptError("Invalid, corrupted, or oversized image content.")
    return mime_type, canonical_ext


def process_uploaded_image(data: bytes, filename: str, *, max_bytes: int) -> ProcessedImage:
    """Validate, EXIF-transpose, metadata-strip, and produce LLM/thumbnail derivatives."""
    if not data:
        raise EmptyDocumentError("Uploaded image is empty.")
    if len(data) > max_bytes:
        raise DocumentTooLargeError(
            f"Image size ({len(data)} bytes) exceeds limit ({max_bytes} bytes)."
        )

    suffix = Path(filename).suffix.lower()
    expected_mime = _ALLOWED_IMAGE_EXTENSIONS.get(suffix)
    if expected_mime is None:
        raise UnsupportedFormatError(
            f"Unsupported image extension '{suffix or '(none)'}'."
        )

    mime_type, canonical_ext = _validate_image_header(data, expected_mime, max_bytes)

    warnings: list[ParseWarning] = []
    transposed: Image.Image | None = None
    try:
        with Image.open(io.BytesIO(data)) as raw_img:
            is_animated = (
                getattr(raw_img, "is_animated", False) or getattr(raw_img, "n_frames", 1) > 1
            )
            if mime_type == "image/gif" and is_animated:
                raw_img.seek(0)
                warnings.append(
                    ParseWarning(
                        code="animated_gif_first_frame",
                        message="Анимированный GIF: сохранён и анализируется только первый кадр.",
                    )
                )
            elif mime_type == "image/webp" and is_animated:
                raw_img.seek(0)
                warnings.append(
                    ParseWarning(
                        code="animated_webp_first_frame",
                        message="Анимированный WebP: сохранён и анализируется только первый кадр.",
                    )
                )
            raw_img.load()
            transposed = ImageOps.exif_transpose(raw_img)
            transposed.load()

        width, height = transposed.size
        clean_bytes = _encode_clean_image(transposed, mime_type, max_bytes=max_bytes)

        llm_result = _encode_llm_jpeg(transposed, max_side=_MAX_LLM_SIDE)
        if llm_result is None:
            raise DocumentCorruptError("Failed to encode LLM JPEG derivative.")
        llm_jpeg_bytes, llm_width, llm_height, token_estimate = llm_result

        thumb_webp_bytes = _encode_thumb_webp(transposed)
    except DocumentParseError:
        raise
    except Exception as exc:
        raise DocumentCorruptError(f"Failed to decode uploaded image: {exc}") from exc
    finally:
        if transposed is not None:
            transposed.close()

    return ProcessedImage(
        ext=canonical_ext,
        mime_type=mime_type,
        clean_bytes=clean_bytes,
        llm_jpeg_bytes=llm_jpeg_bytes,
        thumb_webp_bytes=thumb_webp_bytes,
        width=width,
        height=height,
        llm_width=llm_width,
        llm_height=llm_height,
        token_estimate=token_estimate,
        warnings=tuple(warnings),
    )
