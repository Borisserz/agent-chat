"""Tests for async LibreOffice .doc conversion, cleanup, and optional live smoke test."""

from __future__ import annotations

import asyncio
import io
import signal
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import docx
import pytest

from app.services.documents import parse_document
from app.services.documents.convert_doc import (
    convert_doc_to_docx_bytes,
    convert_pptx_to_pdf_bytes,
    convert_via_libreoffice,
    find_soffice,
)
from app.services.documents.types import (
    DocumentCorruptError,
    DocumentTimeoutError,
    DocumentTooLargeError,
    LibreOfficeNotFoundError,
    ParseLimits,
)

_OLE2_DOC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 64


def _make_docx_bytes(text: str) -> bytes:
    d = docx.Document()
    d.add_paragraph(text)
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


async def test_convert_doc_missing_soffice() -> None:
    with patch("app.services.documents.convert_doc.find_soffice", return_value=None):
        with pytest.raises(LibreOfficeNotFoundError) as exc_info:
            await parse_document(_OLE2_DOC, "legacy.doc")
        assert exc_info.value.http_status == 503
        assert exc_info.value.code == "converter_unavailable"


async def test_convert_doc_mocked_success() -> None:
    produced = _make_docx_bytes("Converted legacy DOC text.")

    async def fake_exec(*cmd: str, **kwargs: object) -> MagicMock:
        outdir = Path(cmd[cmd.index("--outdir") + 1])
        src = Path(cmd[-1])
        (outdir / f"{src.stem}.docx").write_bytes(produced)
        proc = MagicMock()
        proc.returncode = 0
        proc.pid = 99999
        proc.communicate = AsyncMock(return_value=(b"", b""))
        return proc

    with (
        patch("app.services.documents.convert_doc.find_soffice", return_value="/usr/bin/soffice"),
        patch("app.services.documents.convert_doc.asyncio.create_subprocess_exec", side_effect=fake_exec),
    ):
        doc = await parse_document(_OLE2_DOC, "report.doc")
    assert doc.format == "doc"
    assert "Converted legacy DOC text." in doc.markdown
    assert doc.metadata.get("converted_from") == "doc"


async def test_convert_doc_timeout_kills_process_group() -> None:
    killed = asyncio.Event()

    async def slow_communicate() -> tuple[bytes, bytes]:
        await killed.wait()
        return b"", b""

    proc = MagicMock()
    proc.returncode = None
    proc.pid = 424242
    proc.communicate = AsyncMock(side_effect=slow_communicate)
    proc.wait = AsyncMock(side_effect=killed.wait)

    kill_calls: list[tuple[int, int]] = []

    def fake_killpg(pid: int, sig: int) -> None:
        kill_calls.append((pid, sig))
        killed.set()
        raise ProcessLookupError()

    with (
        patch("app.services.documents.convert_doc.find_soffice", return_value="/usr/bin/soffice"),
        patch("app.services.documents.convert_doc.asyncio.create_subprocess_exec", AsyncMock(return_value=proc)),
        patch("app.services.documents.convert_doc.os.killpg", side_effect=fake_killpg),
        patch("app.services.documents.convert_doc.os.name", "posix"),
    ):
        with pytest.raises(DocumentTimeoutError) as exc_info:
            await convert_doc_to_docx_bytes(
                _OLE2_DOC, filename="slow.doc", limits=ParseLimits(parse_timeout_s=0.05)
            )
        assert exc_info.value.http_status == 504
    assert kill_calls == [(424242, signal.SIGKILL)]
    proc.wait.assert_awaited_once()
    assert proc.communicate.await_count == 1


async def test_convert_doc_nonzero_exit_raises_corrupt() -> None:
    proc = MagicMock()
    proc.returncode = 1
    proc.pid = 12345
    proc.communicate = AsyncMock(return_value=(b"", b"conversion failed"))

    with (
        patch("app.services.documents.convert_doc.find_soffice", return_value="/usr/bin/soffice"),
        patch("app.services.documents.convert_doc.asyncio.create_subprocess_exec", AsyncMock(return_value=proc)),
    ):
        with pytest.raises(DocumentCorruptError) as exc_info:
            await convert_doc_to_docx_bytes(_OLE2_DOC, filename="bad.doc", limits=ParseLimits())
        assert "conversion failed" in exc_info.value.message


