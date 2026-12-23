from __future__ import annotations

import io
import urllib.error
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import ValidationError
from reportlab.pdfgen import canvas

from app.core.config import Settings, get_settings
from app.core.runtime import RuntimeSettings
from app.main import create_app
from app.services.documents.context import estimate_pre_turn_document_tokens
from app.services.documents.errors import VISION_IMAGES_DROPPED_NOTE_RU
from app.services.documents.tokens import estimate_document_tokens
from app.services.vision_support import clear_vision_support_cache, model_supports_vision
from tests.test_documents import (
    CapturingFakeGraph,
    _make_sample_pptx_with_table_chart_and_image,
    _png_bytes,
    _signup,
)


def _runtime(
    *,
    model_name: str = "deepseek/deepseek-r1",
    model_path: str = "https://openrouter.ai/api/v1",
    model_api_key: str = "sk-or-test-secret",
) -> RuntimeSettings:
    return RuntimeSettings(
        model_api_key=model_api_key,
        model_name=model_name,
        model_path=model_path,
        model_health_timeout_seconds=4.0,
        signup_enabled=True,
        deleted_chat_retention_days=30,
        deleted_chat_purge_interval_seconds=3600,
        message_max_length=8000,
        search_query_max_length=200,
        chat_title_max_length=120,
        folder_name_max_length=40,
        generation_poll_interval_seconds=0.4,
        stream_persist_interval_seconds=0.3,
        system_prompt="",
        model_context_window=40000,
        model_temperature=0.7,
    )


def _make_scanned_pdf() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    c.drawInlineImage(Image.new("RGB", (300, 300), (240, 240, 240)), 0, 0, width=400, height=400)
    c.save()
    return buf.getvalue()


@pytest.fixture(autouse=True)
def _reset_vision_cache() -> None:
    clear_vision_support_cache()
    yield
    clear_vision_support_cache()


def test_settings_validates_model_supports_vision(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("JWT_SECRET", "a" * 40)
    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "TRUE")
    assert Settings().model_supports_vision == "true"

    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "false")
    assert Settings().model_supports_vision == "false"

    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "auto")
    assert Settings().model_supports_vision == "auto"

    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "maybe")
    with pytest.raises(ValidationError):
        Settings()


def test_model_supports_vision_env_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    rt = _runtime()
    with patch("app.services.vision_support.fetch_provider_models_raw") as mock_fetch:
        monkeypatch.setenv("MODEL_SUPPORTS_VISION", "true")
        get_settings.cache_clear()
        assert model_supports_vision(rt) is True

        monkeypatch.setenv("MODEL_SUPPORTS_VISION", "false")
        get_settings.cache_clear()
        assert model_supports_vision(rt) is False
        mock_fetch.assert_not_called()
    get_settings.cache_clear()


def test_model_supports_vision_auto_openrouter_modalities_and_cache(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "auto")
    get_settings.cache_clear()
    payload = [
        {
            "id": "google/gemini-2.5-flash",
            "architecture": {"input_modalities": ["text", "image"]},
        },
        {
            "id": "deepseek/deepseek-r1",
            "architecture": {"input_modalities": ["text"]},
        },
        {
            "id": "custom/top-level-vlm",
            "input_modalities": ["text", "image"],
        },
        {
            "id": "custom/nested-text-only",
            "modalities": {"input": ["text"]},
        },
        {
            "id": "local/no-modalities",
            "owned_by": "lmstudio",
        },
    ]

    with patch("app.services.vision_support.fetch_provider_models_raw", return_value=payload) as mock_fetch:
        assert model_supports_vision(_runtime(model_name="google/gemini-2.5-flash")) is True
        # Second call for the same (model_path, model_name) hits the TTL cache.
        assert model_supports_vision(_runtime(model_name="google/gemini-2.5-flash")) is True
        assert mock_fetch.call_count == 1

        assert model_supports_vision(_runtime(model_name="deepseek/deepseek-r1")) is False
        assert model_supports_vision(_runtime(model_name="custom/top-level-vlm")) is True
        assert model_supports_vision(_runtime(model_name="custom/nested-text-only")) is False
        assert model_supports_vision(_runtime(model_name="local/no-modalities")) is None
        assert model_supports_vision(_runtime(model_name="unknown/model")) is None
    get_settings.cache_clear()


