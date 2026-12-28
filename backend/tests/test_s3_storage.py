from __future__ import annotations

import io
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import urllib3
from minio.error import S3Error

from app.core.config import get_settings
from app.services.documents.storage import (
    LocalDocumentStorage,
    S3DocumentStorage,
    StorageUnavailableError,
    build_s3_client,
    get_document_storage,
)


def _s3_error(code: str, resource: str = "") -> S3Error:
    return S3Error(None, code, code, resource, "req", "host")  # type: ignore[arg-type]


class _FakeResponse(io.BytesIO):
    def release_conn(self) -> None:
        pass


class FakeS3Client:
    def __init__(self) -> None:
        self.buckets: set[str] = set()
        self.objects: dict[str, bytes] = {}
        self.down = False

    def _check(self, bucket: str | None = None) -> None:
        if self.down:
            raise urllib3.exceptions.HTTPError("down")
        if bucket is not None and bucket not in self.buckets:
            raise _s3_error("NoSuchBucket", bucket)

    def bucket_exists(self, bucket: str) -> bool:
        self._check()
        return bucket in self.buckets

    def make_bucket(self, bucket: str) -> None:
        self._check()
        self.buckets.add(bucket)

    def put_object(self, bucket: str, name: str, data: Any, length: int, **_: Any) -> None:
        self._check(bucket)
        self.objects[name] = data.read(length)

    def get_object(self, bucket: str, name: str) -> _FakeResponse:
        self.stat_object(bucket, name)
        return _FakeResponse(self.objects[name])

    def stat_object(self, bucket: str, name: str) -> SimpleNamespace:
        self._check(bucket)
        if name not in self.objects:
            raise _s3_error("NoSuchKey", name)
        return SimpleNamespace(object_name=name)

    def remove_object(self, bucket: str, name: str) -> None:
        self._check(bucket)
        self.objects.pop(name, None)

    def list_objects(self, bucket: str, prefix: str, recursive: bool) -> list[SimpleNamespace]:
        self._check(bucket)
        return [SimpleNamespace(object_name=k) for k in self.objects if k.startswith(prefix)]

    def remove_objects(self, bucket: str, objects: list[Any]) -> list[Any]:
        self._check(bucket)
        for item in objects:
            self.objects.pop(item.name, None)
        return []


def test_s3_storage_roundtrip_and_prefix_delete() -> None:
    client = FakeS3Client()
    storage = S3DocumentStorage(client, "docs")
    storage.put("chat1/doc1.txt", b"hello")
    storage.put("chat1/doc1/images/img-1.png", b"png")
    assert "docs" in client.buckets
    assert client.objects["chat1/doc1.txt"] == b"hello"
    assert storage.get("chat1/doc1.txt") == b"hello"
    assert storage.exists("chat1/doc1.txt")

    storage.delete_prefix("chat1/doc1")
    assert not storage.exists("chat1/doc1/images/img-1.png")
    assert storage.exists("chat1/doc1.txt")

    storage.delete("chat1/doc1.txt")
    with pytest.raises(FileNotFoundError):
        storage.get("chat1/doc1.txt")

    for bad_key in ("../escape.txt", "/etc/passwd", "a\\b.txt", "ok\x00bad.txt", "", "."):
        with pytest.raises(ValueError):
            storage.put(bad_key, b"x")


def test_s3_storage_reads_and_deletes_legacy_files(tmp_path: Path) -> None:
    legacy = LocalDocumentStorage(tmp_path)
    legacy.put("chat1/old.txt", b"old")
    storage = S3DocumentStorage(FakeS3Client(), "docs", legacy=legacy)
    assert storage.exists("chat1/old.txt")
    assert storage.get("chat1/old.txt") == b"old"
    storage.delete_prefix("chat1")
    assert not legacy.exists("chat1/old.txt")


def test_s3_storage_reports_outage_and_recreates_bucket() -> None:
    client = FakeS3Client()
    storage = S3DocumentStorage(client, "docs")
    storage.put("chat1/a.txt", b"a")
    client.buckets.clear()
    client.objects.clear()
    storage.put("chat1/b.txt", b"b")
    assert storage.get("chat1/b.txt") == b"b"

    client.down = True
    with pytest.raises(StorageUnavailableError):
        storage.get("chat1/b.txt")
    with pytest.raises(StorageUnavailableError):
        storage.put("chat1/c.txt", b"c")


def test_get_document_storage_selects_backend(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UPLOAD_DIR", str(tmp_path))
    monkeypatch.setenv("DOCUMENT_STORAGE", "minio")
    monkeypatch.setenv("S3_ENDPOINT", "http://127.0.0.1:9000")
    monkeypatch.setenv("S3_ACCESS_KEY", "key")
    monkeypatch.setenv("S3_SECRET_KEY", "secret-key")
    monkeypatch.setenv("S3_BUCKET", "test-bucket")
    get_settings.cache_clear()
    try:
        storage = get_document_storage()
        assert isinstance(storage, S3DocumentStorage)
        assert storage.bucket == "test-bucket"
        assert storage.legacy is not None and storage.legacy.root == tmp_path.resolve()

        monkeypatch.setenv("DOCUMENT_STORAGE", "local")
        get_settings.cache_clear()
        assert isinstance(get_document_storage(), LocalDocumentStorage)
    finally:
        get_settings.cache_clear()

    with pytest.raises(ValueError):
        build_s3_client("minio:9000", "key", "secret")
    with pytest.raises(ValueError):
        build_s3_client("http://minio:9000", "", "")
