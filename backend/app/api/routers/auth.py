import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import bearer_scheme, extract_access_token, get_current_user
from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.rate_limit import client_ip, enforce_rate_limit
from app.core.runtime import get_runtime
from app.core.security import create_access_token, decode_access_token
from app.models.user import User
from app.schemas.auth import (
    AuthResponse,
    ProfileUpdateRequest,
    SigninRequest,
    SignupRequest,
    UserPublic,
)
from app.services.auth import (
    EmailAlreadyExistsError,
    authenticate_user,
    register_user,
)
from app.services.greeting import invalidate_user_greetings
from app.services.tokens import is_token_revoked, revoke_token

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _issue_session(response: Response, user: User, settings: Settings) -> AuthResponse:
    """Create JWT, attach HttpOnly cookie, and return hybrid AuthResponse."""
    token, expires_at = create_access_token(
        user.id,
        user.role,
        token_version=user.token_version,
        settings=settings,
    )
    max_age = settings.jwt_expire_minutes * 60
    response.set_cookie(
        key=settings.auth_cookie_name,
        value=token,
        max_age=max_age,
        httponly=True,
        samesite=settings.auth_cookie_samesite,
        secure=settings.auth_cookie_secure,
        path="/",
    )
    return AuthResponse(
        expires_at=expires_at,
        user=UserPublic.model_validate(user),
    )


def _clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.auth_cookie_name,
        path="/",
        samesite=settings.auth_cookie_samesite,
        secure=settings.auth_cookie_secure,
    )


async def _revoke_current_session(
    request: Request,
    creds: HTTPAuthorizationCredentials | None,
    db: AsyncSession,
    settings: Settings,
    *,
    all_devices: bool,
) -> None:
    token = extract_access_token(request, creds, settings)
    claims = decode_access_token(token, settings=settings) if token else None
    if not claims:
        return
    jti = claims.get("jti")
    exp = claims.get("exp")
    if all_devices:
        if not jti or not exp or not claims.get("sub"):
            return
        if await is_token_revoked(db, str(jti)):
            return
        try:
            user_id = uuid.UUID(str(claims["sub"]))
        except ValueError:
            return
        user = await db.get(User, user_id)
        if user is None or not user.is_active:
            return
        raw_ver = claims.get("ver")
        try:
            token_ver = int(raw_ver) if raw_ver is not None else -1
        except (TypeError, ValueError):
            return
        if token_ver != int(user.token_version or 0):
            return
        user.token_version = int(user.token_version or 0) + 1
        expires_at = datetime.fromtimestamp(int(exp), tz=timezone.utc)
        await revoke_token(db, str(jti), expires_at)
        return
    if jti and exp:
        expires_at = datetime.fromtimestamp(int(exp), tz=timezone.utc)
        await revoke_token(db, str(jti), expires_at)


@router.post("/signup", status_code=status.HTTP_201_CREATED, response_model=AuthResponse)
async def signup(
    payload: SignupRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AuthResponse:
    """Register a new user and issue an authenticated session."""
    if not get_runtime().signup_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Регистрация отключена",
        )
    await enforce_rate_limit(
        db,
        f"auth:{client_ip(request)}",
        settings.auth_rate_limit,
        settings.auth_rate_window_seconds,
    )
    try:
        user = await register_user(db, payload)
    except EmailAlreadyExistsError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Пользователь с таким email уже существует",
        ) from exc
    return _issue_session(response, user, settings)


@router.post("/signin", response_model=AuthResponse)
async def signin(
    payload: SigninRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AuthResponse:
    """Authenticate an existing user and issue a new session."""
    await enforce_rate_limit(
        db,
        f"auth:{client_ip(request)}",
        settings.auth_rate_limit,
        settings.auth_rate_window_seconds,
    )
    user = await authenticate_user(db, payload.email, payload.password)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Неверный email или пароль",
        )
    return _issue_session(response, user, settings)


@router.get("/me", response_model=UserPublic)
async def read_current_user(current_user: User = Depends(get_current_user)) -> UserPublic:
    """Return the currently authenticated user profile."""
    return UserPublic.model_validate(current_user)


@router.patch("/me", response_model=UserPublic)
async def update_current_user(
    payload: ProfileUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserPublic:
    """Update the signed-in user's display name or personal system prompt."""
    renamed = payload.name is not None and payload.name != current_user.name
    if payload.name is not None:
        current_user.name = payload.name
    if payload.system_prompt is not None:
        current_user.system_prompt = payload.system_prompt
    await db.commit()
    await db.refresh(current_user)
    if renamed:
        invalidate_user_greetings(str(current_user.id))
    return UserPublic.model_validate(current_user)


@router.post("/signout")
async def signout(
    request: Request,
    response: Response,
    creds: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, bool]:
    """Revoke the current JWT and clear the authentication cookie."""
    await _revoke_current_session(request, creds, db, settings, all_devices=False)
    _clear_session_cookie(response, settings)
    return {"ok": True}


@router.post("/signout-all")
async def signout_all(
    request: Request,
    response: Response,
    creds: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, bool]:
    """Revoke every session for the current user and clear the cookie."""
    await _revoke_current_session(request, creds, db, settings, all_devices=True)
    _clear_session_cookie(response, settings)
    return {"ok": True}
