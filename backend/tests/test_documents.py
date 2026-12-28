from __future__ import annotations

import asyncio
import io
import os
import shutil
import subprocess
import sys
import zipfile
from collections.abc import AsyncIterator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch
from uuid import UUID, uuid4

import docx
import openpyxl
import pytest
import xlwt
from fastapi.testclient import TestClient
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    HumanMessage,
    SystemMessage,
)
from langgraph.checkpoint.memory import InMemorySaver
from PIL import Image
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from reportlab.platypus import Table, TableStyle
from sqlalchemy import create_engine, text

from app.agent.emoji_filter import NO_EMOJI_SYSTEM_INSTRUCTION
from app.agent.graph import active_document_context, active_vision_parts, build_graph
from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.main import create_app
from app.models.document import Document
from app.services.documents.context import _truncate_structured_to_tokens
from app.services.documents.service import (
    _allocate_budgets,
    _persist_chat_artifact,
    build_document_context_block,
    build_vision_context_parts,
    effective_document_context_budget,
    estimate_pre_turn_document_tokens,
    purge_document,
    sanitize_display_filename,
    select_vision_images,
)
from app.services.documents.storage import LocalDocumentStorage, S3DocumentStorage
from app.services.documents.tokens import (
    clean_markdown_for_llm,
    estimate_document_tokens,
)
from app.services.generation import GenerationStartError


class FakeSnapshot:
    def __init__(self, messages: list[Any] | None = None) -> None:
        self.values = {"messages": messages or []}


class CapturingFakeGraph:
    def __init__(self, *, fail_before_checkpoint: bool = False) -> None:
        self.threads: dict[str, list[Any]] = {}
        self.captured_contexts: list[str] = []
        self.captured_vision_parts: list[tuple[dict[str, Any], ...]] = []
        self.captured_messages: list[str] = []
        self.fail_before_checkpoint = fail_before_checkpoint

    async def aget_state(self, config: dict[str, Any]) -> FakeSnapshot:
        thread_id = config["configurable"]["thread_id"]
        return FakeSnapshot(self.threads.get(thread_id, []))

    async def astream(
        self,
        payload: dict[str, Any],
        config: dict[str, Any],
        stream_mode: list[str] | None = None,
    ) -> AsyncIterator[tuple[str, Any]]:
        self.captured_contexts.append(active_document_context.get())
        self.captured_vision_parts.append(active_vision_parts.get())
        user_text = payload["messages"][0]["content"]
        self.captured_messages.append(user_text)
        if self.fail_before_checkpoint:
            raise RuntimeError("simulated provider failure")
        thread_id = config["configurable"]["thread_id"]
        history = list(self.threads.get(thread_id, []))
        history.append(HumanMessage(content=user_text))
        reply = f"echo:{user_text}"
        yield ("messages", (AIMessageChunk(content=reply), {}))
        history.append(AIMessage(content=reply))
        self.threads[thread_id] = history
        yield ("values", {"messages": history})


@pytest.fixture
def upload_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    target = tmp_path / "uploads"
    target.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("UPLOAD_DIR", str(target))
    monkeypatch.setenv("AUTH_RATE_LIMIT", "1000")
    monkeypatch.setenv("CHAT_RATE_LIMIT", "1000")
    monkeypatch.setenv("UPLOAD_RATE_LIMIT", "1000")
    monkeypatch.setenv("MODEL_SUPPORTS_VISION", "true")
    get_settings.cache_clear()
    yield target
    get_settings.cache_clear()


@pytest.fixture
def doc_client(upload_dir: Path) -> tuple[TestClient, CapturingFakeGraph, Path]:
    fake_graph = CapturingFakeGraph()
    app = create_app()
    with TestClient(app) as test_client:
        app.state.graph = fake_graph
        yield test_client, fake_graph, upload_dir


def _signup(client: TestClient, prefix: str) -> dict[str, Any]:
    email = f"{prefix}-{uuid4().hex[:10]}@example.com"
    response = client.post(
        "/api/auth/signup",
        json={"name": prefix, "email": email, "password": "Password123"},
    )
    assert response.status_code == 201, response.text
    return response.json()["user"]


def _db_sync_engine():
    url = get_settings().database_url.replace(
        "postgresql+asyncpg://",
        "postgresql+psycopg://",
        1,
    )
    return create_engine(url)


def _count_docs_in_db(chat_id: str) -> int:
    engine = _db_sync_engine()
    try:
        with engine.begin() as conn:
            row = conn.execute(
                text("SELECT count(*) FROM documents WHERE chat_id = :chat_id"),
                {"chat_id": UUID(chat_id)},
            ).scalar_one()
            return int(row)
    finally:
        engine.dispose()


def _set_chat_deleted_at(chat_id: str, deleted_at: datetime) -> None:
    engine = _db_sync_engine()
    try:
        with engine.begin() as conn:
            conn.execute(
                text("UPDATE chats SET deleted_at = :deleted_at WHERE id = :chat_id"),
                {"deleted_at": deleted_at, "chat_id": UUID(chat_id)},
            )
    finally:
        engine.dispose()


def _purge_deleted_doc(doc_id: str, upload_dir: Path) -> int:
    engine = _db_sync_engine()
    try:
        with engine.begin() as conn:
            updated = conn.execute(
                text(
                    "UPDATE documents SET deleted_at = :deleted_at "
                    "WHERE id = :id AND deleted_at IS NOT NULL"
                ),
                {
                    "deleted_at": datetime.now(timezone.utc)
                    - timedelta(days=get_settings().deleted_chat_retention_days + 1),
                    "id": UUID(doc_id),
                },
            ).rowcount
            assert updated == 1
    finally:
        engine.dispose()
    env = os.environ.copy()
    env["UPLOAD_DIR"] = str(upload_dir)
    purged = subprocess.check_output(
        [
            sys.executable,
            "-c",
            "import asyncio; from app.services.retention import purge_expired_deleted_documents; print(asyncio.run(purge_expired_deleted_documents()))",
        ],
        text=True,
        env=env,
    )
    return int(purged.strip())


def _promote_admin(email: str) -> None:
    engine = _db_sync_engine()
    try:
        with engine.begin() as conn:
            conn.execute(
                text("UPDATE users SET role = 'admin' WHERE email = :email"),
                {"email": email},
            )
    finally:
        engine.dispose()


def _png_bytes(size: tuple[int, int] = (96, 72), color: tuple[int, int, int] = (20, 120, 220)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _make_docx_with_table_numbering_and_image() -> bytes:
    d = docx.Document()
    d.add_heading("Технический отчёт", level=1)
    d.add_paragraph("Пункт один", style="List Number")
    d.add_paragraph("Пункт два", style="List Number")
    d.add_picture(io.BytesIO(_png_bytes((96, 72))))
    tbl = d.add_table(rows=2, cols=2)
    tbl.rows[0].cells[0].text = "Параметр"
    tbl.rows[0].cells[1].text = "Значение"
    tbl.rows[1].cells[0].text = "Задержка"
    tbl.rows[1].cells[1].text = "15ms"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def _make_digital_pdf_with_table_and_image() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=letter)
    width, height = letter
    c.drawString(60, height - 60, "Quarterly Engineering Summary Report")
    tbl = Table(
        [["Metric", "Value"], ["Latency", "12ms"], ["Throughput", "420rps"]],
        colWidths=[140, 100],
    )
    tbl.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 1, colors.black)]))
    tbl.wrapOn(c, width, height)
    tbl.drawOn(c, 60, height - 150)
    c.drawInlineImage(Image.new("RGB", (96, 72), (30, 144, 255)), 60, height - 280, width=96, height=72)
    c.drawString(60, height - 320, "Closing section with summary facts.")
    c.save()
    return buf.getvalue()


def _make_scanned_pdf() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(400, 400))
    c.drawInlineImage(Image.new("RGB", (300, 300), (240, 240, 240)), 0, 0, width=400, height=400)
    c.save()
    return buf.getvalue()


def _make_docm_bytes() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("[Content_Types].xml", b"<Types/>")
        zf.writestr("word/document.xml", b"<document/>")
        zf.writestr("word/vbaProject.bin", b"fake-macro")
    return buf.getvalue()


def test_storage_prevents_path_traversal_and_writes_atomically(tmp_path: Path) -> None:
    storage = LocalDocumentStorage(tmp_path / "root")
    storage.put("chat1/doc1.txt", b"hello")
    assert storage.exists("chat1/doc1.txt")
    assert storage.get("chat1/doc1.txt") == b"hello"

    storage.put("chat1/doc1/images/img-1.png", b"png")
    storage.delete_prefix("chat1/doc1")
    assert not storage.exists("chat1/doc1/images/img-1.png")
    assert storage.exists("chat1/doc1.txt")

    storage.delete("chat1/doc1.txt")
    assert not storage.exists("chat1/doc1.txt")

    for bad_key in ("../escape.txt", "/etc/passwd", "a\\b.txt", "ok\x00bad.txt", ""):
        with pytest.raises(ValueError):
            storage.put(bad_key, b"x")


def test_documents_api_with_s3_storage(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.routers import documents as documents_router
    from tests.test_s3_storage import FakeS3Client

    client, _, upload_dir = doc_client
    s3 = FakeS3Client()
    storage = S3DocumentStorage(s3, "docs", legacy=LocalDocumentStorage(upload_dir))
    monkeypatch.setattr(documents_router, "get_document_storage", lambda: storage)

    _signup(client, "s3-owner")
    chat_id = client.post("/api/chats", json={}).json()["id"]
    original = _make_docx_with_table_numbering_and_image()
    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("report.docx", original, "application/octet-stream")},
    )
    assert up.status_code == 201, up.text
    doc_id = up.json()["id"]

    engine = _db_sync_engine()
    try:
        with engine.begin() as conn:
            storage_key, markdown = conn.execute(
                text("SELECT storage_key, parsed_markdown FROM documents WHERE id = :id"),
                {"id": UUID(doc_id)},
            ).one()
    finally:
        engine.dispose()
    assert s3.objects[storage_key] == original
    assert "Параметр" in markdown
    assert not any(path.is_file() for path in upload_dir.rglob("*"))

    dl = client.get(f"/api/documents/{doc_id}/download")
    assert dl.status_code == 200
    assert dl.content == original
    assert dl.headers["content-disposition"].startswith("attachment;")
    img = client.get(f"/api/documents/{doc_id}/images/img-1")
    assert img.status_code == 200
    assert img.headers["content-type"] == "image/png"

    s3.down = True
    assert client.get(f"/api/documents/{doc_id}/download").status_code == 503
    failed = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("a.txt", b"hello", "text/plain")},
    )
    assert failed.status_code == 503
    assert failed.json()["error_code"] == "storage_unavailable"
    assert _count_docs_in_db(chat_id) == 1
    s3.down = False

    saved = s3.objects.pop(storage_key)
    assert client.get(f"/api/documents/{doc_id}/download").status_code == 404
    s3.objects[storage_key] = saved

    assert client.delete(f"/api/documents/{doc_id}").status_code == 204
    assert s3.objects[storage_key] == original
    assert client.get(f"/api/documents/{doc_id}/download").status_code == 404

    async def _purge() -> None:
        async with AsyncSessionLocal() as db:
            doc = await db.get(Document, UUID(doc_id))
            assert doc is not None and doc.deleted_at is not None
            await purge_document(db, doc, storage)

    client.portal.call(_purge)
    assert s3.objects == {}


