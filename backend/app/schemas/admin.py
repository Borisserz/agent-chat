import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.chat import ChatMessagePublic, ChatPublic
from app.schemas.document import DocumentPublic


class AdminUserPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str
    role: str
    is_active: bool
    created_at: datetime
    chat_count: int = 0
    active_chat_count: int = 0
    deleted_chat_count: int = 0
    last_active_at: datetime | None = None


class AdminChatPublic(ChatPublic):
    user_id: uuid.UUID
    deleted_at: datetime | None = None
    document_count: int = 0


class AdminChatDetail(AdminChatPublic):
    messages: list[ChatMessagePublic]
    documents: list[DocumentPublic] = Field(default_factory=list)
    generating: bool = False
    last_prompt_tokens: int | None = None
    last_completion_tokens: int | None = None
    last_total_tokens: int | None = None
    context_tokens: int | None = None


class AdminSettingsPublic(BaseModel):
    model_path: str
    model_name: str
    model_api_key_masked: str
    has_api_key: bool
    signup_enabled: bool
    deleted_chat_retention_days: int
    system_prompt: str = ""
    model_context_window: int = 40000
    model_temperature: float = 0.7


class AdminSettingsUpdate(BaseModel):
    model_path: str | None = Field(default=None, max_length=500)
    model_name: str | None = Field(default=None, max_length=200)
    model_api_key: str | None = Field(default=None, max_length=500)
    clear_api_key: bool = False
    signup_enabled: bool | None = None
    deleted_chat_retention_days: int | None = Field(default=None, ge=1, le=3650)
    system_prompt: str | None = Field(default=None, max_length=20000)
    model_context_window: int | None = Field(default=None, ge=1, le=2_000_000)
    model_temperature: float | None = Field(default=None, ge=0, le=2)


class AdminSavedModelPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    context_window: int
    temperature: float
    enabled: bool
    created_at: datetime


class AdminSavedModelCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    context_window: int | None = Field(default=None, ge=1, le=2_000_000)
    temperature: float | None = Field(default=None, ge=0, le=2)
    enabled: bool = False


class AdminSavedModelUpdate(BaseModel):
    enabled: bool | None = None
    context_window: int | None = Field(default=None, ge=1, le=2_000_000)
    temperature: float | None = Field(default=None, ge=0, le=2)


class AdminModelPublic(BaseModel):
    id: str
    owned_by: str = ""
    context_length: int | None = None


class AdminModelListPublic(BaseModel):
    models: list[AdminModelPublic]
    truncated: bool = False


class AdminModelProbeRequest(BaseModel):
    model_path: str | None = Field(default=None, max_length=500)
    model_name: str | None = Field(default=None, max_length=200)
    model_api_key: str | None = Field(default=None, max_length=500)


class AdminModelTestResult(BaseModel):
    ok: bool
    model: str
    latency_ms: int
    reply: str
    total_tokens: int = 0


class AdminUsageUser(BaseModel):
    id: uuid.UUID
    name: str
    email: str
    role: str
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    archived_tokens: int
    live_tokens: int


class AdminUsagePublic(BaseModel):
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    archived_tokens: int
    live_tokens: int
    estimated_tokens: int
    provider_tokens: int
    users: list[AdminUsageUser]
