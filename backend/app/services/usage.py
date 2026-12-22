"""Token accounting for live and archived chats."""

from __future__ import annotations

import math
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.runtime import get_runtime
from app.models.chat import Chat
from app.models.message import Message
from app.models.token_usage import TokenUsage
from app.models.user import User
from app.schemas.admin import AdminUsagePublic, AdminUsageUser


def estimate_tokens(text: str) -> int:
    compact = text.strip()
    if not compact:
        return 0
    return max(1, math.ceil(len(compact) / 4))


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


async def record_token_usage(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    chat_id: uuid.UUID,
    chat_title: str,
    prompt_text: str,
    completion_text: str,
    usage: tuple[int, int, int] | None,
) -> TokenUsage:
    if usage is None:
        prompt = estimate_tokens(prompt_text)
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


def _add_usage(
    bucket: dict[str, int],
    *,
    prompt: int,
    completion: int,
    total: int,
    archived: bool,
    estimated: bool,
) -> None:
    bucket["prompt_tokens"] += prompt
    bucket["completion_tokens"] += completion
    bucket["total_tokens"] += total
    if archived:
        bucket["archived_tokens"] += total
    else:
        bucket["live_tokens"] += total
    if estimated:
        bucket["estimated_tokens"] += total
    else:
        bucket["provider_tokens"] += total


async def collect_usage_for_admin(db: AsyncSession) -> AdminUsagePublic:
    totals = {
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "archived_tokens": 0,
        "live_tokens": 0,
        "estimated_tokens": 0,
        "provider_tokens": 0,
    }
    per_user: dict[uuid.UUID, dict[str, int]] = {}

    recorded = list(await db.scalars(select(TokenUsage)))
    chats = {chat.id: chat for chat in await db.scalars(select(Chat))}
    recorded_chats = {row.chat_id for row in recorded if row.chat_id is not None}

    def user_bucket(user_id: uuid.UUID) -> dict[str, int]:
        bucket = per_user.get(user_id)
        if bucket is None:
            bucket = {
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
                "archived_tokens": 0,
                "live_tokens": 0,
                "estimated_tokens": 0,
                "provider_tokens": 0,
            }
            per_user[user_id] = bucket
        return bucket

    for row in recorded:
        chat = chats.get(row.chat_id) if row.chat_id is not None else None
        archived = chat is None or chat.deleted_at is not None
        estimated = row.source != "provider"
        _add_usage(
            totals,
            prompt=row.prompt_tokens,
            completion=row.completion_tokens,
            total=row.total_tokens,
            archived=archived,
            estimated=estimated,
        )
        _add_usage(
            user_bucket(row.user_id),
            prompt=row.prompt_tokens,
            completion=row.completion_tokens,
            total=row.total_tokens,
            archived=archived,
            estimated=estimated,
        )

    messages = list(await db.scalars(select(Message)))
    grouped: dict[uuid.UUID, list[Message]] = {}
    for message in messages:
        grouped.setdefault(message.chat_id, []).append(message)

    for chat_id, chat_messages in grouped.items():
        if chat_id in recorded_chats:
            continue
        chat = chats.get(chat_id)
        if chat is None:
            continue
        prompt = sum(estimate_tokens(item.text) for item in chat_messages if item.role == "user")
        completion = sum(estimate_tokens(item.text) for item in chat_messages if item.role == "bot")
        total = prompt + completion
        if total <= 0:
            continue
        archived = chat.deleted_at is not None
        _add_usage(
            totals,
            prompt=prompt,
            completion=completion,
            total=total,
            archived=archived,
            estimated=True,
        )
        _add_usage(
            user_bucket(chat.user_id),
            prompt=prompt,
            completion=completion,
            total=total,
            archived=archived,
            estimated=True,
        )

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