def test_tokens_and_clean_markdown_for_llm() -> None:
    cyr_tokens = estimate_document_tokens("Привет мир")
    lat_tokens = estimate_document_tokens("Hello worl")
    assert cyr_tokens >= lat_tokens
    assert estimate_document_tokens("   ") == 0

    raw = (
        "<!-- page:2 -->\n<!-- slide:5 -->\n<!-- sheet:Q1 Summary -->\n"
        "Intro ![Схема архитектуры](/api/documents/1234/images/img-1) and ![Рис](doc-image://img-2)"
    )
    cleaned = clean_markdown_for_llm(raw)
    assert "/api/documents/" not in cleaned
    assert "doc-image://" not in cleaned
    assert "[Изображение: Схема архитектуры]" in cleaned
    assert "[Изображение: Рис]" in cleaned
    assert "[Страница 2]" in cleaned
    assert "[Слайд 5]" in cleaned
    assert "[Лист: Q1 Summary]" in cleaned
    assert "<!-- page:2 -->" not in cleaned
    assert "<!-- slide:5 -->" not in cleaned
    assert "<!-- sheet:Q1 Summary -->" not in cleaned


def test_sanitize_display_filename() -> None:
    assert sanitize_display_filename("../../secret/report.pdf") == "report.pdf"
    assert sanitize_display_filename("C:\\Users\\bob\\отчёт\x00.docx") == "отчёт.docx"
    assert sanitize_display_filename("...") == "..."
    assert sanitize_display_filename("..") == "document"
    long_name = "a" * 300 + ".pdf"
    sanitized = sanitize_display_filename(long_name)
    assert len(sanitized) == 255
    assert sanitized.endswith(".pdf")


def test_public_config_includes_document_limits(doc_client: tuple[TestClient, CapturingFakeGraph, Path]) -> None:
    client, _, _ = doc_client
    res = client.get("/api/config")
    assert res.status_code == 200
    body = res.json()
    assert body["upload_max_file_bytes"] == get_settings().upload_max_file_bytes
    assert body["upload_max_files_per_chat"] == get_settings().upload_max_files_per_chat
    assert ".pdf" in body["upload_allowed_extensions"]
    assert body["document_context_max_tokens"] == get_settings().document_context_max_tokens


def test_upload_formats_preview_images_download_isolation_and_delete(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, fake_graph, upload_dir = doc_client
    _signup(client, "doc-owner")
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]

    # 1. UTF-8 TXT
    txt_utf8 = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("заметка.txt", "Привет, это UTF-8 документ.".encode("utf-8"), "text/plain")},
    )
    assert txt_utf8.status_code == 201, txt_utf8.text
    assert txt_utf8.json()["original_filename"] == "заметка.txt"

    # 2. cp1251 TXT
    txt_cp1251 = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("legacy.txt", "Кириллица в кодировке Windows-1251.".encode("cp1251"), "text/plain")},
    )
    assert txt_cp1251.status_code == 201, txt_cp1251.text
    cp_detail = client.get(f"/api/documents/{txt_cp1251.json()['id']}")
    assert cp_detail.status_code == 200
    assert "Кириллица" in cp_detail.json()["parsed_markdown"]

    # 3. Markdown
    md_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("notes.md", b"# Heading\n\nSome **markdown** content.", "text/markdown")},
    )
    assert md_res.status_code == 201, md_res.text

    # 4. DOCX with table + numbering + embedded PNG
    docx_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={
            "file": (
                "отчёт.docx",
                _make_docx_with_table_numbering_and_image(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert docx_res.status_code == 201, docx_res.text
    docx_meta = docx_res.json()
    docx_id = docx_meta["id"]
    assert docx_meta["image_count"] == 1

    docx_detail = client.get(f"/api/documents/{docx_id}")
    assert docx_detail.status_code == 200
    d_body = docx_detail.json()
    assert f"/api/documents/{docx_id}/images/img-1" in d_body["parsed_markdown"]
    assert "doc-image://" not in d_body["parsed_markdown"]
    assert d_body["images"][0]["url"] == f"/api/documents/{docx_id}/images/img-1"
    assert "Параметр" in d_body["parsed_markdown"]
    assert "Пункт один" in d_body["parsed_markdown"]

    img_res = client.get(f"/api/documents/{docx_id}/images/img-1")
    assert img_res.status_code == 200
    assert img_res.headers["content-type"] == "image/png"
    assert img_res.headers["x-content-type-options"] == "nosniff"
    assert "private" in img_res.headers["cache-control"]

    # Download with Cyrillic filename RFC 5987 safe header
    dl_res = client.get(f"/api/documents/{docx_id}/download")
    assert dl_res.status_code == 200
    assert dl_res.headers["x-content-type-options"] == "nosniff"
    cd = dl_res.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert "filename*=UTF-8''" in cd

    # 5. Born-digital PDF with table + embedded PNG
    pdf_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("summary.pdf", _make_digital_pdf_with_table_and_image(), "application/pdf")},
    )
    assert pdf_res.status_code == 201, pdf_res.text
    pdf_id = pdf_res.json()["id"]
    assert pdf_res.json()["image_count"] == 1
    pdf_detail = client.get(f"/api/documents/{pdf_id}")
    assert pdf_detail.status_code == 200
    assert f"/api/documents/{pdf_id}/images/img-1" in pdf_detail.json()["parsed_markdown"]
    pdf_img = client.get(f"/api/documents/{pdf_id}/images/img-1")
    assert pdf_img.status_code == 200
    assert pdf_img.headers["x-content-type-options"] == "nosniff"

    # 6. RTF-as-.doc via LibreOffice if available
    if shutil.which("soffice"):
        rtf = rb"{\rtf1\ansi{\fonttbl\f0 Arial;}\f0\pard Hello from legacy DOC report!\par}"
        doc_res = client.post(
            f"/api/chats/{chat_id}/documents",
            files={"file": ("legacy.doc", rtf, "application/msword")},
        )
        assert doc_res.status_code == 201, doc_res.text
        doc_detail = client.get(f"/api/documents/{doc_res.json()['id']}")
        assert "Hello from legacy DOC report!" in doc_detail.json()["parsed_markdown"]

    # List endpoint
    listed = client.get(f"/api/chats/{chat_id}/documents")
    assert listed.status_code == 200
    assert any(item["id"] == docx_id for item in listed.json())

    # Cross-user isolation
    client.post("/api/auth/signout")
    _signup(client, "doc-intruder")
    assert client.get(f"/api/documents/{docx_id}").status_code == 404
    assert client.get(f"/api/documents/{docx_id}/download").status_code == 404
    assert client.get(f"/api/documents/{docx_id}/images/img-1").status_code == 404
    assert client.delete(f"/api/documents/{docx_id}").status_code == 404
    assert client.get(f"/api/chats/{chat_id}/documents").status_code == 404

    # Sign back in as owner? Create a clean delete verification with fresh upload using owner
    client.post("/api/auth/signout")
    owner2 = _signup(client, "doc-deleter")
    assert owner2["id"]
    chat2 = client.post("/api/chats", json={}).json()
    up = client.post(
        f"/api/chats/{chat2['id']}/documents",
        files={
            "file": (
                "del.docx",
                _make_docx_with_table_numbering_and_image(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert up.status_code == 201
    del_id = up.json()["id"]
    chat2_dir = upload_dir / chat2["id"]
    assert (chat2_dir / f"{del_id}.docx").is_file()
    assert (chat2_dir / del_id / "images" / "img-1.png").is_file()

    # Delete hides the document from its owner and future turns but keeps the files
    deleted = client.delete(f"/api/documents/{del_id}")
    assert deleted.status_code == 204
    assert _count_docs_in_db(chat2["id"]) == 1
    assert (chat2_dir / f"{del_id}.docx").is_file()
    assert (chat2_dir / del_id).is_dir()
    assert client.get(f"/api/chats/{chat2['id']}/documents").json() == []
    assert client.get(f"/api/documents/{del_id}").status_code == 404
    assert client.get(f"/api/documents/{del_id}/download").status_code == 404
    assert client.get(f"/api/documents/{del_id}/images/img-1").status_code == 404
    assert client.delete(f"/api/documents/{del_id}").status_code == 404

    with client.stream("POST", "/api/chat", json={"chat_id": chat2["id"], "message": "проверка"}) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())
    assert fake_graph.captured_contexts[-1] == ""

    # Retention purge removes the DB row, original file, AND image files
    assert _purge_deleted_doc(del_id, upload_dir) >= 1
    assert _count_docs_in_db(chat2["id"]) == 0
    assert not (chat2_dir / f"{del_id}.docx").exists()
    assert not (chat2_dir / del_id).exists()


def test_rejections_leave_zero_db_rows_and_zero_files(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, upload_dir = doc_client
    _signup(client, "doc-reject")
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]

    # 1. .docm and .pptm -> 422 macro_blocked
    r_docm = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("evil.docm", _make_docm_bytes(), "application/octet-stream")},
    )
    assert r_docm.status_code == 422
    assert r_docm.json()["error_code"] == "macro_blocked"

    r_pptm = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("macros.pptm", b"PK\x03\x04fake", "application/octet-stream")},
    )
    assert r_pptm.status_code == 422
    assert r_pptm.json()["error_code"] == "macro_blocked"

    # 2. Unsupported .exe -> 415 unsupported_format
    r_exe = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("run.exe", b"MZ\x90\x00binary", "application/octet-stream")},
    )
    assert r_exe.status_code == 415
    assert r_exe.json()["error_code"] == "unsupported_format"

    # 4. Oversized -> 413 file_too_large
    monkeypatch.setenv("UPLOAD_MAX_FILE_BYTES", "100")
    get_settings.cache_clear()
    r_big = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("big.txt", b"x" * 250, "text/plain")},
    )
    assert r_big.status_code == 413
    assert r_big.json()["error_code"] == "file_too_large"
    assert _count_docs_in_db(chat_id) == 0
    assert list(upload_dir.rglob("*")) == []

    # 5. Chat file limit -> 409 chat_file_limit
    monkeypatch.setenv("UPLOAD_MAX_FILE_BYTES", "1048576")
    monkeypatch.setenv("UPLOAD_MAX_FILES_PER_CHAT", "1")
    get_settings.cache_clear()
    ok = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("one.txt", b"first doc", "text/plain")},
    )
    assert ok.status_code == 201
    second = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("two.txt", b"second doc", "text/plain")},
    )
    assert second.status_code == 409
    assert second.json()["error_code"] == "chat_file_limit"
    assert _count_docs_in_db(chat_id) == 1


