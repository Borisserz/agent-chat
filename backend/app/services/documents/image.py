"""Pure Pillow image processor for chat vision uploads."""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps

from .security import validate_image_bytes
from .types import (
    DocumentCorruptError,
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


def _composite_rgb_on_white(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.getchannel("A"))
        return background
    if img.mode != "RGB":
        return img.convert("RGB")
    return img.copy()


def _normalize_webp_mode(img: Image.Image) -> Image.Image:
    if img.mode == "P":
        return img.convert("RGBA" if "transparency" in img.info else "RGB")
    if img.mode not in ("RGB", "RGBA", "L", "LA"):
        return img.convert("RGBA" if "A" in img.getbands() else "RGB")
    return img


def _encode_clean_image(img: Image.Image, mime_type: str) -> bytes:
    clean = img.copy()
    for key in _STRIP_INFO_KEYS:
        clean.info.pop(key, None)

    buf = io.BytesIO()
    if mime_type == "image/png":
        clean.save(buf, format="PNG")
    elif mime_type == "image/jpeg":
        _composite_rgb_on_white(clean).save(buf, format="JPEG", quality=90, optimize=True)
    elif mime_type == "image/webp":
        _normalize_webp_mode(clean).save(buf, format="WEBP", quality=90)
    elif mime_type == "image/gif":
        save_kwargs: dict[str, int] = {}
        if clean.mode == "P":
            transparency = clean.info.get("transparency")
            if isinstance(transparency, int) and 0 <= transparency < 256:
                save_kwargs["transparency"] = transparency
        elif clean.mode not in ("L", "1"):
            clean = clean.convert("P", palette=Image.Palette.ADAPTIVE)
        clean.save(buf, format="GIF", **save_kwargs)
    else:
        raise DocumentCorruptError(f"Unsupported validated image MIME type: {mime_type}")
    return buf.getvalue()


def _encode_thumb_webp(img: Image.Image) -> bytes:
    thumb = _normalize_webp_mode(img.copy())
    thumb.thumbnail((_MAX_THUMB_SIDE, _MAX_THUMB_SIDE), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    thumb.save(buf, format="WEBP", quality=80)
    return buf.getvalue()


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

    validated = validate_image_bytes(data, max_bytes)
    if validated is None:
        raise DocumentCorruptError("Invalid, corrupted, or oversized image content.")

    mime_type, canonical_ext, _, _ = validated
    if mime_type != expected_mime:
        raise DocumentCorruptError(
            f"Image content ({mime_type}) does not match extension '{suffix}'."
        )

    warnings: list[ParseWarning] = []
    try:
        with Image.open(io.BytesIO(data)) as raw_img:
            if mime_type == "image/gif" and (
                getattr(raw_img, "is_animated", False) or getattr(raw_img, "n_frames", 1) > 1
            ):
                raw_img.seek(0)
                warnings.append(
                    ParseWarning(
                        code="animated_gif_first_frame",
                        message="Анимированный GIF: сохранён и анализируется только первый кадр.",
                    )
                )
            raw_img.load()
            transposed = ImageOps.exif_transpose(raw_img)
            transposed.load()
    except Exception as exc:
        raise DocumentCorruptError(f"Failed to decode uploaded image: {exc}") from exc

    width, height = transposed.size
    clean_bytes = _encode_clean_image(transposed, mime_type)

    llm_img = _composite_rgb_on_white(transposed)
    if max(llm_img.size) > _MAX_LLM_SIDE:
        llm_img.thumbnail((_MAX_LLM_SIDE, _MAX_LLM_SIDE), Image.Resampling.LANCZOS)
    llm_buf = io.BytesIO()
    llm_img.save(llm_buf, format="JPEG", quality=85, optimize=True)
    llm_jpeg_bytes = llm_buf.getvalue()
    llm_width, llm_height = llm_img.size

    thumb_webp_bytes = _encode_thumb_webp(transposed)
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
