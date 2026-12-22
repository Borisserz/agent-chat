import uuid

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.security import decode_access_token
from app.models.user import User
from app.services.auth import get_user_by_id
from app.services.tokens import is_token_revoked

bearer_scheme = HTTPBearer(auto_error=False)


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Требуется авторизация",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def get_current_user(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    """Resolve authenticated user from Bearer token first, then HttpOnly cookie."""
    token = creds.credentials if creds else request.cookies.get(settings.auth_cookie_name)
    if not token:
        raise _unauthorized()

    claims = decode_access_token(token, settings=settings)
    if not claims or not claims.get("sub"):
        raise _unauthorized()

    jti = claims.get("jti")
    if jti and await is_token_revoked(db, str(jti)):
        raise _unauthorized()

    try:
        user_id = uuid.UUID(str(claims["sub"]))
    except ValueError as exc:
        raise _unauthorized() from exc

    user = await get_user_by_id(db, user_id)
    if user is None or not user.is_active:
        raise _unauthorized()

    token_version = int(claims.get("ver") or 0)
    if token_version != int(user.token_version or 0):
        raise _unauthorized()

    return user


async def get_current_admin(user: User = Depends(get_current_user)) -> User:
    """Allow only accounts with the admin role."""
    if user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Недостаточно прав",
        )
    return user