def test_chat_with_documents_doc_only_followup_and_foreign_doc_rejection(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, fake_graph, _ = doc_client
    _signup(client, "doc-chat-owner")
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]

    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={
            "file": (
                "квартальный_отчёт.docx",
                _make_docx_with_table_numbering_and_image(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert up.status_code == 201
    doc_id = up.json()["id"]

    # Doc-only turn (empty message)
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "", "document_ids": [doc_id]},
    ) as resp:
        assert resp.status_code == 200
        body = "".join(resp.iter_text())
    assert "type" in body and "done" in body
    ctx = fake_graph.captured_contexts[0]
    assert '<document name="квартальный_отчёт.docx"' in ctx
    assert "Технический отчёт" in ctx
    assert "[Изображение:" in ctx
    assert "/api/documents/" not in ctx

    detail = client.get(f"/api/chats/{chat_id}").json()
    assert detail["title"] == "квартальный_отчёт"
    assert len(detail["documents"]) == 1
    assert detail["documents"][0]["message_seq"] == 0
    assert len(detail["messages"][0]["attachments"]) == 1
    assert detail["messages"][0]["attachments"][0]["id"] == doc_id
    assert detail["messages"][1]["attachments"] == []

    # Follow-up turn WITHOUT document_ids still sees the chat's attached document!
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "какая там задержка?"},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())
    assert "Технический отчёт" in fake_graph.captured_contexts[1]
    assert "[Изображение:" in fake_graph.captured_contexts[1]

    # Foreign document_id rejected
    client.post("/api/auth/signout")
    _signup(client, "doc-chat-other")
    other_chat = client.post("/api/chats", json={}).json()
    bad = client.post(
        "/api/chat",
        json={"chat_id": other_chat["id"], "message": "стеал", "document_ids": [doc_id]},
    )
    assert bad.status_code == 404


def test_failed_generation_unbinds_document_for_retry(
    upload_dir: Path,
) -> None:
    failing_graph = CapturingFakeGraph(fail_before_checkpoint=True)
    app = create_app()
    with TestClient(app) as client:
        app.state.graph = failing_graph
        _signup(client, "doc-unbind")
        chat = client.post("/api/chats", json={}).json()
        chat_id = chat["id"]
        up = client.post(
            f"/api/chats/{chat_id}/documents",
            files={"file": ("retry.txt", b"retry payload", "text/plain")},
        )
        assert up.status_code == 201
        doc_id = up.json()["id"]

        with client.stream(
            "POST",
            "/api/chat",
            json={"chat_id": chat_id, "message": "попытка 1", "document_ids": [doc_id]},
        ) as resp:
            assert resp.status_code == 200
            body = "".join(resp.iter_text())
        assert '"type": "error"' in body

        refreshed = client.get(f"/api/documents/{doc_id}").json()
        assert refreshed["message_seq"] is None


def test_purge_deletes_uploaded_files_on_disk(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, upload_dir = doc_client
    _signup(client, "doc-purge")
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]
    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("bye.txt", b"temporary file", "text/plain")},
    )
    assert up.status_code == 201
    assert (upload_dir / chat_id).is_dir()

    assert client.delete(f"/api/chats/{chat_id}").status_code == 204
    _set_chat_deleted_at(
        chat_id,
        datetime.now(timezone.utc)
        - timedelta(days=get_settings().deleted_chat_retention_days + 1),
    )

    env = os.environ.copy()
    env["UPLOAD_DIR"] = str(upload_dir)
    purged = subprocess.check_output(
        [
            sys.executable,
            "-c",
            "import asyncio; from app.services.retention import purge_expired_deleted_chats; print(asyncio.run(purge_expired_deleted_chats()))",
        ],
        text=True,
        env=env,
    )
    assert int(purged.strip()) >= 1
    assert not (upload_dir / chat_id).exists()


def test_admin_permanently_deletes_chat(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, upload_dir = doc_client
    _signup(client, "hard-del-owner")
    chat_ids = []
    for _ in range(2):
        chat_id = client.post("/api/chats", json={}).json()["id"]
        up = client.post(
            f"/api/chats/{chat_id}/documents",
            files={"file": ("bye.txt", b"temporary file", "text/plain")},
        )
        assert up.status_code == 201
        chat_ids.append(chat_id)
    archived_id, active_id = chat_ids
    assert client.delete(f"/api/chats/{archived_id}").status_code == 204
    assert client.delete(f"/api/admin/chats/{archived_id}").status_code == 403
    assert (upload_dir / archived_id).is_dir()

    client.post("/api/auth/signout")
    admin = _signup(client, "hard-del-admin")
    _promote_admin(admin["email"])

    deleted_threads: list[str] = []

    class FakeCheckpointer:
        async def adelete_thread(self, thread_id: str) -> None:
            deleted_threads.append(thread_id)

    app = client.app
    original = app.state.checkpointer
    app.state.checkpointer = FakeCheckpointer()
    try:
        for chat_id in chat_ids:
            assert client.delete(f"/api/admin/chats/{chat_id}").status_code == 204
            assert client.get(f"/api/admin/chats/{chat_id}").status_code == 404
            assert client.delete(f"/api/admin/chats/{chat_id}").status_code == 404
            assert _count_docs_in_db(chat_id) == 0
            assert not (upload_dir / chat_id).exists()
    finally:
        app.state.checkpointer = original
    assert deleted_threads == [archived_id, active_id]


async def test_build_graph_injects_document_system_message_without_checkpointing() -> None:
    received_prompts: list[list[Any]] = []

    class FakeModel:
        def astream(self, messages: list[Any]):
            received_prompts.append(list(messages))

            async def _gen():
                yield AIMessageChunk(content="Ответ по документу")

            return _gen()

    runtime = MagicMock()
    runtime.model_name = "test-model"
    runtime.model_api_key = "test-key"
    runtime.model_path = "http://127.0.0.1:1234/v1"
    runtime.system_prompt = ""

    saver = InMemorySaver()
    with patch("app.agent.graph.get_runtime", return_value=runtime), patch(
        "app.agent.graph.ChatOpenAI", return_value=FakeModel()
    ):
        graph = build_graph(saver)

    doc_ctx = '<document name="a.txt" type="txt" pages="" images="0" truncated="false">\nФакт 42\n</document>'
    config = {"configurable": {"thread_id": "unit-doc-thread"}}
    token = active_document_context.set(doc_ctx)
    try:
        async for _ in graph.astream(
            {"messages": [{"role": "user", "content": "Что в файле?"}]},
            config,
            stream_mode=["messages"],
        ):
            pass
    finally:
        active_document_context.reset(token)

    assert len(received_prompts) == 1
    prompt = received_prompts[0]
    assert isinstance(prompt[0], SystemMessage)
    assert prompt[0].content == f"{NO_EMOJI_SYSTEM_INSTRUCTION}\n\n{doc_ctx}"
    assert isinstance(prompt[1], HumanMessage)

    snapshot = await graph.aget_state(config)
    stored = snapshot.values.get("messages") or []
    assert all(not isinstance(m, SystemMessage) for m in stored)


async def test_build_document_context_block_truncation(upload_dir: Path) -> None:
    chat_id = uuid4()
    user_id = uuid4()
    doc_a = Document(
        id=uuid4(),
        chat_id=chat_id,
        user_id=user_id,
        original_filename="long.txt",
        ext=".txt",
        mime_type="text/plain; charset=utf-8",
        size_bytes=2000,
        sha256="a" * 64,
        storage_key=f"{chat_id}/long.txt",
        status="ready",
        parsed_markdown="Длинный текст с фактами. " * 200,
        char_count=5000,
        token_estimate=2000,
        page_count=1,
        warnings=[],
        images=[],
    )
    async with AsyncSessionLocal() as db:
        # Mock scalars return to test truncation logic cleanly without DB rows
        with patch.object(db, "scalars") as mock_scalars:
            mock_scalars.return_value = [doc_a]
            text_block, est = await build_document_context_block(db, chat_id, max_tokens=160)
    assert 'truncated="true"' in text_block
    assert "...[содержимое обрезано под лимит контекста]" in text_block
    assert 0 < est <= 180


async def test_build_graph_merges_system_prompt_and_document_context_into_single_message() -> None:
    received_prompts: list[list[Any]] = []

    class FakeModel:
        def astream(self, messages: list[Any]):
            received_prompts.append(list(messages))

            async def _gen():
                yield AIMessageChunk(content="OK")

            return _gen()

    runtime = MagicMock()
    runtime.model_name = "test-model"
    runtime.model_api_key = "test-key"
    runtime.model_path = "http://127.0.0.1:1234/v1"
    runtime.system_prompt = "Отвечай кратко и по делу."

    saver = InMemorySaver()
    with patch("app.agent.graph.get_runtime", return_value=runtime), patch(
        "app.agent.graph.ChatOpenAI", return_value=FakeModel()
    ):
        graph = build_graph(saver)

    doc_ctx = '<document name="b.txt" type="txt" pages="" images="0" truncated="false">\nФакт 99\n</document>'
    config = {"configurable": {"thread_id": "unit-single-system-thread"}}
    token = active_document_context.set(doc_ctx)
    try:
        async for _ in graph.astream(
            {"messages": [{"role": "user", "content": "Привет"}]},
            config,
            stream_mode=["messages"],
        ):
            pass
    finally:
        active_document_context.reset(token)

    assert len(received_prompts) == 1
    prompt = received_prompts[0]
    system_msgs = [m for m in prompt if isinstance(m, SystemMessage)]
    assert len(system_msgs) == 1
    assert (
        system_msgs[0].content
        == f"{NO_EMOJI_SYSTEM_INSTRUCTION}\n\nОтвечай кратко и по делу.\n\n{doc_ctx}"
    )
    assert isinstance(prompt[0], SystemMessage)
    assert isinstance(prompt[1], HumanMessage)


def test_effective_document_context_budget_clamps_to_model_window() -> None:
    assert effective_document_context_budget(24_000, 8_000) == 4_800
    assert effective_document_context_budget(24_000, 100_000) == 24_000
    assert effective_document_context_budget(24_000, 0) == 0


async def test_build_document_context_block_prioritizes_new_small_doc(upload_dir: Path) -> None:
    chat_id = uuid4()
    user_id = uuid4()
    big_old = Document(
        id=uuid4(),
        chat_id=chat_id,
        user_id=user_id,
        original_filename="huge_old.txt",
        ext=".txt",
        mime_type="text/plain; charset=utf-8",
        size_bytes=5000,
        sha256="b" * 64,
        storage_key=f"{chat_id}/huge_old.txt",
        status="ready",
        parsed_markdown="Очень длинный старый отчёт с множеством строк. " * 300,
        char_count=14000,
        token_estimate=5000,
        page_count=10,
        warnings=[],
        images=[],
    )
    small_new = Document(
        id=uuid4(),
        chat_id=chat_id,
        user_id=user_id,
        original_filename="fresh_note.txt",
        ext=".txt",
        mime_type="text/plain; charset=utf-8",
        size_bytes=120,
        sha256="c" * 64,
        storage_key=f"{chat_id}/fresh_note.txt",
        status="ready",
        parsed_markdown="Критически важный новый факт: код запуска 7742.",
        char_count=47,
        token_estimate=25,
        page_count=1,
        warnings=[],
        images=[],
    )
    async with AsyncSessionLocal() as db:
        with patch.object(db, "scalars") as mock_scalars:
            mock_scalars.return_value = [big_old, small_new]
            text_block, est = await build_document_context_block(
                db,
                chat_id,
                max_tokens=300,
                priority_document_ids=[small_new.id],
            )
    assert '<document name="fresh_note.txt"' in text_block
    assert 'truncated="false"' in text_block.split("</document>")[0]
    assert "7742" in text_block
    assert '<document name="huge_old.txt"' in text_block
    assert 'truncated="true"' in text_block
    assert "...[содержимое обрезано под лимит контекста]" in text_block
    assert text_block.index("fresh_note.txt") < text_block.index("huge_old.txt")
    assert 0 < est <= 310


def test_get_chat_reports_pre_turn_document_context_tokens(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, _ = doc_client
    _signup(client, "doc-preturn-ctx")
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]

    empty_detail = client.get(f"/api/chats/{chat_id}").json()
    assert empty_detail["context_tokens"] == 0

    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={
            "file": (
                "spec.txt",
                "Спецификация системы с описанием архитектуры и требований. ".encode("utf-8") * 5,
                "text/plain",
            )
        },
    )
    assert up.status_code == 201, up.text
    expected_tokens = up.json()["token_estimate"]
    assert expected_tokens > 0

    detail = client.get(f"/api/chats/{chat_id}").json()
    assert detail["messages"] == []
    assert detail["context_tokens"] == expected_tokens


