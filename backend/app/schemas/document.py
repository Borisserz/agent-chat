import re
import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.document import Document

_DOC_IMAGE_PLACEHOLDER_RE = re.compile(r"doc-image://([^)\s]+)")


class DocumentWarning(BaseModel):
    code: str
    message: str
    pages: list[int] = Field(default_factory=list)


class DocumentImagePublic(BaseModel):
    id: str
    filename: str
    mime_type: str
    width: int | None = None
    height: int | None = None
    page: int | None = None
    alt: str = ""
    url: str


class DocumentPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    chat_id: uuid.UUID
    message_seq: int | None = None
    original_filename: str
    ext: str
    mime_type: str
    size_bytes: int
    status: str
    char_count: int
    token_estimate: int
    page_count: int | None = None
    image_count: int = 0
    kind: Literal["document", "image"] = "document"
    width: int | None = None
    height: int | None = None
    warnings: list[DocumentWarning] = Field(default_factory=list)
    created_at: datetime
    deleted_at: datetime | None = None


class DocumentDetail(DocumentPublic):
    parsed_markdown: str
    images: list[DocumentImagePublic] = Field(default_factory=list)


def materialize_document_image_urls(doc_id: uuid.UUID, markdown: str) -> str:
    """Ensure any doc-image://<id> placeholders resolve to real authenticated API URLs."""
    return _DOC_IMAGE_PLACEHOLDER_RE.sub(
        lambda match: f"/api/documents/{doc_id}/images/{match.group(1)}",
        markdown,
    )


def _normalize_warnings(raw_warnings: list[dict[str, Any]] | None) -> list[DocumentWarning]:
    items: list[DocumentWarning] = []
    for entry in raw_warnings or []:
        if not isinstance(entry, dict):
            continue
        code = str(entry.get("code") or "")
        message = str(entry.get("message") or "")
        raw_pages = entry.get("pages") or []
        pages = [int(p) for p in raw_pages if isinstance(p, int)]
        items.append(DocumentWarning(code=code, message=message, pages=pages))
    return items


def document_to_public(doc: Document) -> DocumentPublic:
    """Serialize a Document ORM row into the lightweight public metadata schema."""
    images = doc.images or []
    is_image = doc.kind == "image"
    return DocumentPublic(
        id=doc.id,
        chat_id=doc.chat_id,
        message_seq=doc.message_seq,
        original_filename=doc.original_filename,
        ext=doc.ext,
        mime_type=doc.mime_type,
        size_bytes=doc.size_bytes,
        status=doc.status,
        char_count=doc.char_count,
        token_estimate=doc.token_estimate,
        page_count=doc.page_count,
        image_count=0 if is_image else len(images),
        kind="image" if is_image else "document",
        width=doc.width,
        height=doc.height,
        warnings=_normalize_warnings(doc.warnings),
        created_at=doc.created_at,
        deleted_at=doc.deleted_at,
    )


def document_to_detail(doc: Document) -> DocumentDetail:
    """Serialize a Document ORM row including parsed Markdown and public image descriptors."""
    base = document_to_public(doc)
    image_items: list[DocumentImagePublic] = []
    if doc.kind != "image":
        for entry in doc.images or []:
            if not isinstance(entry, dict) or not entry.get("id"):
                continue
            img_id = str(entry["id"])
            image_items.append(
                DocumentImagePublic(
                    id=img_id,
                    filename=str(entry.get("filename") or img_id),
                    mime_type=str(entry.get("mime_type") or "application/octet-stream"),
                    width=entry.get("width"),
                    height=entry.get("height"),
                    page=entry.get("page"),
                    alt=str(entry.get("alt") or ""),
                    url=f"/api/documents/{doc.id}/images/{img_id}",
                )
            )
    return DocumentDetail(
        **base.model_dump(),
        parsed_markdown=materialize_document_image_urls(doc.id, doc.parsed_markdown or ""),
        images=image_items,
    )
