"""Pure Pillow image processor for chat vision uploads."""

from __future__ import annotations

import io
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
            img.save(buf, format="PNG")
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

        llm_img, owns_llm = _composite_rgb_on_white(transposed)
        try:
            if max(llm_img.size) > _MAX_LLM_SIDE:
                if not owns_llm:
                    llm_img = llm_img.copy()
                    owns_llm = True
                llm_img.thumbnail((_MAX_LLM_SIDE, _MAX_LLM_SIDE), Image.Resampling.LANCZOS)
            llm_buf = io.BytesIO()
            llm_img.save(llm_buf, format="JPEG", quality=85, optimize=True)
            llm_jpeg_bytes = llm_buf.getvalue()
            llm_width, llm_height = llm_img.size
        finally:
            if owns_llm:
                llm_img.close()

        thumb_webp_bytes = _encode_thumb_webp(transposed)
    except DocumentParseError:
        raise
    except Exception as exc:
        raise DocumentCorruptError(f"Failed to decode uploaded image: {exc}") from exc
    finally:
        if transposed is not None:
            transposed.close()

    token_estimate = min(
        _MAX_IMAGE_TOKENS,
        max(_MIN_IMAGE_TOKENS, (llm_width * llm_height) // 750),
    )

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