@pytest.mark.skipif(find_soffice() is None, reason="LibreOffice soffice not installed")
async def test_convert_rtf_as_doc_live_soffice() -> None:
    rtf = rb"{\rtf1\ansi\deff0 Hello live LibreOffice conversion test.}"
    doc = await parse_document(rtf, "live.doc", limits=ParseLimits(parse_timeout_s=30.0))
    assert doc.format == "doc"
    assert "Hello live LibreOffice conversion test." in doc.markdown


async def test_convert_doc_minimal_env_norestore_xcu_and_semaphore(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services.documents.convert_doc import _get_semaphore

    monkeypatch.setenv("SUPER_SECRET_API_KEY", "sk-never-leak")
    captured: dict[str, object] = {}

    async def fake_exec(*cmd: str, **kwargs: object) -> MagicMock:
        captured["cmd"] = cmd
        captured["env"] = kwargs["env"]
        user_inst = next(a for a in cmd if a.startswith("-env:UserInstallation="))
        profile_path = Path(user_inst.removeprefix("-env:UserInstallation=file://"))
        xcu = profile_path / "user" / "registrymodifications.xcu"
        captured["xcu"] = xcu.read_text(encoding="utf-8") if xcu.is_file() else ""
        outdir = Path(cmd[cmd.index("--outdir") + 1])
        src = Path(cmd[-1])
        (outdir / f"{src.stem}.docx").write_bytes(_make_docx_bytes("ok"))
        proc = MagicMock()
        proc.returncode = 0
        proc.pid = 111
        proc.communicate = AsyncMock(return_value=(b"", b""))
        return proc

    with (
        patch("app.services.documents.convert_doc.find_soffice", return_value="/usr/bin/soffice"),
        patch("app.services.documents.convert_doc.asyncio.create_subprocess_exec", side_effect=fake_exec),
    ):
        await convert_doc_to_docx_bytes(_OLE2_DOC, filename="sec.doc", limits=ParseLimits())

    assert "SUPER_SECRET_API_KEY" not in captured["env"]
    assert "--norestore" in captured["cmd"]
    assert 'MacroSecurityLevel' in captured["xcu"] and '>3<' in captured["xcu"]
    assert 'BlockUntrustedRefererLinks' in captured["xcu"] and '>true<' in captured["xcu"]
    assert 'LinkUpdateMode' in captured["xcu"] and '>0<' in captured["xcu"]
    assert 'oor:name="Link" oor:op="fuse"><value>0</value>' in captured["xcu"]

    # Windows env vars are preserved when present
    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    monkeypatch.setenv("TEMP", r"C:\Temp")
    monkeypatch.setenv("TMP", r"C:\Tmp")
    from app.services.documents.convert_doc import _minimal_env

    win_env = _minimal_env(Path("/tmp/x"))
    assert win_env["SYSTEMROOT"] == r"C:\Windows"
    assert win_env["TEMP"] == r"C:\Temp"
    assert win_env["TMP"] == r"C:\Tmp"

    sem_a = _get_semaphore(2)
    sem_b = _get_semaphore(4)
    assert sem_a is not sem_b
    assert _get_semaphore(2) is sem_a


async def test_convert_doc_kill_catches_oserror() -> None:
    killed = asyncio.Event()
    async def slow_communicate() -> tuple[bytes, bytes]:
        await killed.wait()
        return b"", b""

    proc = MagicMock()
    proc.returncode = None
    proc.pid = 555
    proc.communicate = AsyncMock(side_effect=slow_communicate)
    proc.wait = AsyncMock(return_value=0)

    def raise_perm(pid: int, sig: int) -> None:
        killed.set()
        raise PermissionError("not permitted")

    with (
        patch("app.services.documents.convert_doc.find_soffice", return_value="/usr/bin/soffice"),
        patch("app.services.documents.convert_doc.asyncio.create_subprocess_exec", AsyncMock(return_value=proc)),
        patch("app.services.documents.convert_doc.os.killpg", side_effect=raise_perm),
        patch("app.services.documents.convert_doc.os.name", "posix"),
    ):
        with pytest.raises(DocumentTimeoutError):
            await convert_doc_to_docx_bytes(
                _OLE2_DOC, filename="perm.doc", limits=ParseLimits(parse_timeout_s=0.05)
            )
    proc.wait.assert_awaited_once()


async def test_convert_pptx_to_pdf_mocked_success() -> None:
    captured: dict[str, object] = {}
    pdf_bytes = b"%PDF-1.7\n%fake-pdf\n"

    async def fake_exec(*cmd: str, **kwargs: object) -> MagicMock:
        captured["cmd"] = cmd
        outdir = Path(cmd[cmd.index("--outdir") + 1])
        src = Path(cmd[-1])
        assert src.suffix == ".pptx"
        (outdir / f"{src.stem}.pdf").write_bytes(pdf_bytes)
        proc = MagicMock()
        proc.returncode = 0
        proc.pid = 777
        proc.communicate = AsyncMock(return_value=(b"", b""))
        return proc

    with (
        patch("app.services.documents.convert_doc.find_soffice", return_value="/usr/bin/soffice"),
        patch("app.services.documents.convert_doc.asyncio.create_subprocess_exec", side_effect=fake_exec),
    ):
        out = await convert_pptx_to_pdf_bytes(b"PK\x03\x04pptx", filename="deck.pptx", limits=ParseLimits())

    assert out == pdf_bytes
    cmd = captured["cmd"]
    assert cmd[cmd.index("--convert-to") + 1] == "pdf"


async def test_convert_pptx_to_pdf_missing_soffice_and_size_cap() -> None:
    with patch("app.services.documents.convert_doc.find_soffice", return_value=None):
        with pytest.raises(LibreOfficeNotFoundError) as exc_info:
            await convert_pptx_to_pdf_bytes(b"PK\x03\x04pptx", filename="deck.pptx", limits=ParseLimits())
        assert exc_info.value.http_status == 503
        assert exc_info.value.code == "converter_unavailable"

    async def fake_exec_big(*cmd: str, **kwargs: object) -> MagicMock:
        outdir = Path(cmd[cmd.index("--outdir") + 1])
        src = Path(cmd[-1])
        (outdir / f"{src.stem}.pdf").write_bytes(b"%PDF-1.7\n" + b"x" * 200)
        proc = MagicMock()
        proc.returncode = 0
        proc.pid = 888
        proc.communicate = AsyncMock(return_value=(b"", b""))
        return proc

    with (
        patch("app.services.documents.convert_doc.find_soffice", return_value="/usr/bin/soffice"),
        patch("app.services.documents.convert_doc.asyncio.create_subprocess_exec", side_effect=fake_exec_big),
    ):
        with pytest.raises(DocumentTooLargeError) as exc_info:
            await convert_via_libreoffice(
                b"PK\x03\x04pptx",
                src_ext="pptx",
                target_fmt="pdf",
                filename="huge.pptx",
                limits=ParseLimits(max_file_bytes=50),
            )
        assert exc_info.value.http_status == 413


@pytest.mark.skipif(find_soffice() is None, reason="LibreOffice soffice not installed")
async def test_convert_pptx_to_pdf_live_soffice() -> None:
    from pptx import Presentation

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[0])
    if slide.shapes.title is not None:
        slide.shapes.title.text = "Live PPTX Conversion"
    buf = io.BytesIO()
    prs.save(buf)

    pdf_bytes = await convert_pptx_to_pdf_bytes(
        buf.getvalue(), filename="live.pptx", limits=ParseLimits(parse_timeout_s=30.0)
    )
    assert pdf_bytes.startswith(b"%PDF-")
