import asyncio
import logging
import re
import uuid
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse, JSONResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import get_settings
from app.core.database import get_db
from app.core.locks import chat_advisory_lock
from app.core.rate_limit import enforce_rate_limit
from app.models.user import User
from app.schemas.document import (
    DocumentDetail,
    DocumentPublic,
    document_to_detail,
    document_to_public,
)
from app.services.chats import get_user_chat
from app.services.documents.service import (
    DocumentServiceError,
    delete_user_document,
    find_document_image,
    get_accessible_document,
    get_user_document,
    ingest_chat_document,
    ingest_chat_image,
    is_image_filename,
    list_chat_documents,
    localize_parse_error,
    sanitize_display_filename,
)
from app.services.documents.storage import (
    LocalDocumentStorage,
    StorageUnavailableError,
    get_document_storage,
)
from app.services.documents.types import DocumentParseError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["documents"])
_STORAGE_UNAVAILABLE = "Хранилище файлов временно недоступно"

_READ_CHUNK_BYTES = 64 * 1024
_ASCII_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _content_disposition(filename: str) -> str:
    clean = sanitize_display_filename(filename)
    ascii_fallback = _ASCII_SAFE_RE.sub("_", clean).strip("._") or "document"
    encoded = quote(clean, safe="")
    return f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"


async def _read_upload_capped(file: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    cap = max_bytes + 1
    while True:
        chunk = await file.read(min(_READ_CHUNK_BYTES, cap - total))
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise DocumentServiceError(
                413,
                "file_too_large",
                localize_parse_error("file_too_large"),
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _error_response(http_status: int, code: str, detail: str) -> JSONResponse:
    return JSONResponse(
        status_code=http_status,
        content={"detail": detail, "error_code": code},
    )


async def _serve_stored_file(
    storage_key: str,
    *,
    media_type: str,
    headers: dict[str, str],
    not_found_detail: str,
) -> Response:
    storage = get_document_storage()
    if isinstance(storage, LocalDocumentStorage):
        try:
            file_path = storage.resolve_path(storage_key)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=not_found_detail) from exc
        if not file_path.is_file():
            raise HTTPException(status_code=404, detail=not_found_detail)
        return FileResponse(path=file_path, media_type=media_type, headers=headers)
    try:
        data = await asyncio.to_thread(storage.get, storage_key)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail=not_found_detail) from exc
    except StorageUnavailableError as exc:
        logger.error("Document storage unavailable: %s", exc)
        raise HTTPException(status_code=503, detail=_STORAGE_UNAVAILABLE) from exc
    return Response(content=data, media_type=media_type, headers=headers)


