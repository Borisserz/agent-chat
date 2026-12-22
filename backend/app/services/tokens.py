from datetime import datetime, timezone

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.revoked_token import RevokedToken


async def revoke_token(db: AsyncSession, jti: str, expires_at: datetime) -> None:
    await db.execute(delete(RevokedToken).where(RevokedToken.expires_at < datetime.now(timezone.utc)))
    existing = await db.get(RevokedToken, jti)
    if existing is None:
        db.add(RevokedToken(jti=jti, expires_at=expires_at))
    await db.commit()


async def is_token_revoked(db: AsyncSession, jti: str) -> bool:
    found = await db.scalar(select(RevokedToken.jti).where(RevokedToken.jti == jti))
    return found is not None
