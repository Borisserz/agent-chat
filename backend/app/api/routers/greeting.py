import asyncio

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.core.rate_limit import enforce_rate_limit
from app.models.user import User
from app.schemas.system import HomeGreetingPublic
from app.services.greeting import build_home_greeting

router = APIRouter(prefix="/api", tags=["greeting"])


@router.get("/greeting", response_model=HomeGreetingPublic)
async def home_greeting(
    hour: int = Query(ge=0, le=23),
    fresh: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> HomeGreetingPublic:
    """Return a model-written home greeting for the signed-in user."""
    await enforce_rate_limit(
        db,
        key=f"greeting:{current_user.id}",
        limit=30,
        window_seconds=60,
    )
    # Release DB connection before running the synchronous outbound LLM call.
    await db.rollback()
    payload = await asyncio.to_thread(
        build_home_greeting,
        str(current_user.id),
        current_user.name,
        hour,
        fresh=fresh,
    )
    return HomeGreetingPublic.model_validate(payload)