@router.post(
    "/chats/{chat_id}/documents",
    response_model=DocumentPublic,
    status_code=status.HTTP_201_CREATED,
)
async def upload_document(
    chat_id: uuid.UUID,
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    settings = get_settings()
    try:
        await enforce_rate_limit(
            db,
            f"upload:{user.id}",
            settings.upload_rate_limit,
            settings.upload_rate_window_seconds,
        )
        chat = await get_user_chat(db, user.id, chat_id)
        if chat is None:
            raise HTTPException(status_code=404, detail="Чат не найден")
        # Release the DB connection back to the pool before reading upload bytes / parsing.
        await db.commit()

        raw_filename = file.filename or "document"
        is_image = is_image_filename(raw_filename, settings.allowed_image_extensions)
        max_bytes = settings.upload_max_image_bytes if is_image else settings.upload_max_file_bytes
        data = await _read_upload_capped(file, max_bytes)
        storage = get_document_storage()
        if is_image:
            doc = await ingest_chat_image(
                db,
                user=user,
                chat=chat,
                filename=raw_filename,
                data=data,
                storage=storage,
            )
        else:
            doc = await ingest_chat_document(
                db,
                user=user,
                chat=chat,
                filename=raw_filename,
                content_type=file.content_type,
                data=data,
                storage=storage,
            )
        return document_to_public(doc)
    except DocumentParseError as exc:
        return _error_response(
            exc.http_status,
            exc.code,
            localize_parse_error(exc.code, exc.message),
        )
    except DocumentServiceError as exc:
        return _error_response(exc.http_status, exc.code, exc.message)
    except StorageUnavailableError as exc:
        logger.error("Document storage unavailable: %s", exc)
        return _error_response(503, "storage_unavailable", _STORAGE_UNAVAILABLE)
    finally:
        await file.close()


@router.get("/chats/{chat_id}/documents", response_model=list[DocumentPublic])
async def get_chat_documents(
    chat_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[DocumentPublic]:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")
    docs = await list_chat_documents(db, chat.id)
    return [document_to_public(doc) for doc in docs]


@router.get("/documents/{document_id}", response_model=DocumentDetail)
async def get_document(
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DocumentDetail:
    doc = await get_accessible_document(db, user, document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Документ не найден")
    return document_to_detail(doc)


@router.get("/documents/{document_id}/download")
async def download_document(
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    doc = await get_accessible_document(db, user, document_id, include_markdown=False)
    if doc is None:
        raise HTTPException(status_code=404, detail="Документ не найден")
    storage_key = doc.storage_key
    media_type = doc.mime_type
    disposition = _content_disposition(doc.original_filename)
    await db.rollback()
    return await _serve_stored_file(
        storage_key,
        media_type=media_type,
        headers={
            "Content-Disposition": disposition,
            "X-Content-Type-Options": "nosniff",
        },
        not_found_detail="Файл документа не найден",
    )


@router.get("/documents/{document_id}/preview")
async def preview_image_document(
    document_id: uuid.UUID,
    size: Literal["thumb", "full"] = Query(default="thumb"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    doc = await get_accessible_document(db, user, document_id, include_markdown=False)
    if doc is None:
        raise HTTPException(status_code=404, detail="Документ не найден")
    if doc.kind != "image":
        raise HTTPException(
            status_code=404,
            detail="Предпросмотр доступен только для изображений.",
        )
    if size == "thumb":
        thumb_meta = find_document_image(doc, "thumb")
        storage_key = str(thumb_meta.get("storage_key") or "") if thumb_meta else ""
        media_type = "image/webp"
    else:
        storage_key = doc.storage_key
        media_type = doc.mime_type
    if not storage_key:
        raise HTTPException(status_code=404, detail="Файл изображения не найден")
    await db.rollback()
    return await _serve_stored_file(
        storage_key,
        media_type=media_type,
        headers={
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
        },
        not_found_detail="Файл изображения не найден",
    )


@router.get("/documents/{document_id}/images/{image_id}")
async def get_document_image(
    document_id: uuid.UUID,
    image_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    doc = await get_accessible_document(db, user, document_id, include_markdown=False)
    if doc is None:
        raise HTTPException(status_code=404, detail="Документ не найден")
    if doc.kind == "image":
        raise HTTPException(status_code=404, detail="Изображение не найдено")
    image_meta = find_document_image(doc, image_id)
    if image_meta is None or not image_meta.get("storage_key"):
        raise HTTPException(status_code=404, detail="Изображение не найдено")
    storage_key = str(image_meta["storage_key"])
    media_type = str(image_meta.get("mime_type") or "application/octet-stream")
    await db.rollback()
    return await _serve_stored_file(
        storage_key,
        media_type=media_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
        },
        not_found_detail="Файл изображения не найден",
    )


@router.delete("/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    user_id = user.id
    doc = await get_user_document(db, user_id, document_id, include_markdown=False)
    if doc is None:
        raise HTTPException(status_code=404, detail="Документ не найден")
    chat_id = doc.chat_id
    await db.rollback()
    deleted = False
    async with chat_advisory_lock(chat_id):
        live_doc = await get_user_document(db, user_id, document_id, include_markdown=False)
        if live_doc is not None:
            await delete_user_document(db, live_doc)
            deleted = True
    if not deleted:
        raise HTTPException(status_code=404, detail="Документ не найден")
