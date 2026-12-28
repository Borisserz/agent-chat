"""Abstract, local filesystem, and S3/MinIO storage for uploaded documents and images."""

from __future__ import annotations

import io
import os
import shutil
import tempfile
import threading
from functools import lru_cache
from pathlib import Path, PurePosixPath
from typing import Any, Protocol
from urllib.parse import urlsplit

import urllib3
from minio import Minio
from minio.deleteobjects import DeleteObject
from minio.error import MinioException, S3Error

from app.core.config import get_settings

_MISSING_CODES = {"NoSuchKey", "NoSuchObject", "NoSuchBucket", "NotFound"}


class StorageUnavailableError(OSError):
    """Raised when the object storage cannot be reached or rejects a request."""


def _validate_key(key: str) -> str:
    if not key or "\x00" in key or "\\" in key or key.startswith("/"):
        raise ValueError("Invalid storage key")
    raw_path = PurePosixPath(key)
    if raw_path.is_absolute() or ".." in raw_path.parts:
        raise ValueError("Invalid storage key")
    normalized = raw_path.as_posix()
    if normalized in {"", "."}:
        raise ValueError("Storage key cannot point to root directory")
    return normalized


class DocumentStorage(Protocol):
    def put(self, key: str, data: bytes) -> None: ...
    def get(self, key: str) -> bytes: ...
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


class S3DocumentStorage:
    """Stores document artifacts in an S3-compatible bucket such as MinIO.

    Files uploaded before the switch remain readable from ``legacy`` local storage.
    """

    def __init__(
        self,
        client: Any,
        bucket: str,
        *,
        legacy: LocalDocumentStorage | None = None,
    ) -> None:
        self.client = client
        self.bucket = bucket
        self.legacy = legacy
        self._bucket_ready = False
        self._bucket_lock = threading.Lock()

    def _call(self, func: Any, *args: Any, **kwargs: Any) -> Any:
        try:
            return func(*args, **kwargs)
        except StorageUnavailableError:
            raise
        except S3Error as exc:
            if exc.code == "NoSuchBucket":
                self._bucket_ready = False
            if exc.code in _MISSING_CODES:
                raise FileNotFoundError(exc.resource or self.bucket) from exc
            raise StorageUnavailableError(f"S3 error: {exc.code}") from exc
        except (MinioException, urllib3.exceptions.HTTPError, OSError, ValueError) as exc:
            raise StorageUnavailableError(f"S3 unavailable: {type(exc).__name__}") from exc

    def ensure_bucket(self) -> None:
        if self._bucket_ready:
            return
        with self._bucket_lock:
            if self._bucket_ready:
                return
            if not self._call(self.client.bucket_exists, self.bucket):
                try:
                    self.client.make_bucket(self.bucket)
                except S3Error as exc:
                    if exc.code not in {"BucketAlreadyOwnedByYou", "BucketAlreadyExists"}:
                        raise StorageUnavailableError(f"S3 error: {exc.code}") from exc
                except (MinioException, urllib3.exceptions.HTTPError, OSError, ValueError) as exc:
                    raise StorageUnavailableError(
                        f"S3 unavailable: {type(exc).__name__}"
                    ) from exc
            self._bucket_ready = True

    def put(self, key: str, data: bytes) -> None:
        name = _validate_key(key)
        self.ensure_bucket()
        try:
            self._put(name, data)
        except FileNotFoundError:
            # The bucket was removed while the backend was running.
            self._bucket_ready = False
            self.ensure_bucket()
            try:
                self._put(name, data)
            except FileNotFoundError as exc:
                raise StorageUnavailableError("S3 bucket is missing") from exc

    def _put(self, name: str, data: bytes) -> None:
        self._call(
            self.client.put_object,
            self.bucket,
            name,
            io.BytesIO(data),
            len(data),
            content_type="application/octet-stream",
        )

    def _read(self, name: str) -> bytes:
        response = self.client.get_object(self.bucket, name)
        try:
            return response.read()
        finally:
            response.close()
            response.release_conn()

    def get(self, key: str) -> bytes:
        name = _validate_key(key)
        try:
            return self._call(self._read, name)
        except FileNotFoundError:
            if self.legacy is not None and self.legacy.exists(name):
                return self.legacy.get(name)
            raise

    def exists(self, key: str) -> bool:
        name = _validate_key(key)
        try:
            self._call(self.client.stat_object, self.bucket, name)
            return True
        except FileNotFoundError:
            return self.legacy is not None and self.legacy.exists(name)

    def delete(self, key: str) -> None:
        name = _validate_key(key)
        try:
            self._call(self.client.remove_object, self.bucket, name)
        except FileNotFoundError:
            pass
        if self.legacy is not None:
            self.legacy.delete(name)

    def _delete_prefix(self, name: str) -> None:
        objects = [
            DeleteObject(item.object_name)
            for item in self.client.list_objects(self.bucket, prefix=f"{name}/", recursive=True)
            if item.object_name
        ]
        objects.append(DeleteObject(name))
        errors = list(self.client.remove_objects(self.bucket, objects))
        if errors:
            raise StorageUnavailableError(f"S3 error: {errors[0].code}")

    def delete_prefix(self, prefix: str) -> None:
        name = _validate_key(prefix)
        try:
            self._call(self._delete_prefix, name)
        except FileNotFoundError:
            pass
        if self.legacy is not None:
            self.legacy.delete_prefix(name)


def build_s3_client(endpoint: str, access_key: str, secret_key: str, region: str = "") -> Minio:
    parts = urlsplit(endpoint.strip())
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        raise ValueError("S3_ENDPOINT must start with http:// or https://")
    if not access_key or not secret_key:
        raise ValueError("S3_ACCESS_KEY and S3_SECRET_KEY are required for S3 storage")
    http_client = urllib3.PoolManager(
        timeout=urllib3.Timeout(connect=5.0, read=60.0),
        retries=urllib3.Retry(total=2, backoff_factor=0.2, status_forcelist=[502, 503, 504]),
    )
    return Minio(
        parts.netloc,
        access_key=access_key,
        secret_key=secret_key,
        secure=parts.scheme == "https",
        region=region or None,
        http_client=http_client,
    )


@lru_cache(maxsize=8)
def _get_local_storage(upload_dir: str) -> LocalDocumentStorage:
    return LocalDocumentStorage(Path(upload_dir))


@lru_cache(maxsize=4)
def _get_s3_storage(
    endpoint: str,
    access_key: str,
    secret_key: str,
    bucket: str,
    region: str,
    upload_dir: str,
) -> S3DocumentStorage:
    client = build_s3_client(endpoint, access_key, secret_key, region)
    return S3DocumentStorage(client, bucket, legacy=_get_local_storage(upload_dir))


def get_document_storage() -> DocumentStorage:
    """Return the configured document storage backend."""
    settings = get_settings()
    upload_dir = str(Path(settings.upload_dir).resolve())
    if settings.document_storage == "s3":
        return _get_s3_storage(
            settings.s3_endpoint,
            settings.s3_access_key,
            settings.s3_secret_key,
            settings.s3_bucket,
            settings.s3_region,
            upload_dir,
        )
    return _get_local_storage(upload_dir)
