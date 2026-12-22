import uuid

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import PLACEHOLDER_HASH, hash_password, verify_password
from app.models.user import User
from app.schemas.auth import SignupRequest


class EmailAlreadyExistsError(Exception):
    """Raised when attempting to register an email that already exists."""


def normalize_email(email: str) -> str:
    """Normalize email addresses consistently for storage and lookup."""
    return email.strip().lower()


async def register_user(db: AsyncSession, payload: SignupRequest) -> User:
    """Create a new user account, assigning 'admin' role to the first user."""
    email = normalize_email(payload.email)
    await db.execute(text("SELECT pg_advisory_xact_lock(881122)"))
    existing = await db.scalar(select(User).where(User.email == email))
    if existing is not None:
        raise EmailAlreadyExistsError(email)

    total_users = await db.scalar(select(func.count(User.id)))
    role = "admin" if (total_users or 0) == 0 else "user"
    password_hash = await hash_password(payload.password)

    user = User(
        email=email,
        name=payload.name,
        password_hash=password_hash,
        role=role,
        is_active=True,
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise EmailAlreadyExistsError(email) from exc
    await db.refresh(user)
    return user


async def authenticate_user(db: AsyncSession, email: str, password: str) -> User | None:
    """Verify email and password, mitigating user-enumeration timing leaks."""
    normalized = normalize_email(email)
    user = await db.scalar(select(User).where(User.email == normalized))
    if user is None or not user.is_active:
        await verify_password(password, PLACEHOLDER_HASH)
        return None
    if not await verify_password(password, user.password_hash):
        return None
    return user


async def get_user_by_id(db: AsyncSession, user_id: uuid.UUID) -> User | None:
    """Fetch a user record by primary key UUID."""
    return await db.get(User, user_id)
