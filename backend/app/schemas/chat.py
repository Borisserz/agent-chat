import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.document import DocumentPublic


class ChatRequest(BaseModel):
    message: str = ""
    chat_id: uuid.UUID
    document_ids: list[uuid.UUID] = Field(default_factory=list)


class ChatCreateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=120)


class ChatUpdateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=120)
    pinned: bool | None = None
    folder_id: uuid.UUID | None = None


class ChatPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    pinned: bool
    folder_id: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime


class FolderCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=40)


class FolderUpdateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=40)


class FolderPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    created_at: datetime


class ChatMessagePublic(BaseModel):
    id: str
    role: Literal["user", "bot"]
    text: str
    seq: int | None = None
    attachments: list[DocumentPublic] = Field(default_factory=list)


class ChatDetail(ChatPublic):
    messages: list[ChatMessagePublic]
    documents: list[DocumentPublic] = Field(default_factory=list)
    generating: bool = False
    last_prompt_tokens: int | None = None
    last_completion_tokens: int | None = None
    last_total_tokens: int | None = None
    context_tokens: int | None = None
    next_message_cursor: int | None = None


class ChatSearchHit(BaseModel):
    chat_id: uuid.UUID
    title: str
    message_id: uuid.UUID | None = None
    message_seq: int | None = None
    role: Literal["user", "bot"] | None = None
    text: str
    snippet: str
    created_at: datetime


class PublicConfig(BaseModel):
    message_max_length: int
    search_query_max_length: int
    chat_title_max_length: int
    folder_name_max_length: int
    signup_enabled: bool
    generation_poll_interval_ms: int
    model_name: str = ""
    model_context_window: int = 40000
    upload_max_file_bytes: int = 20 * 1024 * 1024
    upload_max_files_per_chat: int = 10
    upload_allowed_extensions: list[str] = Field(
        default_factory=lambda: [".pdf", ".docx", ".doc", ".pptx", ".txt", ".md", ".xlsx", ".xls"]
    )
    upload_allowed_image_extensions: list[str] = Field(
        default_factory=lambda: [".png", ".jpg", ".jpeg", ".webp", ".gif"]
    )
    upload_max_image_bytes: int = 10 * 1024 * 1024
    vision_max_images_per_turn: int = 4
    document_context_max_tokens: int = 24_000
