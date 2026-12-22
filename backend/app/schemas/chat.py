import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ChatHistoryTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    history: list[ChatHistoryTurn] = Field(default_factory=list)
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
