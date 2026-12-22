from typing import Literal

from pydantic import BaseModel, Field


class ChatHistoryTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    history: list[ChatHistoryTurn] = Field(default_factory=list)
    chat_id: str = "default"


class ChatResponse(BaseModel):
    reply: str
