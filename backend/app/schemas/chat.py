import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    chat_id: uuid.UUID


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


class ChatDetail(ChatPublic):
    messages: list[ChatMessagePublic]
    generating: bool = False


class ChatSearchHit(BaseModel):
    chat_id: uuid.UUID
    title: str
    message_id: uuid.UUID
    role: str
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
