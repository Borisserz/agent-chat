from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.security import create_access_token
from app.models.user import User
from app.schemas.auth import AuthResponse, SigninRequest, SignupRequest, UserPublic
from app.services.auth import (
    EmailAlreadyExistsError,
    authenticate_user,
    register_user,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _issue_session(response: Response, user: User, settings: Settings) -> AuthResponse:
    """Create JWT, attach HttpOnly cookie, and return hybrid AuthResponse."""
    token, expires_at = create_access_token(user.id, user.role, settings=settings)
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
        access_token=token,
        expires_at=expires_at,
        user=UserPublic.model_validate(user),
    )


@router.post("/signup", status_code=status.HTTP_201_CREATED, response_model=AuthResponse)
async def signup(
    payload: SignupRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AuthResponse:
    """Register a new user and issue an authenticated session."""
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
    response: Response,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AuthResponse:
    """Authenticate an existing user and issue a new session."""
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


@router.post("/signout")
async def signout(
    response: Response,
    settings: Settings = Depends(get_settings),
) -> dict[str, bool]:
    """Clear the authentication cookie."""
    response.delete_cookie(
        key=settings.auth_cookie_name,
        path="/",
        samesite=settings.auth_cookie_samesite,
        secure=settings.auth_cookie_secure,
    )
    return {"ok": True}
