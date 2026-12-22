import asyncio
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from pwdlib import PasswordHash
from pwdlib.exceptions import UnknownHashError

from app.core.config import Settings, get_settings

password_hasher = PasswordHash.recommended()
# Precomputed hash verified when a user does not exist or is inactive (CWE-208 timing-attack mitigation).
PLACEHOLDER_HASH: str = password_hasher.hash("agent-chat-timing-placeholder")


async def hash_password(plain_password: str) -> str:
    """Hash a plain-text password using Argon2id in a worker thread."""
    return await asyncio.to_thread(password_hasher.hash, plain_password)


async def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a plain-text password against a stored hash without blocking the event loop."""
    if not hashed_password:
        return False
    try:
        return await asyncio.to_thread(password_hasher.verify, plain_password, hashed_password)
    except (ValueError, UnknownHashError):
        return False


def create_access_token(
    user_id: uuid.UUID | str,
    role: str,
    *,
    token_version: int = 0,
    settings: Settings | None = None,
    expires_delta: timedelta | None = None,
) -> tuple[str, int]:
    """Create a signed HS256 JWT and return (token, unix_expires_at)."""
    cfg = settings or get_settings()
    now = datetime.now(timezone.utc)
    delta = expires_delta if expires_delta is not None else timedelta(minutes=cfg.jwt_expire_minutes)
    expire = now + delta
    payload: dict[str, Any] = {
        "sub": str(user_id),
        "role": role,
        "ver": token_version,
        "iat": now,
        "exp": expire,
        "jti": str(uuid.uuid4()),
    }
    token = jwt.encode(payload, cfg.jwt_secret, algorithm=cfg.jwt_algorithm)
    return token, int(expire.timestamp())


def decode_access_token(
    token: str,
    *,
    settings: Settings | None = None,
) -> dict[str, Any] | None:
    """Decode and verify a JWT, returning its claims or None if invalid/expired."""
    cfg = settings or get_settings()
    try:
        return jwt.decode(token, cfg.jwt_secret, algorithms=[cfg.jwt_algorithm])
    except jwt.PyJWTError:
        return None
