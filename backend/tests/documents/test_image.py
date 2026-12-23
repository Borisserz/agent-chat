from __future__ import annotations

import io
import struct

import pytest
from PIL import Image

from app.services.documents.image import (
    build_llm_jpeg_derivative,
    process_uploaded_image,
)
from app.services.documents.types import (
    DocumentCorruptError,
    DocumentTooLargeError,
    EmptyDocumentError,
    UnsupportedFormatError,
)


def _make_png(size: tuple[int, int] = (200, 100), mode: str = "RGB", color=(10, 20, 200)) -> bytes:
    buf = io.BytesIO()
    Image.new(mode, size, color).save(buf, format="PNG")
    return buf.getvalue()


def _make_jpeg_with_exif_orientation(size: tuple[int, int] = (120, 80), orientation: int = 6) -> bytes:
    img = Image.new("RGB", size, (220, 40, 40))
    exif = Image.Exif()
    exif[0x0112] = orientation  # Orientation
    exif[0x010F] = "TestCamera"  # Make
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    return buf.getvalue()


def _make_webp(size: tuple[int, int] = (160, 120)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, (30, 180, 90)).save(buf, format="WEBP")
    return buf.getvalue()


def _make_animated_gif() -> bytes:
    frame1 = Image.new("RGB", (80, 60), (255, 0, 0))
    frame2 = Image.new("RGB", (80, 60), (0, 255, 0))
    buf = io.BytesIO()
    frame1.save(buf, format="GIF", save_all=True, append_images=[frame2], duration=100, loop=0)
    return buf.getvalue()


def _make_pixel_bomb_png() -> bytes:
    # Minimal valid PNG header advertising 9000x9000 dimensions (side > 8192)
    ihdr_data = struct.pack(">IIBBBBB", 9000, 9000, 8, 2, 0, 0, 0)
    import zlib

    def chunk(ctype: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr_data) + chunk(b"IEND", b"")


def test_process_rgba_png_composites_transparency_on_white_for_llm() -> None:
    # Fully transparent pixel -> should become white (255, 255, 255) in llm.jpg
    raw = _make_png(size=(2400, 1200), mode="RGBA", color=(0, 0, 255, 0))
    processed = process_uploaded_image(raw, "diagram.png", max_bytes=10 * 1024 * 1024)

    assert processed.ext == ".png"
    assert processed.mime_type == "image/png"
    assert processed.width == 2400
    assert processed.height == 1200
    assert max(processed.llm_width, processed.llm_height) == 1568
    assert processed.llm_width == 1568
    assert processed.llm_height == 784
    assert 256 <= processed.token_estimate <= 1600
    assert processed.warnings == ()

    with Image.open(io.BytesIO(processed.clean_bytes)) as clean_img:
        assert clean_img.format == "PNG"
        assert clean_img.mode == "RGBA"

    with Image.open(io.BytesIO(processed.llm_jpeg_bytes)) as llm_img:
        assert llm_img.format == "JPEG"
        assert llm_img.mode == "RGB"
        r, g, b = llm_img.getpixel((10, 10))
        assert r >= 250 and g >= 250 and b >= 250

    with Image.open(io.BytesIO(processed.thumb_webp_bytes)) as thumb_img:
        assert thumb_img.format == "WEBP"
        assert max(thumb_img.size) == 320


def test_process_jpeg_exif_transposes_and_strips_metadata() -> None:
    raw = _make_jpeg_with_exif_orientation(size=(120, 80), orientation=6)
    processed = process_uploaded_image(raw, "photo.jpeg", max_bytes=10 * 1024 * 1024)

    assert processed.ext == ".jpg"
    assert processed.mime_type == "image/jpeg"
    # Orientation 6 rotates 90 degrees -> dimensions swap to (80, 120)
    assert processed.width == 80
    assert processed.height == 120
    assert processed.token_estimate == 256  # minimum clamp for small image

    with Image.open(io.BytesIO(processed.clean_bytes)) as clean_img:
        assert clean_img.size == (80, 120)
        assert len(clean_img.getexif()) == 0

    with Image.open(io.BytesIO(processed.llm_jpeg_bytes)) as llm_img:
        assert llm_img.size == (80, 120)
        assert len(llm_img.getexif()) == 0