def test_model_supports_vision_auto_unreachable_returns_none_without_leaking_key(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "auto")
    get_settings.cache_clear()
    secret_key = "sk-or-v1-super-secret-value-never-log"
    rt = _runtime(model_name="deepseek/deepseek-r1", model_api_key=secret_key)

    with caplog.at_level("DEBUG", logger="app.services.vision_support"), patch(
        "app.services.vision_support.fetch_provider_models_raw",
        side_effect=urllib.error.URLError("connection refused"),
    ):
        assert model_supports_vision(rt) is None

    assert secret_key not in caplog.text
    get_settings.cache_clear()


def test_model_supports_vision_catches_http_exception(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import http.client

    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "auto")
    get_settings.cache_clear()
    rt = _runtime(model_name="deepseek/deepseek-r1")

    with patch(
        "app.services.vision_support.fetch_provider_models_raw",
        side_effect=http.client.BadStatusLine("bad"),
    ):
        assert model_supports_vision(rt) is None
    get_settings.cache_clear()


@pytest.fixture
def vision_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[TestClient, CapturingFakeGraph]:
    target = tmp_path / "uploads"
    target.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("UPLOAD_DIR", str(target))
    monkeypatch.setenv("AUTH_RATE_LIMIT", "1000")
    monkeypatch.setenv("CHAT_RATE_LIMIT", "1000")
    monkeypatch.setenv("UPLOAD_RATE_LIMIT", "1000")
    monkeypatch.setenv("MODEL_NAME", "deepseek/deepseek-r1")
    monkeypatch.setenv("MODEL_PATH", "https://openrouter.ai/api/v1")
    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "auto")
    get_settings.cache_clear()
    fake_graph = CapturingFakeGraph()
    app = create_app()
    with TestClient(app) as client:
        app.state.graph = fake_graph
        yield client, fake_graph
    get_settings.cache_clear()


