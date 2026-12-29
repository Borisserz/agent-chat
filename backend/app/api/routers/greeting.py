import asyncio

from fastapi import APIRouter, Depends, Query

from app.api.deps import get_current_user
from app.models.user import User
from app.schemas.system import HomeGreetingPublic
from app.services.greeting import build_home_greeting

router = APIRouter(prefix="/api", tags=["greeting"])


@router.get("/greeting", response_model=HomeGreetingPublic)
async def home_greeting(
    hour: int = Query(ge=0, le=23),
    fresh: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
) -> HomeGreetingPublic:
    """Return a model-written home greeting for the signed-in user."""
    payload = await asyncio.to_thread(
        build_home_greeting,
        str(current_user.id),
        current_user.name,
        hour,
        fresh=fresh,
    )
    return HomeGreetingPublic.model_validate(payload)
