"""Token accounting for live and archived chats."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import case, exists, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.runtime import get_runtime
from app.models.chat import Chat
from app.models.message import Message
from app.models.token_usage import TokenUsage
from app.models.user import User
from app.schemas.admin import AdminUsagePublic, AdminUsageUser
from app.services.documents.tokens import estimate_document_tokens

_BACKFILL_LOCK_KEY = 42_017_001
_BACKFILL_BATCH_SIZE = 500


def estimate_tokens(text: str) -> int:
    return estimate_document_tokens(text)


def usage_from_message(message: Any) -> tuple[int, int, int] | None:
    meta = getattr(message, "usage_metadata", None)
    if not isinstance(meta, dict):
        response = getattr(message, "response_metadata", None)
        if isinstance(response, dict):
            meta = response.get("token_usage") or response.get("usage")
    if not isinstance(meta, dict):
        return None
    prompt = int(meta.get("input_tokens") or meta.get("prompt_tokens") or 0)
    completion = int(meta.get("output_tokens") or meta.get("completion_tokens") or 0)
    total = int(meta.get("total_tokens") or (prompt + completion))
    if total <= 0:
        return None
    return prompt, completion, total


async def last_chat_usage(db: AsyncSession, chat_id: uuid.UUID) -> TokenUsage | None:
    return await db.scalar(
        select(TokenUsage)
        .where(TokenUsage.chat_id == chat_id)
        .order_by(TokenUsage.created_at.desc(), TokenUsage.id.desc())
        .limit(1)
    )


def context_tokens_for_messages(messages: list[Message], usage: TokenUsage | None) -> int | None:
    if usage is not None and usage.prompt_tokens > 0:
        return usage.prompt_tokens
    if not messages:
        return 0
    return sum(estimate_tokens(item.text) for item in messages)


async def record_token_usage(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    chat_id: uuid.UUID,
    chat_title: str,
    prompt_text: str,
    completion_text: str,
    usage: tuple[int, int, int] | None,
    extra_prompt_tokens: int = 0,
) -> TokenUsage:
    if usage is None:
        prompt = estimate_tokens(prompt_text) + max(0, extra_prompt_tokens)
        completion = estimate_tokens(completion_text)
        total = prompt + completion
        source = "estimated"
    else:
        prompt, completion, total = usage
        source = "provider"
        if total <= 0:
            total = prompt + completion
    row = TokenUsage(
        user_id=user_id,
        chat_id=chat_id,
        chat_title=chat_title[:120],
        model_name=get_runtime().model_name[:200],
        prompt_tokens=max(0, prompt),
        completion_tokens=max(0, completion),
        total_tokens=max(0, total),
        source=source,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


def _empty_bucket() -> dict[str, int]:
    return {
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "archived_tokens": 0,
        "live_tokens": 0,
        "estimated_tokens": 0,
        "provider_tokens": 0,
    }


async def collect_usage_for_admin(
    db: AsyncSession,
    *,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
) -> AdminUsagePublic:
    archived_expr = or_(Chat.id.is_(None), Chat.deleted_at.is_not(None))
    estimated_expr = TokenUsage.source != "provider"
    stmt = (
        select(
            TokenUsage.user_id,
            func.coalesce(func.sum(TokenUsage.prompt_tokens), 0),
            func.coalesce(func.sum(TokenUsage.completion_tokens), 0),
            func.coalesce(func.sum(TokenUsage.total_tokens), 0),
            func.coalesce(
                func.sum(case((archived_expr, TokenUsage.total_tokens), else_=0)),
                0,
            ),
            func.coalesce(
                func.sum(case((~archived_expr, TokenUsage.total_tokens), else_=0)),
                0,
            ),
            func.coalesce(
                func.sum(case((estimated_expr, TokenUsage.total_tokens), else_=0)),
                0,
            ),
            func.coalesce(
                func.sum(case((~estimated_expr, TokenUsage.total_tokens), else_=0)),
                0,
            ),
        )
        .outerjoin(Chat, Chat.id == TokenUsage.chat_id)
        .group_by(TokenUsage.user_id)
    )
    if date_from is not None:
        stmt = stmt.where(TokenUsage.created_at >= date_from)
    if date_to is not None:
        stmt = stmt.where(TokenUsage.created_at <= date_to)

    totals = _empty_bucket()
    per_user: dict[uuid.UUID, dict[str, int]] = {}
    for (
        user_id,
        prompt,
        completion,
        total,
        archived,
        live,
        estimated,
        provider,
    ) in (await db.execute(stmt)).all():
        bucket = {
            "prompt_tokens": int(prompt or 0),
            "completion_tokens": int(completion or 0),
            "total_tokens": int(total or 0),
            "archived_tokens": int(archived or 0),
            "live_tokens": int(live or 0),
            "estimated_tokens": int(estimated or 0),
            "provider_tokens": int(provider or 0),
        }
        per_user[user_id] = bucket
        for key, value in bucket.items():
            totals[key] += value

    users = list(await db.scalars(select(User).order_by(User.created_at.asc())))
    usage_users = [
        AdminUsageUser(
            id=user.id,
            name=user.name,
            email=user.email,
            role=user.role,
            prompt_tokens=per_user.get(user.id, {}).get("prompt_tokens", 0),
            completion_tokens=per_user.get(user.id, {}).get("completion_tokens", 0),
            total_tokens=per_user.get(user.id, {}).get("total_tokens", 0),
            archived_tokens=per_user.get(user.id, {}).get("archived_tokens", 0),
            live_tokens=per_user.get(user.id, {}).get("live_tokens", 0),
        )
        for user in users
        if per_user.get(user.id, {}).get("total_tokens", 0) > 0
    ]
    usage_users.sort(key=lambda item: item.total_tokens, reverse=True)
    return AdminUsagePublic(**totals, users=usage_users)


async def backfill_estimated_usage(db: AsyncSession) -> int:
    """Create estimated token_usage rows for chats that predate live accounting."""
    await db.execute(
        text("SELECT pg_advisory_xact_lock(:lock_key)"),
        {"lock_key": _BACKFILL_LOCK_KEY},
    )
    missing_chats = list(
        await db.scalars(
            select(Chat).where(
                ~exists(select(TokenUsage.id).where(TokenUsage.chat_id == Chat.id))
            )
        )
    )
    if not missing_chats:
        await db.commit()
        return 0

    totals_by_chat: dict[uuid.UUID, list[int]] = {}
    missing_ids = [chat.id for chat in missing_chats]
    for offset in range(0, len(missing_ids), _BACKFILL_BATCH_SIZE):
        batch = missing_ids[offset : offset + _BACKFILL_BATCH_SIZE]
        rows = await db.execute(
            select(Message.chat_id, Message.role, Message.text).where(
                Message.chat_id.in_(batch),
                Message.role.in_(("user", "bot")),
            )
        )
        for chat_id, role, msg_text in rows.all():
            acc = totals_by_chat.setdefault(chat_id, [0, 0])
            tokens = estimate_tokens(msg_text)
            if role == "user":
                acc[0] += tokens
            else:
                acc[1] += tokens

    created = 0
    for chat in missing_chats:
        prompt, completion = totals_by_chat.get(chat.id, (0, 0))
        total = prompt + completion
        if total <= 0:
            continue
        db.add(
            TokenUsage(
                user_id=chat.user_id,
                chat_id=chat.id,
                chat_title=chat.title[:120],
                model_name="",
                prompt_tokens=prompt,
                completion_tokens=completion,
                total_tokens=total,
                source="estimated",
                created_at=chat.updated_at,
            )
        )
        created += 1
    await db.commit()
    return created