def test_public_config_includes_vision_limits(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, _ = doc_client
    res = client.get("/api/config")
    assert res.status_code == 200
    body = res.json()
    assert body["upload_max_image_bytes"] == get_settings().upload_max_image_bytes
    assert body["vision_max_images_per_turn"] == get_settings().vision_max_images_per_turn
    assert ".png" in body["upload_allowed_image_extensions"]
    assert ".webp" in body["upload_allowed_image_extensions"]


def test_image_upload_preview_isolation_chat_overflow_and_delete(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, fake_graph, upload_dir = doc_client
    _signup(client, "vision-owner")
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]

    # Upload PNG image
    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("архитектура.png", _png_bytes((200, 120), (20, 100, 200)), "image/png")},
    )
    assert up.status_code == 201, up.text
    meta = up.json()
    img_id = meta["id"]
    assert meta["kind"] == "image"
    assert meta["width"] == 200
    assert meta["height"] == 120
    assert meta["image_count"] == 0
    assert meta["token_estimate"] >= 256

    # Detail also hides internal llm/thumb derivatives, and /images/{id} refuses uploaded images
    detail_res = client.get(f"/api/documents/{img_id}")
    assert detail_res.status_code == 200
    assert detail_res.json()["images"] == []
    assert detail_res.json()["image_count"] == 0
    assert client.get(f"/api/documents/{img_id}/images/llm").status_code == 404
    assert client.get(f"/api/documents/{img_id}/images/thumb").status_code == 404

    # Unsupported .svg reports image formats in localized detail
    svg_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("icon.svg", b"<svg/>", "image/svg+xml")},
    )
    assert svg_res.status_code == 415
    assert svg_res.json()["error_code"] == "unsupported_format"
    assert "PNG" in svg_res.json()["detail"]

    # Pre-turn context tokens includes image estimate
    chat_before = client.get(f"/api/chats/{chat_id}").json()
    assert chat_before["context_tokens"] == meta["token_estimate"]

    # Preview thumb & full
    thumb = client.get(f"/api/documents/{img_id}/preview?size=thumb")
    assert thumb.status_code == 200
    assert thumb.headers["content-type"] == "image/webp"
    assert thumb.headers["x-content-type-options"] == "nosniff"
    assert thumb.headers["content-disposition"] == "inline"

    full = client.get(f"/api/documents/{img_id}/preview?size=full")
    assert full.status_code == 200
    assert full.headers["content-type"] == "image/png"
    assert full.headers["x-content-type-options"] == "nosniff"
    assert full.headers["content-disposition"] == "inline"

    # Text doc preview returns 404
    txt = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("plain.txt", b"just text", "text/plain")},
    )
    assert txt.status_code == 201
    assert client.get(f"/api/documents/{txt.json()['id']}/preview").status_code == 404

    # Image-only turn (empty message -> natural Russian prompt + filename title)
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "", "document_ids": [img_id]},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())

    assert fake_graph.captured_messages[0] == "Опиши и проанализируй прикреплённое изображение."
    chat_after = client.get(f"/api/chats/{chat_id}").json()
    assert chat_after["title"] == "архитектура"
    parts0 = fake_graph.captured_vision_parts[0]
    assert len(parts0) == 2
    assert parts0[0]["type"] == "text"
    assert "[Изображение: архитектура.png (текущее сообщение)]" == parts0[0]["text"]
    assert parts0[1]["type"] == "image_url"
    assert parts0[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
    assert "detail" not in parts0[1]["image_url"]
    # Image rows must NOT appear as empty <document> blocks in text context
    assert "архитектура.png" not in fake_graph.captured_contexts[0]
    assert '<document name="plain.txt"' in fake_graph.captured_contexts[0]

    # Follow-up turn WITHOUT document_ids STILL receives the image
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Какой цвет преобладает?"},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())
    parts1 = fake_graph.captured_vision_parts[1]
    assert len(parts1) == 2
    assert parts1[0]["text"] == "[Изображение: архитектура.png]"
    assert parts1[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")

    # Upload 4 more images (total 5) -> cap at 4, prioritizing current turn + overflow note
    extra_ids: list[str] = []
    for idx in range(4):
        r = client.post(
            f"/api/chats/{chat_id}/documents",
            files={"file": (f"img_{idx}.png", _png_bytes((100, 100), (idx * 50, 50, 100)), "image/png")},
        )
        assert r.status_code == 201, r.text
        extra_ids.append(r.json()["id"])

    # Send message prioritizing the OLDEST image (img_id) -> img_id must be included + 3 most recent (img_1..3), img_0 omitted
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Сравни с первым", "document_ids": [img_id]},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())
    parts2 = fake_graph.captured_vision_parts[2]
    assert len(parts2) == 8  # 4 images * (text + image_url)
    labels = [p["text"] for p in parts2 if p["type"] == "text"]
    assert any("архитектура.png (текущее сообщение)" in lbl for lbl in labels)
    assert any("img_3.png" in lbl for lbl in labels)
    assert not any("img_0.png" in lbl for lbl in labels)
    assert "img_0.png" in fake_graph.captured_contexts[2]
    assert "вне окна последних 4" in fake_graph.captured_contexts[2]

    # Cross-user isolation on /preview
    client.post("/api/auth/signout")
    _signup(client, "vision-intruder")
    assert client.get(f"/api/documents/{img_id}/preview?size=thumb").status_code == 404
    assert client.get(f"/api/documents/{img_id}/preview?size=full").status_code == 404

    # Delete removes DB row AND original + llm.jpg + thumb.webp AND removes from next turn
    client.post("/api/auth/signout")
    _signup(client, "vision-deleter")
    chat2 = client.post("/api/chats", json={}).json()
    up2 = client.post(
        f"/api/chats/{chat2['id']}/documents",
        files={"file": ("gone.png", _png_bytes((120, 90)), "image/png")},
    )
    assert up2.status_code == 201
    del_id = up2.json()["id"]
    chat2_dir = upload_dir / chat2["id"]
    assert (chat2_dir / f"{del_id}.png").is_file()
    assert (chat2_dir / del_id / "llm.jpg").is_file()
    assert (chat2_dir / del_id / "thumb.webp").is_file()

    assert client.delete(f"/api/documents/{del_id}").status_code == 204
    assert _count_docs_in_db(chat2["id"]) == 1
    assert (chat2_dir / f"{del_id}.png").is_file()
    assert client.get(f"/api/documents/{del_id}/preview?size=thumb").status_code == 404

    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat2["id"], "message": "проверка"},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())
    assert fake_graph.captured_vision_parts[-1] == ()

    assert _purge_deleted_doc(del_id, upload_dir) >= 1
    assert _count_docs_in_db(chat2["id"]) == 0
    assert not (chat2_dir / f"{del_id}.png").exists()
    assert not (chat2_dir / del_id).exists()


