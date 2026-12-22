from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health")
async def health_check(db: AsyncSession = Depends(get_db)) -> dict[str, object]:
    """Verify API and database connectivity."""
    await db.execute(text("SELECT 1"))
    return {"ok": True, "db": "ok"}
