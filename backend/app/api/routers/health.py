from fastapi import APIRouter, Depends, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health")
async def health_check(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, object]:
    """Verify API, database, graph readiness, and model configuration."""
    await db.execute(text("SELECT 1"))
    settings = get_settings()
    graph_ready = getattr(request.app.state, "graph", None) is not None
    checkpointer_ready = getattr(request.app.state, "checkpointer", None) is not None
    model_ready = bool(settings.model_name.strip() and settings.model_path.strip())
    return {
        "ok": graph_ready and checkpointer_ready and model_ready,
        "db": "ok",
        "graph": "ok" if graph_ready else "missing",
        "checkpointer": "ok" if checkpointer_ready else "missing",
        "model": "ok" if model_ready else "missing",
    }