async def test_build_graph_injects_vision_parts_without_checkpointing_base64() -> None:
    received_prompts: list[list[Any]] = []

    class FakeModel:
        def astream(self, messages: list[Any]):
            received_prompts.append(list(messages))

            async def _gen():
                yield AIMessageChunk(content="На изображении синий квадрат")

            return _gen()

    runtime = MagicMock()
    runtime.model_name = "test-vision-model"
    runtime.model_api_key = "test-key"
    runtime.model_path = "http://127.0.0.1:1234/v1"
    runtime.system_prompt = ""

    saver = InMemorySaver()
    with patch("app.agent.graph.get_runtime", return_value=runtime), patch(
        "app.agent.graph.ChatOpenAI", return_value=FakeModel()
    ):
        graph = build_graph(saver)

    vision_parts = (
        {"type": "text", "text": "[Изображение: square.png]"},
        {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,ZmFrZS1iYXNlNjQ="}},
    )
    config = {"configurable": {"thread_id": "unit-vision-thread"}}
    v_token = active_vision_parts.set(vision_parts)
    try:
        async for _ in graph.astream(
            {"messages": [{"role": "user", "content": "Что на картинке?"}]},
            config,
            stream_mode=["messages"],
        ):
            pass
    finally:
        active_vision_parts.reset(v_token)

    assert len(received_prompts) == 1
    sent_human = received_prompts[0][-1]
    assert isinstance(sent_human, HumanMessage)
    assert isinstance(sent_human.content, list)
    assert sent_human.content == [
        *vision_parts,
        {"type": "text", "text": "Что на картинке?"},
    ]

    # Checkpoint MUST store plain string HumanMessage content with zero base64
    snapshot = await graph.aget_state(config)
    stored = snapshot.values.get("messages") or []
    stored_human = [m for m in stored if isinstance(m, HumanMessage)]
    assert len(stored_human) == 1
    assert stored_human[0].content == "Что на картинке?"
    assert "base64" not in str(stored)
    assert "ZmFrZS1iYXNlNjQ=" not in str(stored)


def test_admin_can_inspect_user_chat_artifacts_including_archived_readonly(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, _ = doc_client

    # User A creates chat, uploads DOCX (with embedded PNG) + direct PNG, sends message attaching both,
    # and uploads a staged .txt file.
    user_a = _signup(client, "admin-inspect-owner")
    user_a_id = user_a["id"]
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]

    docx_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={
            "file": (
                "отчёт.docx",
                _make_docx_with_table_numbering_and_image(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert docx_res.status_code == 201, docx_res.text
    docx_id = docx_res.json()["id"]

    img_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("diagram.png", _png_bytes((160, 100), (40, 120, 200)), "image/png")},
    )
    assert img_res.status_code == 201, img_res.text
    img_id = img_res.json()["id"]

    with client.stream(
        "POST",
        "/api/chat",
        json={
            "chat_id": chat_id,
            "message": "Проанализируй файлы",
            "document_ids": [docx_id, img_id],
        },
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())

    staged_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("staged.txt", "Черновая заметка для проверки.".encode("utf-8"), "text/plain")},
    )
    assert staged_res.status_code == 201, staged_res.text
    staged_id = staged_res.json()["id"]

    # Create and promote admin user, then check document_count on user A's chats list.
    client.post("/api/auth/signout")
    admin_user = _signup(client, "admin-inspector")
    _promote_admin(admin_user["email"])

    listed = client.get(f"/api/admin/users/{user_a_id}/chats")
    assert listed.status_code == 200, listed.text
    target_chat = next(item for item in listed.json() if item["id"] == chat_id)
    assert target_chat["document_count"] == 3

    # Soft-delete user A's chat so it becomes archived.
    client.post("/api/auth/signout")
    signin_a = client.post(
        "/api/auth/signin",
        json={"email": user_a["email"], "password": "Password123"},
    )
    assert signin_a.status_code == 200, signin_a.text
    assert client.delete(f"/api/chats/{chat_id}").status_code == 204
    client.post("/api/auth/signout")

    # Admin inspects archived chat and all read-only document endpoints, but cannot delete.
    signin_admin = client.post(
        "/api/auth/signin",
        json={"email": admin_user["email"], "password": "Password123"},
    )
    assert signin_admin.status_code == 200, signin_admin.text

    admin_detail_res = client.get(f"/api/admin/chats/{chat_id}")
    assert admin_detail_res.status_code == 200, admin_detail_res.text
    detail = admin_detail_res.json()
    assert detail["deleted_at"] is not None
    assert detail["document_count"] == 3
    assert len(detail["documents"]) == 3
    assert {doc["id"] for doc in detail["documents"]} == {docx_id, img_id, staged_id}
    assert {att["id"] for att in detail["messages"][0]["attachments"]} == {docx_id, img_id}

    doc_detail_res = client.get(f"/api/documents/{docx_id}")
    assert doc_detail_res.status_code == 200, doc_detail_res.text
    assert f"/api/documents/{docx_id}/images/img-1" in doc_detail_res.json()["parsed_markdown"]

    embedded_img_res = client.get(f"/api/documents/{docx_id}/images/img-1")
    assert embedded_img_res.status_code == 200
    assert embedded_img_res.headers["content-type"] == "image/png"

    thumb_res = client.get(f"/api/documents/{img_id}/preview?size=thumb")
    assert thumb_res.status_code == 200
    assert thumb_res.headers["content-type"] == "image/webp"

    full_res = client.get(f"/api/documents/{img_id}/preview?size=full")
    assert full_res.status_code == 200
    assert full_res.headers["content-type"] == "image/png"

    dl_res = client.get(f"/api/documents/{docx_id}/download")
    assert dl_res.status_code == 200
    assert dl_res.headers["content-disposition"].startswith("attachment;")

    assert client.delete(f"/api/documents/{docx_id}").status_code == 404

    restore_res = client.post(f"/api/admin/chats/{chat_id}/restore")
    assert restore_res.status_code == 200, restore_res.text
    restored = restore_res.json()
    assert restored["deleted_at"] is None
    assert restored["document_count"] == 3

    restore_again_res = client.post(f"/api/admin/chats/{chat_id}/restore")
    assert restore_again_res.status_code == 200, restore_again_res.text
    assert restore_again_res.json()["document_count"] == 3

    # Regular user B (non-admin) is strictly isolated from all document endpoints.
    client.post("/api/auth/signout")
    _signup(client, "admin-inspect-other")
    assert client.get(f"/api/documents/{docx_id}").status_code == 404
    assert client.get(f"/api/documents/{docx_id}/images/img-1").status_code == 404
    assert client.get(f"/api/documents/{img_id}/preview?size=thumb").status_code == 404
    assert client.get(f"/api/documents/{img_id}/preview?size=full").status_code == 404
    assert client.get(f"/api/documents/{docx_id}/download").status_code == 404
    assert client.delete(f"/api/documents/{docx_id}").status_code == 404


def test_admin_sees_soft_deleted_document(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, _ = doc_client
    monkeypatch.setenv("UPLOAD_MAX_FILES_PER_CHAT", "1")
    get_settings.cache_clear()
    owner = _signup(client, "soft-del-owner")
    chat_id = client.post("/api/chats", json={}).json()["id"]
    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("secret.txt", b"keep me for admin", "text/plain")},
    )
    assert up.status_code == 201, up.text
    doc_id = up.json()["id"]
    assert up.json()["deleted_at"] is None
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Смотри", "document_ids": [doc_id]},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())

    assert client.delete(f"/api/documents/{doc_id}").status_code == 204
    owner_chat = client.get(f"/api/chats/{chat_id}").json()
    assert owner_chat["documents"] == []
    assert not owner_chat["messages"][0].get("attachments")
    rebind = client.post(
        "/api/chat",
        json={"chat_id": chat_id, "message": "Ещё раз", "document_ids": [doc_id]},
    )
    assert rebind.status_code == 404

    # A deleted document does not take a slot in the chat file limit.
    second = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("next.txt", b"next file", "text/plain")},
    )
    assert second.status_code == 201, second.text

    client.post("/api/auth/signout")
    admin = _signup(client, "soft-del-admin")
    _promote_admin(admin["email"])
    listed = client.get(f"/api/admin/users/{owner['id']}/chats").json()
    assert next(item for item in listed if item["id"] == chat_id)["document_count"] == 2
    detail = client.get(f"/api/admin/chats/{chat_id}").json()
    by_id = {doc["id"]: doc for doc in detail["documents"]}
    assert by_id[doc_id]["deleted_at"] is not None
    assert by_id[second.json()["id"]]["deleted_at"] is None
    assert detail["messages"][0]["attachments"][0]["deleted_at"] is not None
    assert "keep me for admin" in client.get(f"/api/documents/{doc_id}").json()["parsed_markdown"]
    assert client.get(f"/api/documents/{doc_id}/download").content == b"keep me for admin"


async def test_vision_selection_respects_doc_budget_and_reserves_room_for_text(
    tmp_path: Path,
) -> None:
    chat_id = uuid4()
    user_id = uuid4()
    storage = LocalDocumentStorage(tmp_path / "vision_budget")
    imgs: list[Document] = []
    for idx in range(4):
        doc_id = uuid4()
        llm_key = f"{chat_id}/{doc_id}/llm.jpg"
        storage.put(llm_key, b"\xff\xd8\xff\xe0fakejpeg")
        imgs.append(
            Document(
                id=doc_id,
                chat_id=chat_id,
                user_id=user_id,
                original_filename=f"shot_{idx}.png",
                ext=".png",
                mime_type="image/png",
                size_bytes=5000,
                sha256=f"{idx}" * 64,
                storage_key=f"{chat_id}/{doc_id}.png",
                status="ready",
                kind="image",
                parsed_markdown="",
                char_count=0,
                token_estimate=1000,
                warnings=[],
                images=[{"id": "llm", "storage_key": llm_key, "mime_type": "image/jpeg"}],
            )
        )

    # Pure selector: small budget (2400) fits 2 of 4 (2000 <= 2400) and always allows 1 priority image even if oversized.
    selected, omitted = select_vision_images(imgs, max_images=4, max_tokens=2400)
    assert [d.original_filename for d in selected] == ["shot_2.png", "shot_3.png"]
    assert [d.original_filename for d in omitted] == ["shot_0.png", "shot_1.png"]

    selected_single, omitted_single = select_vision_images(
        imgs, max_images=4, priority_document_ids=[imgs[0].id], max_tokens=500
    )
    assert [d.original_filename for d in selected_single] == ["shot_0.png"]
    assert len(omitted_single) == 3

    # With text docs present and doc_budget=2400, reserve min(1000, 2400//3)=800 -> image_budget=1600 -> only 1 image (1000 tokens).
    text_doc = Document(
        id=uuid4(),
        chat_id=chat_id,
        user_id=user_id,
        original_filename="notes.txt",
        ext=".txt",
        mime_type="text/plain; charset=utf-8",
        size_bytes=200,
        sha256="f" * 64,
        storage_key=f"{chat_id}/notes.txt",
        status="ready",
        kind="document",
        parsed_markdown="Some text",
        char_count=9,
        token_estimate=50,
        warnings=[],
        images=[],
    )
    async with AsyncSessionLocal() as db:
        with patch.object(db, "scalars") as mock_scalars:
            mock_scalars.return_value = [*imgs, text_doc]
            parts, total_tokens, overflow_note = await build_vision_context_parts(
                db,
                chat_id,
                storage,
                max_images=4,
                priority_document_ids=[imgs[0].id],
                max_tokens=2400,
            )
    assert len(parts) == 2
    assert total_tokens == 1000
    assert "shot_0.png (текущее сообщение)" in parts[0]["text"]
    assert "shot_1.png" in overflow_note
    assert "shot_2.png" in overflow_note
    assert "shot_3.png" in overflow_note


