"""Async LibreOffice (.doc / RTF -> .docx) converter with process-group cleanup."""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import signal
import subprocess
import tempfile
import uuid
import weakref
from pathlib import Path

from .docx import DocxExtractor
from .types import (
    DocumentCorruptError,
    DocumentTimeoutError,
    DocumentTooLargeError,
    LibreOfficeNotFoundError,
    ParsedDocument,
    ParseLimits,
)

_SOFFICE_PATHS = (
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    "/opt/homebrew/bin/soffice",
    "/usr/local/bin/soffice",
    "/usr/bin/soffice",
    "/usr/lib/libreoffice/program/soffice",
)

# Per-event-loop semaphores keyed by WeakKeyDictionary so multi-loop pytest runs stay isolated.
_LOOP_SEMAPHORES: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, tuple[int, asyncio.Semaphore]
] = weakref.WeakKeyDictionary()


def _get_semaphore(concurrency: int) -> asyncio.Semaphore:
    limit = max(concurrency, 1)
    loop = asyncio.get_running_loop()
    entry = _LOOP_SEMAPHORES.get(loop)
    if entry is None or entry[0] != limit:
        sem = asyncio.Semaphore(limit)
        _LOOP_SEMAPHORES[loop] = (limit, sem)
        return sem
    return entry[1]


def _windows_paths() -> list[str]:
    roots: list[str] = []
    for var in ("PROGRAMFILES", "PROGRAMW6432", "PROGRAMFILES(X86)"):
        root = os.environ.get(var)
        if root and root not in roots:
            roots.append(root)
    for default in (r"C:\Program Files", r"C:\Program Files (x86)"):
        if os.name == "nt" and default not in roots:
            roots.append(default)
    return [str(Path(r) / "LibreOffice" / "program" / "soffice.exe") for r in roots]


def _runnable(path: str) -> bool:
    return Path(path).is_file() and (path.lower().endswith(".exe") or os.access(path, os.X_OK))


def find_soffice() -> str | None:
    """Locate soffice binary: env override -> PATH -> Windows Program Files -> macOS/Linux."""
    for var in ("LIBREOFFICE_PATH", "SOFFICE"):
        override = os.environ.get(var)
        if override and _runnable(override):
            return override
    found = shutil.which("soffice.exe") or shutil.which("soffice") or shutil.which("libreoffice")
    if found:
        return found
    return next((p for p in (*_windows_paths(), *_SOFFICE_PATHS) if _runnable(p)), None)


def _kill_process_tree(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            proc.kill()
        except ProcessLookupError:
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def _read_converted_docx(path: Path, max_bytes: int, filename: str) -> bytes:
    """Enforce output size limit before reading converted DOCX bytes into memory."""
    size = path.stat().st_size
    if size > max_bytes:
        raise DocumentTooLargeError(
            f"Converted DOCX for '{filename}' ({size} bytes) exceeds limit ({max_bytes} bytes)."
        )
    return path.read_bytes()


async def convert_doc_to_docx_bytes(
    data: bytes, *, filename: str, limits: ParseLimits
) -> bytes:
    """Convert .doc (OLE2 or RTF) bytes to .docx bytes via headless LibreOffice."""
    soffice = find_soffice()
    if soffice is None:
        raise LibreOfficeNotFoundError(
            "LibreOffice (soffice) is required to convert .doc files and is not installed."
        )

    sem = _get_semaphore(limits.libreoffice_concurrency)
    async with sem:
        with tempfile.TemporaryDirectory(prefix="doc-convert-") as tmp_str:
            tmp_dir = Path(tmp_str)
            ext = ".rtf" if data[:64].lstrip()[:5].lower() == b"{\\rtf" else ".doc"
            stem = uuid.uuid4().hex
            src = tmp_dir / f"{stem}{ext}"
            await asyncio.to_thread(src.write_bytes, data)

            profile = (tmp_dir / ".lo-profile").resolve()
            cmd = [
                soffice,
                f"-env:UserInstallation={profile.as_uri()}",
                "--headless",
                "--nologo",
                "--nolockcheck",
                "--nodefault",
                "--nofirststartwizard",
                "--convert-to",
                "docx",
                "--outdir",
                str(tmp_dir),
                str(src),
            ]
            env = {**os.environ, "HOME": str(tmp_dir)}
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
                start_new_session=(os.name != "nt"),
            )
            try:
                stdout, stderr = await asyncio.wait_for(
                    proc.communicate(), timeout=limits.parse_timeout_s
                )
            except (TimeoutError, asyncio.TimeoutError) as exc:
                _kill_process_tree(proc)
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(proc.wait(), timeout=2.0)
                raise DocumentTimeoutError(
                    f"LibreOffice conversion timed out for '{filename}'."
                ) from exc
            except asyncio.CancelledError:
                _kill_process_tree(proc)
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(proc.wait(), timeout=2.0)
                raise

            expected = tmp_dir / f"{stem}.docx"
            if proc.returncode != 0 or not expected.is_file():
                detail = (
                    (stderr or b"").decode("utf-8", "replace").strip()
                    or (stdout or b"").decode("utf-8", "replace").strip()
                    or f"exit code {proc.returncode}"
                )
                raise DocumentCorruptError(
                    f"Failed to convert '{filename}' via LibreOffice: {detail}"
                )
            return await asyncio.to_thread(
                _read_converted_docx, expected, limits.max_file_bytes * 2, filename
            )


class DocExtractor:
    def __init__(self) -> None:
        self._docx = DocxExtractor()

    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        docx_bytes = await convert_doc_to_docx_bytes(data, filename=filename, limits=limits)
        parsed = await self._docx.extract(docx_bytes, filename=f"{filename}.docx", limits=limits)
        metadata = {**parsed.metadata, "converted_from": "doc"}
        return ParsedDocument(
            format="doc",
            markdown=parsed.markdown,
            pages=parsed.pages,
            page_count=parsed.page_count,
            char_count=parsed.char_count,
            warnings=parsed.warnings,
            images=parsed.images,
            metadata=metadata,
        )
