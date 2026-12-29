from typing import Literal

from pydantic import BaseModel


class HomeGreetingPublic(BaseModel):
    title: str
    subtitle: str
    source: str


class HealthResponse(BaseModel):
    ok: bool
    db: str
    graph: Literal["ok", "missing"]
    checkpointer: Literal["ok", "missing"]
    model: str