async def test_build_vision_context_parts_document_images_priority_budget_and_overflow(
    tmp_path: Path,
) -> None:
    chat_id = uuid4()
    user_id = uuid4()
    storage = LocalDocumentStorage(tmp_path / "doc_vision")

    def _put_jpeg(key: str) -> str:
        buf = io.BytesIO()
        Image.new("RGB", (120, 80), (40, 100, 200)).save(buf, format="JPEG")
        storage.put(key, buf.getvalue())
        return key

    # Standalone image (non-priority, oldest)
    old_img_id = uuid4()
    old_img_key = _put_jpeg(f"{chat_id}/{old_img_id}/llm.jpg")
    old_standalone = Document(
        id=old_img_id,
        chat_id=chat_id,
        user_id=user_id,
        original_filename="earlier.png",
        ext=".png",
        mime_type="image/png",
        size_bytes=1000,
        sha256="1" * 64,
        storage_key=f"{chat_id}/{old_img_id}.png",
        status="ready",
        kind="image",
        parsed_markdown="",
        char_count=0,
        token_estimate=300,
        warnings=[],
        images=[{"id": "llm", "storage_key": old_img_key, "mime_type": "image/jpeg"}],
    )

    # PPTX document (priority) with embedded image on slide 1, slide_render on slide 3, embedded on slide 4
    pptx_id = uuid4()
    pptx_emb1_key = _put_jpeg(f"{chat_id}/{pptx_id}/images/img-1.llm.jpg")
    pptx_ren3_key = _put_jpeg(f"{chat_id}/{pptx_id}/images/img-2.llm.jpg")
    pptx_emb4_key = _put_jpeg(f"{chat_id}/{pptx_id}/images/img-3.llm.jpg")
    pptx_doc = Document(
        id=pptx_id,
        chat_id=chat_id,
        user_id=user_id,
        original_filename="deck.pptx",
        ext=".pptx",
        mime_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size_bytes=4000,
        sha256="2" * 64,
        storage_key=f"{chat_id}/{pptx_id}.pptx",
        status="ready",
        kind="document",
        parsed_markdown="## Slide 1\n\nIntro",
        char_count=100,
        token_estimate=50,
        page_count=4,
        warnings=[],
        images=[
            {
                "id": "img-1",
                "filename": "logo.png",
                "mime_type": "image/png",
                "page": 1,
                "alt": "Diagram A",
                "role": "embedded",
                "storage_key": f"{chat_id}/{pptx_id}/images/img-1.png",
                "llm_storage_key": pptx_emb1_key,
                "llm_token_estimate": 400,
            },
            {
                "id": "img-2",
                "filename": "slide-3.png",
                "mime_type": "image/png",
                "page": 3,
                "alt": "Слайд 3 (визуал)",
                "role": "slide_render",
                "storage_key": f"{chat_id}/{pptx_id}/images/img-2.png",
                "llm_storage_key": pptx_ren3_key,
                "llm_token_estimate": 500,
            },
            {
                "id": "img-3",
                "filename": "photo.png",
                "mime_type": "image/png",
                "page": 4,
                "alt": "",
                "role": "embedded",
                "storage_key": f"{chat_id}/{pptx_id}/images/img-3.png",
                "llm_storage_key": pptx_emb4_key,
                "llm_token_estimate": 400,
            },
        ],
    )

    # PDF document (priority) with page_render on page 2 using fallback storage_key (no llm_storage_key)
    pdf_id = uuid4()
    pdf_orig_key = f"{chat_id}/{pdf_id}/images/img-1.png"
    storage.put(pdf_orig_key, _png_bytes((160, 120), (30, 140, 220)))
    pdf_doc = Document(
        id=pdf_id,
        chat_id=chat_id,
        user_id=user_id,
        original_filename="report.pdf",
        ext=".pdf",
        mime_type="application/pdf",
        size_bytes=3000,
        sha256="3" * 64,
        storage_key=f"{chat_id}/{pdf_id}.pdf",
        status="ready",
        kind="document",
        parsed_markdown="<!-- page:2 -->",
        char_count=20,
        token_estimate=20,
        page_count=2,
        warnings=[],
        images=[
            {
                "id": "img-1",
                "filename": "page-2.png",
                "mime_type": "image/png",
                "page": 2,
                "alt": "",
                "role": "page_render",
                "width": 160,
                "height": 120,
                "storage_key": pdf_orig_key,
            }
        ],
    )

    # 1. max_images=2 with priority=[pptx_id, pdf_id] -> picks slide_render (slide 3) and page_render (page 2)
    #    over embedded images and non-priority standalone image!
    async with AsyncSessionLocal() as db:
        with patch.object(db, "scalars") as mock_scalars:
            mock_scalars.return_value = [old_standalone, pptx_doc, pdf_doc]
            parts, total_tokens, overflow_note = await build_vision_context_parts(
                db,
                chat_id,
                storage,
                max_images=2,
                priority_document_ids=[pptx_id, pdf_id],
                max_tokens=10_000,
            )

    assert len(parts) == 4  # 2 images * (label + image_url)
    labels = [p["text"] for p in parts if p["type"] == "text"]
    assert labels == [
        "[Документ: deck.pptx, слайд 3 — Слайд 3 (визуал)]",
        "[Документ: report.pdf, стр. 2]",
    ]
    assert all(
        p["image_url"]["url"].startswith("data:image/jpeg;base64,")
        for p in parts
        if p["type"] == "image_url"
    )
    assert total_tokens == 500 + 256
    assert "earlier.png" in overflow_note
    assert "deck.pptx" in overflow_note
    assert "слайды 1, 4" in overflow_note

    # 2. Priority standalone image outranks priority document render, and max_tokens enforces budget.
    async with AsyncSessionLocal() as db:
        with patch.object(db, "scalars") as mock_scalars:
            mock_scalars.return_value = [old_standalone, pptx_doc]
            # doc_budget=1200 with text docs -> reserve 400 -> image_budget=800 -> fits 300 + 500 = 800
            parts_budget, tokens_budget, overflow_budget = await build_vision_context_parts(
                db,
                chat_id,
                storage,
                max_images=4,
                priority_document_ids=[old_img_id, pptx_id],
                max_tokens=1200,
            )
    labels_budget = [p["text"] for p in parts_budget if p["type"] == "text"]
    assert labels_budget == [
        "[Изображение: earlier.png (текущее сообщение)]",
        "[Документ: deck.pptx, слайд 3 — Слайд 3 (визуал)]",
    ]
    assert tokens_budget == 800
    assert "deck.pptx (слайды 1, 4)" in overflow_budget

    # 3. estimate_pre_turn_document_tokens includes document-image vision tokens.
    pre_turn = estimate_pre_turn_document_tokens([pptx_doc, pdf_doc], model_context_window=100_000)
    expected_text = pptx_doc.token_estimate + pdf_doc.token_estimate
    expected_vision = 400 + 500 + 400 + 256
    assert pre_turn == expected_text + expected_vision


async def test_structured_section_aware_truncation_preserves_boundaries() -> None:
    chat_id = uuid4()
    user_id = uuid4()
    slides_md = "\n\n---\n\n".join(
        [
            "## Slide 1: Overview\n\n| Metric | Value |\n| --- | --- |\n| ARR | 10M |\n| NRR | 120% |",
            "## Slide 2: Architecture\n\nKey components and services description for the core platform.",
            "## Slide 3: Roadmap\n\nQuarter by quarter delivery plan with milestones and staffing details.",
            "## Slide 4: Risks\n\nCompliance, latency, and vendor dependency mitigations across regions.",
        ]
    )
    pptx_doc = Document(
        id=uuid4(),
        chat_id=chat_id,
        user_id=user_id,
        original_filename="deck.pptx",
        ext=".pptx",
        mime_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size_bytes=2048,
        sha256="d" * 64,
        storage_key=f"{chat_id}/deck.pptx",
        status="ready",
        kind="document",
        parsed_markdown=slides_md,
        char_count=len(slides_md),
        token_estimate=estimate_document_tokens(slides_md),
        page_count=4,
        warnings=[],
        images=[],
    )

    async with AsyncSessionLocal() as db:
        with patch.object(db, "scalars") as mock_scalars:
            mock_scalars.return_value = [pptx_doc]
            text_block, est = await build_document_context_block(db, chat_id, max_tokens=180)

    assert 'type="pptx" slides="4"' in text_block
    assert 'truncated="true"' in text_block
    assert "## Slide 1: Overview" in text_block
    assert "| NRR | 120% |" in text_block  # Table on Slide 1 kept completely intact
    assert "## Slide 4: Risks" not in text_block
    assert "пропущены слайды:" in text_block
    assert 0 < est <= 190

    # Page markers and sheet markers also truncate cleanly at boundaries.
    pages_md = "\n\n".join(
        f"<!-- page:{n} -->\n\nPage {n} body paragraph with important facts number {n}."
        for n in range(1, 6)
    )
    pages_trunc = _truncate_structured_to_tokens(clean_markdown_for_llm(pages_md), 65)
    assert "[Страница 1]" in pages_trunc
    assert "[Страница 5]" not in pages_trunc
    assert "пропущены стр.:" in pages_trunc

    sheets_md = "\n\n".join(
        f"<!-- sheet: {name} -->\n\n| Metric | Value | Notes |\n| --- | --- | --- |\n| Revenue {name} | 123000 | Confirmed quarter total |"
        for name in ("Q1", "Q2", "Q3", "Q4")
    )
    sheets_trunc = _truncate_structured_to_tokens(clean_markdown_for_llm(sheets_md), 110)
    assert "[Лист: Q1]" in sheets_trunc
    assert "| Revenue Q1 | 123000 | Confirmed quarter total |" in sheets_trunc
    assert "[Лист: Q4]" not in sheets_trunc
    assert "пропущены листы:" in sheets_trunc

    # Raw HTML comment markers (before clean_markdown_for_llm) also truncate cleanly at boundaries.
    raw_pages_trunc = _truncate_structured_to_tokens(pages_md, 65)
    assert "<!-- page:1 -->" in raw_pages_trunc
    assert "<!-- page:5 -->" not in raw_pages_trunc
    assert "пропущены стр.:" in raw_pages_trunc

    # Fallback when a single huge section exceeds budget still trims and lists omitted sections.
    huge_first = "## Slide 1: Huge\n\n" + ("Очень длинный абзац текста. " * 120) + "\n\n---\n\n## Slide 2: End\n\nShort"
    fallback_trunc = _truncate_structured_to_tokens(huge_first, 80)
    assert "## Slide 1: Huge" in fallback_trunc
    assert "## Slide 2: End" not in fallback_trunc
    assert "пропущен слайд: 2" in fallback_trunc


