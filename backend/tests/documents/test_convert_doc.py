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
from app.services.documents.convert_doc import convert_doc_to_docx_bytes, find_soffice
from app.services.documents.types import (
    DocumentCorruptError,
    DocumentTimeoutError,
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