def test_non_vision_model_rejects_image_and_scan_and_drops_pptx_images(
    vision_client: tuple[TestClient, CapturingFakeGraph],
) -> None:
    client, fake_graph = vision_client
    _signup(client, "nonvision-user")
    chat_id = client.post("/api/chats", json={}).json()["id"]

    # 1. Standalone image on text-only model -> HTTP 422 naming model + filename, zero orphan messages.
    img_up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("diagram.png", _png_bytes((120, 90)), "image/png")},
    )
    assert img_up.status_code == 201, img_up.text
    img_id = img_up.json()["id"]

    text_only_runtime = _runtime(model_name="deepseek/deepseek-r1")

    with (
        patch("app.services.generation.get_runtime", return_value=text_only_runtime),
        patch("app.services.generation.model_supports_vision", return_value=False),
    ):
        res_img = client.post(
            "/api/chat",
            json={"chat_id": chat_id, "message": "Опиши схему", "document_ids": [img_id]},
        )
    assert res_img.status_code == 422
    detail_img = res_img.json()["detail"]
    assert "deepseek/deepseek-r1" in detail_img
    assert "diagram.png" in detail_img
    assert client.get(f"/api/chats/{chat_id}").json()["messages"] == []
    assert client.get(f"/api/documents/{img_id}").json()["message_seq"] is None

    # 2. Scanned PDF on text-only model -> HTTP 422 naming model + filename, zero orphan messages.
    scan_up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("contract_scan.pdf", _make_scanned_pdf(), "application/pdf")},
    )
    assert scan_up.status_code == 201, scan_up.text
    scan_id = scan_up.json()["id"]

    with (
        patch("app.services.generation.get_runtime", return_value=text_only_runtime),
        patch("app.services.generation.model_supports_vision", return_value=False),
    ):
        res_scan = client.post(
            "/api/chat",
            json={"chat_id": chat_id, "message": "Прочитай скан", "document_ids": [scan_id]},
        )
    assert res_scan.status_code == 422
    detail_scan = res_scan.json()["detail"]
    assert "deepseek/deepseek-r1" in detail_scan
    assert "contract_scan.pdf" in detail_scan
    assert "скан" in detail_scan.lower()
    assert client.get(f"/api/chats/{chat_id}").json()["messages"] == []
    assert client.get(f"/api/documents/{scan_id}").json()["message_seq"] is None

    # 3. PPTX with embedded images on text-only model -> succeeds, drops image_url parts, appends note,
    #    and excludes dropped vision tokens from extra_prompt_tokens.
    chat2_id = client.post("/api/chats", json={}).json()["id"]
    pptx_up = client.post(
        f"/api/chats/{chat2_id}/documents",
        files={
            "file": (
                "deck.pptx",
                _make_sample_pptx_with_table_chart_and_image(),
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            )
        },
    )
    assert pptx_up.status_code == 201, pptx_up.text
    pptx_id = pptx_up.json()["id"]

    from app.services.usage import record_token_usage as real_record_token_usage

    captured_extra_tokens: list[int] = []

    async def _spy_record_token_usage(*args, **kwargs):
        captured_extra_tokens.append(int(kwargs.get("extra_prompt_tokens") or 0))
        return await real_record_token_usage(*args, **kwargs)

    with (
        patch("app.services.generation.get_runtime", return_value=text_only_runtime),
        patch("app.services.generation.model_supports_vision", return_value=False),
        patch("app.services.generation.record_token_usage", side_effect=_spy_record_token_usage),
    ):
        with client.stream(
            "POST",
            "/api/chat",
            json={"chat_id": chat2_id, "message": "Подведи итог", "document_ids": [pptx_id]},
        ) as resp:
            assert resp.status_code == 200
            "".join(resp.iter_text())

    assert fake_graph.captured_vision_parts[-1] == ()
    ctx = fake_graph.captured_contexts[-1]
    assert "Quarterly Review" in ctx
    assert VISION_IMAGES_DROPPED_NOTE_RU in ctx
    assert captured_extra_tokens == [estimate_document_tokens(ctx)]

    # Pre-turn token estimate excludes document vision tokens when MODEL_SUPPORTS_VISION=false.
    from uuid import uuid4

    from app.models.document import Document

    sample_doc = Document(
        id=uuid4(),
        chat_id=uuid4(),
        user_id=uuid4(),
        original_filename="deck.pptx",
        ext=".pptx",
        mime_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size_bytes=1000,
        sha256="a" * 64,
        storage_key="c/d.pptx",
        status="ready",
        kind="document",
        parsed_markdown="text",
        char_count=4,
        token_estimate=120,
        warnings=[],
        images=[{"id": "img-1", "llm_storage_key": "c/d/img.llm.jpg", "llm_token_estimate": 500}],
    )
    get_settings.cache_clear()
    with patch("app.services.documents.context.get_settings") as mock_cfg:
        mock_cfg.return_value = get_settings().model_copy(update={"model_supports_vision": "false"})
        assert estimate_pre_turn_document_tokens([sample_doc], 40000) == 120
        mock_cfg.return_value = get_settings().model_copy(update={"model_supports_vision": "true"})
        assert estimate_pre_turn_document_tokens([sample_doc], 40000) == 620


def test_unknown_and_true_vision_capability_preserve_multimodal_behavior(
    vision_client: tuple[TestClient, CapturingFakeGraph],
) -> None:
    client, fake_graph = vision_client
    _signup(client, "vision-unknown-user")
    chat_id = client.post("/api/chats", json={}).json()["id"]

    img_up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("photo.png", _png_bytes((120, 90)), "image/png")},
    )
    assert img_up.status_code == 201, img_up.text
    img_id = img_up.json()["id"]

    # Unknown (None) behaves identically to vision-capable models (no regression).
    with patch("app.services.generation.model_supports_vision", return_value=None):
        with client.stream(
            "POST",
            "/api/chat",
            json={"chat_id": chat_id, "message": "Что на фото?", "document_ids": [img_id]},
        ) as resp:
            assert resp.status_code == 200
            "".join(resp.iter_text())
    assert len(fake_graph.captured_vision_parts[-1]) == 2
    assert fake_graph.captured_vision_parts[-1][1]["image_url"]["url"].startswith(
        "data:image/jpeg;base64,"
    )

    # True also sends image parts unchanged.
    with patch("app.services.generation.model_supports_vision", return_value=True):
        with client.stream(
            "POST",
            "/api/chat",
            json={"chat_id": chat_id, "message": "Уточни детали"},
        ) as resp:
            assert resp.status_code == 200
            "".join(resp.iter_text())
    assert len(fake_graph.captured_vision_parts[-1]) == 2
    assert VISION_IMAGES_DROPPED_NOTE_RU not in fake_graph.captured_contexts[-1]