def test_generation_validates_documents_before_inserting_user_message(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, _ = doc_client
    _signup(client, "doc-orphan-guard")
    chat = client.post("/api/chats", json={}).json()
    chat_id = chat["id"]
    missing_doc_id = str(uuid4())

    # Simulate a delete race right after the router-level pre-check passes.
    with patch("app.api.routers.chat.validate_and_bind_documents", return_value=[]):
        res = client.post(
            "/api/chat",
            json={"chat_id": chat_id, "message": "Привет", "document_ids": [missing_doc_id]},
        )

    assert res.status_code == 404
    assert "Документ не найден" in res.json()["detail"]
    detail = client.get(f"/api/chats/{chat_id}").json()
    assert detail["messages"] == []


def _make_sample_xlsx(rows: list[list[Any]] | None = None, *, sheet_title: str = "Продажи") -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_title
    for row in rows or [["Товар", "Сумма"], ["Яблоки", 150], ["Груши", 200]]:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _make_sample_xls(rows: list[list[Any]] | None = None, *, sheet_title: str = "Отчёт") -> bytes:
    wb = xlwt.Workbook()
    ws = wb.add_sheet(sheet_title)
    data_rows = rows or [["Отдел", "Бюджет"], ["Маркетинг", 500]]
    for r, row in enumerate(data_rows):
        for c, val in enumerate(row):
            ws.write(r, c, val)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_excel_upload_context_admin_and_limits(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, fake_graph, upload_dir = doc_client
    cfg = client.get("/api/config").json()
    assert ".xlsx" in cfg["upload_allowed_extensions"]
    assert ".xls" in cfg["upload_allowed_extensions"]

    user = _signup(client, "excel-owner")
    chat_id = client.post("/api/chats", json={}).json()["id"]

    # 1. Upload .xlsx and .xls
    xlsx_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={
            "file": (
                "продажи.xlsx",
                _make_sample_xlsx(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert xlsx_res.status_code == 201, xlsx_res.text
    xlsx_meta = xlsx_res.json()
    xlsx_id = xlsx_meta["id"]
    assert xlsx_meta["ext"] == ".xlsx"
    assert xlsx_meta["page_count"] == 1

    xls_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("бюджет.xls", _make_sample_xls(), "application/vnd.ms-excel")},
    )
    assert xls_res.status_code == 201, xls_res.text
    xls_id = xls_res.json()["id"]

    # 2. Detail preview contains sheet marker and GFM table
    xlsx_detail = client.get(f"/api/documents/{xlsx_id}")
    assert xlsx_detail.status_code == 200
    assert "<!-- sheet: Продажи -->" in xlsx_detail.json()["parsed_markdown"]
    assert "| Товар | Сумма |" in xlsx_detail.json()["parsed_markdown"]

    # 3. Chat turn injects XML with sheets="..." (not pages="...") and [Лист: ...]
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Суммируй таблицы", "document_ids": [xlsx_id, xls_id]},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())
    ctx = fake_graph.captured_contexts[-1]
    assert 'type="xlsx" sheets="1"' in ctx
    assert 'type="xls" sheets="1"' in ctx
    assert "[Лист: Продажи]" in ctx
    assert "[Лист: Отчёт]" in ctx

    # 4. Macro-enabled .xlsm rejected with 422 macro_blocked
    xlsm_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("macros.xlsm", b"PK\x03\x04fake", "application/octet-stream")},
    )
    assert xlsm_res.status_code == 422
    assert xlsm_res.json()["error_code"] == "macro_blocked"

    # 5. Oversized Excel (by env row limit) rejected with exact user message, 0 leftover rows/files
    monkeypatch.setenv("EXCEL_MAX_ROWS_PER_SHEET", "2")
    get_settings.cache_clear()
    before_count = _count_docs_in_db(chat_id)
    big_res = client.post(
        f"/api/chats/{chat_id}/documents",
        files={
            "file": (
                "big.xlsx",
                _make_sample_xlsx([["H"], ["1"], ["2"]]),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert big_res.status_code == 422
    assert big_res.json()["error_code"] == "excel_too_large"
    assert big_res.json()["detail"] == "Слишком большой файл, измените его или дайте другой."
    assert _count_docs_in_db(chat_id) == before_count
    assert not any(p.name.endswith(".xlsx") and p.stem not in {xlsx_id} for p in upload_dir.rglob("*.xlsx"))

    # 6. Admin detail exposes Excel documents and attachments
    client.post("/api/auth/signout")
    admin = _signup(client, "excel-admin")
    _promote_admin(admin["email"])
    client.post("/api/auth/signout")
    assert (
        client.post(
            "/api/auth/signin",
            json={"email": admin["email"], "password": "Password123"},
        ).status_code
        == 200
    )
    admin_detail = client.get(f"/api/admin/chats/{chat_id}")
    assert admin_detail.status_code == 200, admin_detail.text
    body = admin_detail.json()
    assert body["document_count"] == 2
    assert {d["id"] for d in body["documents"]} == {xlsx_id, xls_id}
    assert {d["id"] for d in body["messages"][0]["attachments"]} == {xlsx_id, xls_id}
    assert user["id"]


def test_retry_after_failed_generation_keeps_messages_and_attachments(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, fake_graph, _ = doc_client
    _signup(client, "retry-after-fail")
    chat_id = client.post("/api/chats", json={}).json()["id"]
    upload = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("notes.txt", "Важный факт: ответ 42.".encode("utf-8"), "text/plain")},
    )
    assert upload.status_code == 201, upload.text
    doc_id = upload.json()["id"]

    # First attempt fails before checkpointing.
    fake_graph.fail_before_checkpoint = True
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Первый запрос", "document_ids": [doc_id]},
    ) as resp:
        assert resp.status_code == 200
        body = "".join(resp.iter_text())
    assert '"type": "error"' in body

    after_fail = client.get(f"/api/chats/{chat_id}").json()
    assert after_fail["messages"] == []
    assert after_fail["documents"][0]["message_seq"] is None

    # Second attempt succeeds with clean seqs, full bot reply, and intact attachment binding.
    fake_graph.fail_before_checkpoint = False
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Повторный запрос", "document_ids": [doc_id]},
    ) as resp:
        assert resp.status_code == 200
        body = "".join(resp.iter_text())
    assert "echo:Повторный запрос" in body

    after_retry = client.get(f"/api/chats/{chat_id}").json()
    assert [(m["seq"], m["role"], m["text"]) for m in after_retry["messages"]] == [
        (0, "user", "Повторный запрос"),
        (1, "bot", "echo:Повторный запрос"),
    ]
    assert [a["id"] for a in after_retry["messages"][0]["attachments"]] == [doc_id]
    assert after_retry["documents"][0]["message_seq"] == 0


def test_persist_chat_artifact_cleans_up_on_cancelled_error(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
    tmp_path: Path,
) -> None:
    client, _, _ = doc_client
    user = _signup(client, "cancel-persist")
    chat_id = UUID(client.post("/api/chats", json={}).json()["id"])
    user_id = UUID(user["id"])

    storage = LocalDocumentStorage(tmp_path / "cancel_cleanup")
    doc_id = uuid4()
    doc_dir_prefix = f"{chat_id}/{doc_id}"
    main_key = f"{doc_dir_prefix}.png"
    thumb_key = f"{doc_dir_prefix}/thumb.webp"
    doc = Document(
        id=doc_id,
        chat_id=chat_id,
        user_id=user_id,
        message_seq=None,
        original_filename="photo.png",
        ext=".png",
        mime_type="image/png",
        size_bytes=8,
        sha256="a" * 64,
        storage_key=main_key,
        status="ready",
        kind="image",
        parsed_markdown="",
        char_count=0,
        token_estimate=100,
        warnings=[],
        images=[],
    )

    async def _run() -> None:
        async with AsyncSessionLocal() as db:
            with patch.object(db, "commit", side_effect=asyncio.CancelledError):
                with pytest.raises(asyncio.CancelledError):
                    await _persist_chat_artifact(
                        db,
                        chat_id=chat_id,
                        max_files=10,
                        storage=storage,
                        files_to_write=[(main_key, b"12345678"), (thumb_key, b"webp")],
                        rollback_prefix=doc_dir_prefix,
                        doc=doc,
                    )

    assert client.portal is not None
    client.portal.call(_run)

    leftover = [p for p in (tmp_path / "cancel_cleanup").rglob("*") if p.is_file()]
    assert leftover == []
    assert _count_docs_in_db(str(chat_id)) == 0


def test_allocate_budgets_reserves_asymmetric_min_needs() -> None:
    # Doc 0 has a large min_need (long filename XML overhead); Doc 1 has a small min_need.
    needs = [300, 300]
    min_needs = [120, 40]
    # Total budget = 201 => 1 separator + 200 usable tokens.
    alloc = _allocate_budgets(needs, min_needs, 201)
    assert alloc[0] >= min_needs[0]
    assert alloc[1] >= min_needs[1]
    assert alloc == [140, 60]
    assert sum(alloc) + 1 == 201


def test_delete_document_rechecks_archived_chat_under_lock(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, upload_dir = doc_client
    _signup(client, "del-race-owner")
    chat_id = client.post("/api/chats", json={}).json()["id"]
    upload = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("keep.txt", "Данные".encode("utf-8"), "text/plain")},
    )
    assert upload.status_code == 201
    doc_id = upload.json()["id"]

    # Simulate chat being soft-deleted between the initial lookup and acquiring the advisory lock.
    from app.services.documents.service import (
        get_user_document as real_get_user_document,
    )

    calls = 0

    async def _racy_get_user_document(
        db, user_id, document_id, include_markdown: bool = True
    ):
        nonlocal calls
        calls += 1
        doc = await real_get_user_document(
            db, user_id, document_id, include_markdown=include_markdown
        )
        if calls == 2:
            _set_chat_deleted_at(chat_id, datetime.now(timezone.utc))
            return await real_get_user_document(
                db, user_id, document_id, include_markdown=include_markdown
            )
        return doc

    with patch("app.api.routers.documents.get_user_document", side_effect=_racy_get_user_document):
        res = client.delete(f"/api/documents/{doc_id}")

    assert res.status_code == 404
    assert _count_docs_in_db(chat_id) == 1
    assert any(doc_id in str(p) for p in upload_dir.rglob("*.txt"))


