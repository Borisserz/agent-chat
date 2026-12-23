"""Abstract and local filesystem storage for uploaded documents and extracted images."""

from __future__ import annotations

import os
import shutil
import tempfile
from functools import lru_cache
from pathlib import Path
from typing import Protocol

from app.core.config import get_settings


class DocumentStorage(Protocol):
    def put(self, key: str, data: bytes) -> None: ...
    def get(self, key: str) -> bytes: ...
    def resolve_path(self, key: str) -> Path: ...
    def exists(self, key: str) -> bool: ...
    def delete(self, key: str) -> None: ...
    def delete_prefix(self, prefix: str) -> None: ...


class LocalDocumentStorage:
    """Stores document artifacts under a fixed root directory with atomic writes."""

    def __init__(self, root: Path) -> None:
        self.root = Path(root).resolve()

    def _resolve_key(self, key: str) -> Path:
        if not key or "\x00" in key or "\\" in key or key.startswith("/"):
            raise ValueError("Invalid storage key")
        raw_path = Path(key)
        if raw_path.is_absolute() or ".." in raw_path.parts:
            raise ValueError("Invalid storage key")
        target = (self.root / raw_path).resolve()
        try:
            target.relative_to(self.root)
        except ValueError as exc:
            raise ValueError("Storage key escapes root directory") from exc
        if target == self.root:
            raise ValueError("Storage key cannot point to root directory")
        return target

    def put(self, key: str, data: bytes) -> None:
        target = self._resolve_key(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".doc-", dir=target.parent)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
                handle.flush()
            os.replace(tmp_name, target)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def resolve_path(self, key: str) -> Path:
        return self._resolve_key(key)

    def get(self, key: str) -> bytes:
        target = self._resolve_key(key)
        return target.read_bytes()

    def exists(self, key: str) -> bool:
        target = self._resolve_key(key)
        return target.is_file()

    def delete(self, key: str) -> None:
        target = self._resolve_key(key)
        target.unlink(missing_ok=True)

    def delete_prefix(self, prefix: str) -> None:
        target = self._resolve_key(prefix)
        if target.is_dir():
            try:
                shutil.rmtree(target)
            except FileNotFoundError:
                pass
        elif target.exists():
            target.unlink(missing_ok=True)


@lru_cache(maxsize=8)
def _get_local_storage(upload_dir: str) -> LocalDocumentStorage:
    return LocalDocumentStorage(Path(upload_dir))


def get_document_storage() -> DocumentStorage:
    """Return the configured document storage backend cached by resolved upload_dir."""
    return _get_local_storage(str(Path(get_settings().upload_dir).resolve()))
