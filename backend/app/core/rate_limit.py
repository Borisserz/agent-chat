from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, Request, status
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.rate_limit_hit import RateLimitHit


def client_ip(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


async def enforce_rate_limit(
    db: AsyncSession,
    key: str,
    limit: int,
    window_seconds: float,
) -> None:
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=window_seconds)
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": key})
    await db.execute(
        delete(RateLimitHit).where(
            RateLimitHit.key == key,
            RateLimitHit.hit_at < cutoff,
        )
    )
    hits = await db.scalar(
        select(func.count(RateLimitHit.id)).where(
            RateLimitHit.key == key,
            RateLimitHit.hit_at >= cutoff,
        )
    )
    if (hits or 0) >= limit:
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Слишком много запросов, подождите немного",
        )
    db.add(RateLimitHit(key=key, hit_at=now))
    await db.commit()
