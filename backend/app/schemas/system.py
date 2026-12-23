from typing import Literal

from pydantic import BaseModel


class HealthResponse(BaseModel):
    ok: bool
    db: str
    graph: Literal["ok", "missing"]
    checkpointer: Literal["ok", "missing"]
    model: str