def test_process_webp_clean() -> None:
    raw = _make_webp((160, 120))
    processed = process_uploaded_image(raw, "shot.webp", max_bytes=10 * 1024 * 1024)

    assert processed.ext == ".webp"
    assert processed.mime_type == "image/webp"
    assert processed.width == 160
    assert processed.height == 120
    with Image.open(io.BytesIO(processed.clean_bytes)) as clean_img:
        assert clean_img.format == "WEBP"
    with Image.open(io.BytesIO(processed.thumb_webp_bytes)) as thumb_img:
        assert thumb_img.format == "WEBP"
        assert thumb_img.size == (160, 120)


def test_process_animated_gif_extracts_first_frame_with_warning() -> None:
    raw = _make_animated_gif()
    processed = process_uploaded_image(raw, "anim.gif", max_bytes=10 * 1024 * 1024)

    assert processed.ext == ".gif"
    assert processed.mime_type == "image/gif"
    assert len(processed.warnings) == 1
    assert processed.warnings[0].code == "animated_gif_first_frame"

    with Image.open(io.BytesIO(processed.clean_bytes)) as clean_img:
        assert getattr(clean_img, "n_frames", 1) == 1

    # Frame 0 was red (255, 0, 0)
    with Image.open(io.BytesIO(processed.llm_jpeg_bytes)) as llm_img:
        r, g, b = llm_img.getpixel((10, 10))
        assert r > 220 and g < 40 and b < 40


def test_process_image_rejects_invalid_cases() -> None:
    with pytest.raises(EmptyDocumentError):
        process_uploaded_image(b"", "empty.png", max_bytes=1024)

    tiny_png = _make_png((16, 16))
    with pytest.raises(DocumentTooLargeError):
        process_uploaded_image(tiny_png, "big.png", max_bytes=10)

    with pytest.raises(UnsupportedFormatError):
        process_uploaded_image(tiny_png, "vector.svg", max_bytes=1024 * 1024)

    with pytest.raises(DocumentCorruptError):
        process_uploaded_image(b"not a real png file", "fake.png", max_bytes=1024 * 1024)

    # Valid JPEG bytes renamed to .png -> mismatch rejected with UnsupportedFormatError
    jpeg = _make_jpeg_with_exif_orientation((32, 32), orientation=1)
    with pytest.raises(UnsupportedFormatError):
        process_uploaded_image(jpeg, "mismatch.png", max_bytes=1024 * 1024)

    # Pixel bomb (>8192 side) rejected with DocumentTooLargeError
    with pytest.raises(DocumentTooLargeError):
        process_uploaded_image(_make_pixel_bomb_png(), "bomb.png", max_bytes=1024 * 1024)


def test_process_animated_webp_warning_and_encode_error_wrapping() -> None:
    from unittest.mock import patch

    frame1 = Image.new("RGB", (40, 30), (255, 0, 0))
    frame2 = Image.new("RGB", (40, 30), (0, 255, 0))
    buf = io.BytesIO()
    frame1.save(buf, format="WEBP", save_all=True, append_images=[frame2], duration=100, loop=0)
    processed = process_uploaded_image(buf.getvalue(), "anim.webp", max_bytes=1024 * 1024)
    assert any(w.code == "animated_webp_first_frame" for w in processed.warnings)

    tiny_png = _make_png((16, 16))
    with patch("app.services.documents.image._encode_thumb_webp", side_effect=OSError("disk")):
        with pytest.raises(DocumentCorruptError):
            process_uploaded_image(tiny_png, "err.png", max_bytes=1024 * 1024)

    with patch("app.services.documents.image._encode_clean_image", side_effect=DocumentTooLargeError("too big")):
        with pytest.raises(DocumentTooLargeError):
            process_uploaded_image(tiny_png, "big_out.png", max_bytes=1024 * 1024)


