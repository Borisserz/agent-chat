"""Async LibreOffice converter (.doc/.rtf -> .docx, .pptx -> .pdf) with process-group cleanup."""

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

# Per-event-loop semaphores keyed by (loop, concurrency) so active semaphores are never overwritten.
_LOOP_SEMAPHORES: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[int, asyncio.Semaphore]
] = weakref.WeakKeyDictionary()

_ENV_ALLOWLIST = ("PATH", "LANG", "LC_ALL", "SYSTEMROOT", "TEMP", "TMP")
_REGISTRY_MODS_XCU = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<oor:items xmlns:oor="http://openoffice.org/2001/registry" '
    'xmlns:xs="http://www.w3.org/2001/XMLSchema" '
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n'
    '  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
    '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>\n'
    '  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
    '<prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>\n'
    '  <item oor:path="/org.openoffice.Office.Calc/Content/Update">'
    '<prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item>\n'
    '  <item oor:path="/org.openoffice.Office.Writer/Content/Update">'
    '<prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item>\n'
    '  <item oor:path="/org.openoffice.Office.Writer/Content/Update">'
    '<prop oor:name="LinkUpdateMode" oor:op="fuse"><value>0</value></prop></item>\n'
    '</oor:items>\n'
)


def _get_semaphore(concurrency: int) -> asyncio.Semaphore:
    limit = max(concurrency, 1)
    loop = asyncio.get_running_loop()
    per_loop = _LOOP_SEMAPHORES.setdefault(loop, {})
    sem = per_loop.get(limit)
    if sem is None:
        sem = asyncio.Semaphore(limit)
        per_loop[limit] = sem
    return sem


def _minimal_env(tmp_dir: Path) -> dict[str, str]:
    env = {key: os.environ[key] for key in _ENV_ALLOWLIST if key in os.environ}
    env["HOME"] = str(tmp_dir)
    env["TMPDIR"] = str(tmp_dir)
    env["XDG_CONFIG_HOME"] = str(tmp_dir / ".config")
    env["XDG_CACHE_HOME"] = str(tmp_dir / ".cache")
    return env


def _prepare_workdir(data: bytes, src_ext: str, target_fmt: str) -> tuple[str, Path, Path, Path]:
    tmp_str = tempfile.mkdtemp(prefix="doc-convert-")
    tmp_dir = Path(tmp_str)
    stem = uuid.uuid4().hex
    ext = src_ext if src_ext.startswith(".") else f".{src_ext}"
    out_ext = target_fmt.lstrip(".").lower()
    src = tmp_dir / f"{stem}{ext}"
    src.write_bytes(data)
    profile = (tmp_dir / ".lo-profile").resolve()
    user_dir = profile / "user"
    user_dir.mkdir(parents=True, exist_ok=True)
    (user_dir / "registrymodifications.xcu").write_text(_REGISTRY_MODS_XCU, encoding="utf-8")
    return tmp_str, src, profile, tmp_dir / f"{stem}.{out_ext}"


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
        except OSError:
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass


async def _terminate_and_wait(proc: asyncio.subprocess.Process) -> None:
    await asyncio.to_thread(_kill_process_tree, proc)
    with contextlib.suppress(Exception):
        await asyncio.wait_for(proc.wait(), timeout=2.0)


def _read_converted_output(
    path: Path, max_bytes: int, filename: str, target_fmt: str
) -> bytes:
    """Enforce output size limit before reading converted output bytes into memory."""
    size = path.stat().st_size
    if size > max_bytes:
        raise DocumentTooLargeError(
            f"Converted {target_fmt.upper()} for '{filename}' ({size} bytes) "
            f"exceeds limit ({max_bytes} bytes)."
        )
    return path.read_bytes()


async def convert_via_libreoffice(
    data: bytes,
    *,
    src_ext: str,
    target_fmt: str,
    filename: str,
    limits: ParseLimits,
) -> bytes:
    """Convert document bytes via headless LibreOffice with sandboxed profile and cleanup."""
    ext = src_ext if src_ext.startswith(".") else f".{src_ext}"
    fmt = target_fmt.lstrip(".").lower()
    soffice = await asyncio.to_thread(find_soffice)
    if soffice is None:
        raise LibreOfficeNotFoundError(
            f"LibreOffice (soffice) is required to convert {ext} files to {fmt} and is not installed."
        )

    sem = _get_semaphore(limits.libreoffice_concurrency)
    async with sem:
        tmp_str, src, profile, expected = await asyncio.to_thread(
            _prepare_workdir, data, ext, fmt
        )
        try:
            tmp_dir = Path(tmp_str)
            cmd = [
                soffice,
                f"-env:UserInstallation={profile.as_uri()}",
                "--headless",
                "--norestore",
                "--nologo",
                "--nolockcheck",
                "--nodefault",
                "--nofirststartwizard",
                "--convert-to",
                fmt,
                "--outdir",
                str(tmp_dir),
                str(src),
            ]
            env = _minimal_env(tmp_dir)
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
                await _terminate_and_wait(proc)
                raise DocumentTimeoutError(
                    f"LibreOffice conversion timed out for '{filename}'."
                ) from exc
            except asyncio.CancelledError:
                await _terminate_and_wait(proc)
                raise

            exists = await asyncio.to_thread(expected.is_file)
            if proc.returncode != 0 or not exists:
                detail = (
                    (stderr or b"").decode("utf-8", "replace").strip()
                    or (stdout or b"").decode("utf-8", "replace").strip()
                    or f"exit code {proc.returncode}"
                )
                raise DocumentCorruptError(
                    f"Failed to convert '{filename}' via LibreOffice: {detail}"
                )
            return await asyncio.to_thread(
                _read_converted_output, expected, limits.max_file_bytes * 2, filename, fmt
            )
        finally:
            await asyncio.to_thread(shutil.rmtree, tmp_str, True)


async def convert_doc_to_docx_bytes(
    data: bytes, *, filename: str, limits: ParseLimits
) -> bytes:
    """Convert .doc (OLE2 or RTF) bytes to .docx bytes via headless LibreOffice."""
    ext = ".rtf" if data[:64].lstrip()[:5].lower() == b"{\\rtf" else ".doc"
    return await convert_via_libreoffice(
        data, src_ext=ext, target_fmt="docx", filename=filename, limits=limits
    )


async def convert_pptx_to_pdf_bytes(
    data: bytes, *, filename: str, limits: ParseLimits
) -> bytes:
    """Convert .pptx bytes to .pdf bytes via headless LibreOffice."""
    return await convert_via_libreoffice(
        data, src_ext=".pptx", target_fmt="pdf", filename=filename, limits=limits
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