def test_parallel_contextvar_isolation_across_concurrent_chats(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, _ = doc_client
    user = _signup(client, "parallel-ctx")
    chat_a = client.post("/api/chats", json={}).json()["id"]
    chat_b = client.post("/api/chats", json={}).json()["id"]

    doc_a = client.post(
        f"/api/chats/{chat_a}/documents",
        files={"file": ("a.txt", "UNIQUE_ALPHA_MARKER".encode("utf-8"), "text/plain")},
    )
    doc_b = client.post(
        f"/api/chats/{chat_b}/documents",
        files={"file": ("b.txt", "UNIQUE_BETA_MARKER".encode("utf-8"), "text/plain")},
    )
    assert doc_a.status_code == 201 and doc_b.status_code == 201

    doc_a_id = UUID(doc_a.json()["id"])
    doc_b_id = UUID(doc_b.json()["id"])
    user_id = UUID(user["id"])

    async def _run() -> dict[str, str]:
        barrier = asyncio.Event()
        entered = 0
        seen: dict[str, str] = {}

        class BarrierGraph:
            def __init__(self) -> None:
                self.threads: dict[str, list[Any]] = {}

            async def aget_state(self, config: dict[str, Any]) -> FakeSnapshot:
                return FakeSnapshot(self.threads.get(config["configurable"]["thread_id"], []))

            async def astream(
                self,
                payload: dict[str, Any],
                config: dict[str, Any],
                stream_mode: list[str] | None = None,
            ) -> AsyncIterator[tuple[str, Any]]:
                nonlocal entered
                tid = config["configurable"]["thread_id"]
                entered += 1
                if entered == 2:
                    barrier.set()
                await asyncio.wait_for(barrier.wait(), timeout=5.0)
                seen[tid] = active_document_context.get()
                user_text = payload["messages"][0]["content"]
                yield ("messages", (AIMessageChunk(content=f"ok:{user_text}"), {}))
                self.threads[tid] = [
                    HumanMessage(content=user_text),
                    AIMessage(content=f"ok:{user_text}"),
                ]
                yield ("values", {"messages": self.threads[tid]})

        from app.services.generation import GenerationHub

        hub = GenerationHub()
        graph = BarrierGraph()
        gen_a, gen_b = await asyncio.gather(
            hub.start(
                chat_id=UUID(chat_a),
                user_id=user_id,
                message="hi a",
                graph=graph,
                checkpointer=None,
                document_ids=[doc_a_id],
            ),
            hub.start(
                chat_id=UUID(chat_b),
                user_id=user_id,
                message="hi b",
                graph=graph,
                checkpointer=None,
                document_ids=[doc_b_id],
            ),
        )
        await asyncio.gather(gen_a.finished.wait(), gen_b.finished.wait())
        return seen

    assert client.portal is not None
    seen = client.portal.call(_run)

    assert "UNIQUE_ALPHA_MARKER" in seen[chat_a]
    assert "UNIQUE_BETA_MARKER" not in seen[chat_a]
    assert "UNIQUE_BETA_MARKER" in seen[chat_b]
    assert "UNIQUE_ALPHA_MARKER" not in seen[chat_b]


def test_generation_start_returns_409_and_404(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, _, _ = doc_client
    user = _signup(client, "start-status-codes")
    chat_id = UUID(client.post("/api/chats", json={}).json()["id"])
    user_id = UUID(user["id"])

    from app.services.generation import GenerationHub

    async def _run_409() -> None:
        gate = asyncio.Event()
        started = asyncio.Event()

        class BlockingGraph:
            async def aget_state(self, config: dict[str, Any]) -> FakeSnapshot:
                return FakeSnapshot([])

            async def astream(
                self,
                payload: dict[str, Any],
                config: dict[str, Any],
                stream_mode: list[str] | None = None,
            ) -> AsyncIterator[tuple[str, Any]]:
                started.set()
                await gate.wait()
                yield ("messages", (AIMessageChunk(content="done"), {}))

        hub = GenerationHub()
        graph = BlockingGraph()
        gen = None
        try:
            gen = await hub.start(
                chat_id=chat_id,
                user_id=user_id,
                message="first",
                graph=graph,
                checkpointer=None,
            )
            await asyncio.wait_for(started.wait(), timeout=5.0)
            with pytest.raises(GenerationStartError) as exc_409:
                await hub.start(
                    chat_id=chat_id,
                    user_id=user_id,
                    message="second",
                    graph=graph,
                    checkpointer=None,
                )
            assert exc_409.value.status_code == 409
            gate.set()
            await gen.finished.wait()
        finally:
            gate.set()
            if gen is not None and gen.task is not None and not gen.task.done():
                await asyncio.wait_for(asyncio.shield(gen.task), timeout=5.0)
            stop_all = getattr(hub, "stop_all", None)
            if stop_all is not None:
                await stop_all(timeout=5.0)

    assert client.portal is not None
    client.portal.call(_run_409)

    # Deleted chat yields 404 from GenerationHub.start
    _set_chat_deleted_at(str(chat_id), datetime.now(timezone.utc))

    async def _run_404() -> None:
        hub = GenerationHub()
        try:
            with pytest.raises(GenerationStartError) as exc_404:
                await hub.start(
                    chat_id=chat_id,
                    user_id=user_id,
                    message="after-delete",
                    graph=CapturingFakeGraph(),
                    checkpointer=None,
                )
            assert exc_404.value.status_code == 404
        finally:
            stop_all = getattr(hub, "stop_all", None)
            if stop_all is not None:
                await stop_all(timeout=5.0)

    client.portal.call(_run_404)


def _get_doc_images_from_db(doc_id: str) -> list[dict[str, Any]]:
    engine = _db_sync_engine()
    try:
        with engine.begin() as conn:
            row = conn.execute(
                text("SELECT images FROM documents WHERE id = :doc_id"),
                {"doc_id": UUID(doc_id)},
            ).scalar_one()
            return list(row or [])
    finally:
        engine.dispose()


def _make_sample_pptx_with_table_chart_and_image() -> bytes:
    from pptx import Presentation
    from pptx.chart.data import CategoryChartData
    from pptx.enum.chart import XL_CHART_TYPE
    from pptx.util import Inches

    prs = Presentation()
    # Slide 1: title + table + embedded PNG image
    slide1 = prs.slides.add_slide(prs.slide_layouts[5])
    slide1.shapes.title.text = "Quarterly Review"
    tbl_shape = slide1.shapes.add_table(2, 2, Inches(0.5), Inches(1.5), Inches(4.0), Inches(1.5))
    tbl = tbl_shape.table
    tbl.cell(0, 0).text = "Metric"
    tbl.cell(0, 1).text = "Value"
    tbl.cell(1, 0).text = "ARR"
    tbl.cell(1, 1).text = "12M"
    slide1.shapes.add_picture(io.BytesIO(_png_bytes((160, 120), (30, 144, 255))), Inches(5.0), Inches(1.5), width=Inches(2.0))

    # Slide 2: title + native bar chart + speaker notes
    slide2 = prs.slides.add_slide(prs.slide_layouts[5])
    slide2.shapes.title.text = "Revenue Chart"
    chart_data = CategoryChartData()
    chart_data.categories = ["Q1", "Q2"]
    chart_data.add_series("Sales", (100, 150))
    chart_shape = slide2.shapes.add_chart(
        XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(0.5), Inches(1.5), Inches(5.0), Inches(3.0), chart_data
    )
    chart_shape.chart.has_title = True
    chart_shape.chart.chart_title.text_frame.text = "Regional Sales"
    slide2.notes_slide.notes_text_frame.text = "Strong Q2 momentum."

    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def test_pptx_upload_markdown_llm_derivatives_and_multimodal_chat(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, fake_graph, upload_dir = doc_client
    cfg = client.get("/api/config").json()
    assert ".pptx" in cfg["upload_allowed_extensions"]

    _signup(client, "pptx-owner")
    chat_id = client.post("/api/chats", json={}).json()["id"]

    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={
            "file": (
                "deck.pptx",
                _make_sample_pptx_with_table_chart_and_image(),
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            )
        },
    )
    assert up.status_code == 201, up.text
    meta = up.json()
    pptx_id = meta["id"]
    assert meta["status"] == "ready"
    assert meta["ext"] == ".pptx"
    assert meta["page_count"] == 2
    assert meta["image_count"] == 1

    detail = client.get(f"/api/documents/{pptx_id}").json()
    md = detail["parsed_markdown"]
    assert "## Slide 1: Quarterly Review" in md
    assert "| Metric | Value |" in md
    assert "| ARR | 12M |" in md
    assert "## Slide 2: Revenue Chart" in md
    assert "Regional Sales" in md
    assert "150" in md
    assert "Strong Q2 momentum." in md
    assert f"/api/documents/{pptx_id}/images/img-1" in md

    db_images = _get_doc_images_from_db(pptx_id)
    assert len(db_images) == 1
    assert db_images[0]["role"] == "embedded"
    assert db_images[0]["llm_storage_key"].endswith("/images/img-1.llm.jpg")
    assert db_images[0]["llm_token_estimate"] >= 256
    assert (upload_dir / db_images[0]["llm_storage_key"]).is_file()

    # Pre-turn context_tokens includes BOTH markdown tokens and cached document image tokens.
    chat_before = client.get(f"/api/chats/{chat_id}").json()
    assert chat_before["context_tokens"] == meta["token_estimate"] + db_images[0]["llm_token_estimate"]

    # Chat turn sends slides="..." XML and includes extracted document image in vision parts.
    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Разбери презентацию", "document_ids": [pptx_id]},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())

    ctx = fake_graph.captured_contexts[-1]
    assert '<document name="deck.pptx" type="pptx" slides="2"' in ctx
    assert "Regional Sales" in ctx
    vision_parts = fake_graph.captured_vision_parts[-1]
    assert len(vision_parts) == 2
    assert vision_parts[0]["type"] == "text"
    assert vision_parts[0]["text"].startswith("[Документ: deck.pptx, слайд 1")
    assert vision_parts[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")

    # Deleting PPTX removes original file, extracted image, and cached .llm.jpg derivative.
    assert client.delete(f"/api/documents/{pptx_id}").status_code == 204
    assert (upload_dir / db_images[0]["llm_storage_key"]).exists()
    assert _purge_deleted_doc(pptx_id, upload_dir) >= 1
    assert not (upload_dir / db_images[0]["llm_storage_key"]).exists()
    assert not (upload_dir / chat_id / pptx_id).exists()


def test_scanned_pdf_upload_ready_with_vision_render(
    doc_client: tuple[TestClient, CapturingFakeGraph, Path],
) -> None:
    client, fake_graph, upload_dir = doc_client
    _signup(client, "scanned-pdf-owner")
    chat_id = client.post("/api/chats", json={}).json()["id"]

    up = client.post(
        f"/api/chats/{chat_id}/documents",
        files={"file": ("scan.pdf", _make_scanned_pdf(), "application/pdf")},
    )
    assert up.status_code == 201, up.text
    meta = up.json()
    scan_id = meta["id"]
    assert meta["status"] == "ready"
    assert meta["image_count"] == 1
    assert any(w["code"] == "scanned_pdf_vision" for w in meta["warnings"])

    db_images = _get_doc_images_from_db(scan_id)
    assert len(db_images) == 1
    assert db_images[0]["role"] == "page_render"
    assert db_images[0]["page"] == 1
    assert db_images[0]["llm_storage_key"].endswith(".llm.jpg")
    assert (upload_dir / db_images[0]["llm_storage_key"]).is_file()

    with client.stream(
        "POST",
        "/api/chat",
        json={"chat_id": chat_id, "message": "Прочитай скан", "document_ids": [scan_id]},
    ) as resp:
        assert resp.status_code == 200
        "".join(resp.iter_text())

    vision_parts = fake_graph.captured_vision_parts[-1]
    assert len(vision_parts) == 2
    assert vision_parts[0]["type"] == "text"
    assert vision_parts[0]["text"] == "[Документ: scan.pdf, стр. 1 — Страница 1 (скан)]"
    assert vision_parts[1]["image_url"]["url"].startswith("data:image/jpeg;base64,")


def test_truncate_structured_respects_budget_and_is_linear() -> None:
    import time

    sections = [
        f"<!-- page:{i} -->\nParagraph content for page {i} with some sample words."
        for i in range(1, 2001)
    ]
    huge_doc = "\n\n".join(sections)

    t0 = time.perf_counter()
    truncated = _truncate_structured_to_tokens(huge_doc, 400)
    elapsed = time.perf_counter() - t0

    assert truncated
    assert estimate_document_tokens(truncated) <= 400
    assert elapsed < 1.0

    # Long sheet omission note must NEVER push output over max_tokens
    sheets = [
        f"<!-- sheet:VeryLongFinancialQuarterlyReportSheetName_{i:03d} -->\n| A | B |\n|---|---|\n| 1 | 2 |"
        for i in range(1, 30)
    ]
    sheet_doc = "\n\n".join(sheets)
    for budget in (15, 30, 60, 120):
        out = _truncate_structured_to_tokens(sheet_doc, budget)
        assert estimate_document_tokens(out) <= budget


async def test_vision_context_scanned_pdf_gets_full_image_budget() -> None:
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    scanned_pdf = SimpleNamespace(
        id=uuid4(),
        kind="document",
        ext=".pdf",
        original_filename="scan.pdf",
        token_estimate=0,
        images=[
            {
                "id": "img-1",
                "role": "page_render",
                "storage_key": "k1",
                "llm_storage_key": "k1.llm.jpg",
                "llm_token_estimate": 500,
                "page": 1,
                "alt": "Page 1",
            },
            {
                "id": "img-2",
                "role": "page_render",
                "storage_key": "k2",
                "llm_storage_key": "k2.llm.jpg",
                "llm_token_estimate": 500,
                "page": 2,
                "alt": "Page 2",
            },
        ],
    )
    scalars_mock = MagicMock()
    scalars_mock.__iter__.return_value = iter([scanned_pdf])
    db = MagicMock()
    db.scalars = AsyncMock(return_value=scalars_mock)
    storage = MagicMock()
    storage.get.return_value = b"\xff\xd8\xff\xe0fakejpeg"

    parts, total_tokens, _overflow = await build_vision_context_parts(
        db,
        uuid4(),
        storage,
        max_images=4,
        max_tokens=1000,
    )
    assert total_tokens == 1000
    assert len([p for p in parts if p["type"] == "image_url"]) == 2


async def test_get_user_and_accessible_document_defer_markdown() -> None:
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.services.documents.service import (
        get_accessible_document,
        get_user_document,
    )

    captured_stmts: list[object] = []

    async def fake_scalar(stmt: object) -> None:
        captured_stmts.append(stmt)
        return None

    db = MagicMock()
    db.scalar = AsyncMock(side_effect=fake_scalar)
    user = SimpleNamespace(id=uuid4(), role="user")
    admin = SimpleNamespace(id=uuid4(), role="admin")
    doc_id = uuid4()

    await get_user_document(db, user.id, doc_id, include_markdown=False)
    await get_accessible_document(db, admin, doc_id, include_markdown=False)
    assert len(captured_stmts) == 2
    for stmt in captured_stmts:
        assert stmt._with_options  # defer(Document.parsed_markdown) attached