def test_build_llm_jpeg_derivative_resizes_composites_and_handles_invalid_bytes() -> None:
    # Large transparent RGBA PNG -> white-composited JPEG resized to max_side with same token formula
    raw_rgba = _make_png(size=(2400, 1200), mode="RGBA", color=(0, 0, 255, 0))
    res = build_llm_jpeg_derivative(raw_rgba)
    assert res is not None
    jpeg_bytes, llm_w, llm_h, tokens = res
    assert (llm_w, llm_h) == (1568, 784)
    assert tokens == min(1600, max(256, (1568 * 784) // 750))
    with Image.open(io.BytesIO(jpeg_bytes)) as img:
        assert img.format == "JPEG"
        assert img.mode == "RGB"
        r, g, b = img.getpixel((10, 10))
        assert r >= 250 and g >= 250 and b >= 250

    # Animated GIF -> first frame (red)
    gif_res = build_llm_jpeg_derivative(_make_animated_gif())
    assert gif_res is not None
    gif_jpeg, gw, gh, gtokens = gif_res
    assert (gw, gh) == (80, 60)
    assert gtokens == 256
    with Image.open(io.BytesIO(gif_jpeg)) as img:
        r, g, b = img.getpixel((10, 10))
        assert r > 220 and g < 40 and b < 40

    # EXIF-rotated JPEG -> transposed dimensions
    exif_res = build_llm_jpeg_derivative(_make_jpeg_with_exif_orientation((120, 80), orientation=6))
    assert exif_res is not None
    assert exif_res[1:3] == (80, 120)

    # Custom max_side and strict max_bytes enforcement
    small_res = build_llm_jpeg_derivative(_make_webp((400, 200)), max_side=200)
    assert small_res is not None
    assert small_res[1:3] == (200, 100)
    assert build_llm_jpeg_derivative(_make_png((200, 200)), max_bytes=10) is None

    # Malformed / empty / pixel-bomb bytes never raise -> return None
    assert build_llm_jpeg_derivative(b"") is None
    assert build_llm_jpeg_derivative(b"not an image") is None
    assert build_llm_jpeg_derivative(b"<svg></svg>") is None
    assert build_llm_jpeg_derivative(_make_pixel_bomb_png()) is None


def test_compute_render_scale_and_encode_pil_image() -> None:
    from app.services.documents.image import (
        MAX_RENDER_PIXELS,
        compute_render_scale,
        encode_pil_image,
    )

    # Huge MediaBox must NOT hit a floor override
    scale = compute_render_scale(100_000, 100_000, target_scale=2.0, max_side=2048)
    assert scale is not None
    assert 100_000 * scale <= 2048.0 + 1e-6
    assert (100_000 * scale) * (100_000 * scale) <= MAX_RENDER_PIXELS + 1

    # Degenerate aspect ratio resulting in <1px side skips gracefully
    assert compute_render_scale(100_000, 10, target_scale=2.0, max_side=2048) is None
    assert compute_render_scale(0, 100, target_scale=2.0, max_side=2048) is None

    img = Image.new("CMYK", (16, 16), (0, 255, 255, 0))
    encoded = encode_pil_image(img, 100_000)
    assert encoded is not None and encoded.startswith(b"\x89PNG")

    # RGBA -> JPEG fallback must composite transparency onto white instead of black
    import random

    rng = random.Random(42)
    noisy = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    for x in range(0, 64):
        for y in range(0, 128):
            noisy.putpixel((x, y), (rng.randrange(256), rng.randrange(256), rng.randrange(256), 255))
    png_buf = io.BytesIO()
    noisy.save(png_buf, format="PNG")
    png_len = len(png_buf.getvalue())
    jpeg_data = encode_pil_image(noisy, png_len - 1)
    assert jpeg_data is not None and jpeg_data.startswith(b"\xff\xd8")
    with Image.open(io.BytesIO(jpeg_data)) as out:
        r, g, b = out.getpixel((110, 64))
        assert r >= 250 and g >= 250 and b >= 250
