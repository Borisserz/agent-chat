import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, RemoveMessage
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import checkpoint_messages_to_public, extract_content_text
from app.core.config import get_settings
from app.models.chat import Chat
from app.models.message import Message


async def list_chat_messages(
    db: AsyncSession,
    chat_id: uuid.UUID,
    *,
    limit: int | None = None,
    after_seq: int | None = None,
) -> list[Message]:
    stmt = select(Message).where(Message.chat_id == chat_id)
    if after_seq is not None:
        stmt = stmt.where(Message.seq > after_seq)
    stmt = stmt.order_by(Message.seq.asc(), Message.created_at.asc(), Message.id.asc())
    if limit is not None:
        stmt = stmt.limit(limit + 1)
    result = await db.scalars(stmt)
    return list(result)


def messages_to_public(
    messages: list[Message],
    docs_by_seq: dict[int, list[Any]] | None = None,
) -> list[dict[str, Any]]:
    mapping = docs_by_seq or {}
    return [
        {
            "id": str(message.id),
            "role": message.role,
            "text": message.text,
            "seq": message.seq,
            "attachments": mapping.get(message.seq, []) if message.role == "user" else [],
        }
        for message in messages
        if message.role in {"user", "bot"} and (message.role != "bot" or message.text.strip())
    ]


async def upsert_streaming_bot_message(
    db: AsyncSession,
    chat_id: uuid.UUID,
    text: str,
) -> Message | None:
    reply = text.strip()
    if not reply:
        return None
    last = await db.scalar(
        select(Message)
        .where(Message.chat_id == chat_id)
        .order_by(Message.seq.desc(), Message.created_at.desc(), Message.id.desc())
        .limit(1)
    )
    if last is not None and last.role == "bot":
        last.text = reply
        await db.commit()
        await db.refresh(last)
        return last
    return await add_chat_message(db, chat_id, "bot", reply)


async def add_chat_message(
    db: AsyncSession,
    chat_id: uuid.UUID,
    role: str,
    text: str,
    *,
    commit: bool = True,
) -> Message:
    next_seq = await db.scalar(
        select(func.coalesce(func.max(Message.seq), -1)).where(Message.chat_id == chat_id)
    )
    message = Message(
        chat_id=chat_id,
        role=role,
        text=text,
        seq=int(next_seq) + 1,
        created_at=datetime.now(timezone.utc),
    )
    db.add(message)
    if commit:
        await db.commit()
        await db.refresh(message)
    else:
        await db.flush()
    return message


async def replace_messages_from_checkpoint(
    db: AsyncSession,
    chat_id: uuid.UUID,
    checkpoint_messages: list[Any],
) -> list[Message]:
    public = checkpoint_messages_to_public(checkpoint_messages)
    await db.execute(delete(Message).where(Message.chat_id == chat_id))
    now = datetime.now(timezone.utc)
    rows = [
        Message(
            chat_id=chat_id,
            role=item["role"],
            text=item["text"],
            seq=index,
            created_at=now + timedelta(milliseconds=index),
        )
        for index, item in enumerate(public)
    ]
    if rows:
        db.add_all(rows)
    await db.commit()
    return await list_chat_messages(db, chat_id)


async def sync_messages_with_checkpoint(
    db: AsyncSession,
    chat_id: uuid.UUID,
    checkpoint_messages: list[Any],
) -> list[Message]:
    stored = await list_chat_messages(db, chat_id)
    public = checkpoint_messages_to_public(checkpoint_messages)
    stored_pairs = [(item.role, item.text) for item in stored]
    checkpoint_pairs = [(item["role"], item["text"]) for item in public]
    if stored_pairs == checkpoint_pairs:
        return stored
    if len(stored) > len(public):
        return stored
    if public:
        return await replace_messages_from_checkpoint(db, chat_id, checkpoint_messages)
    return stored


def escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def make_search_snippet(text: str, query: str, radius: int | None = None) -> str:
    radius = get_settings().search_snippet_radius if radius is None else radius
    compact = " ".join(text.split())
    needle = query.strip()
    if not compact:
        return ""
    if not needle:
        return compact[: radius * 2]
    index = compact.lower().find(needle.lower())
    if index < 0:
        snippet = compact[: radius * 2]
        return f"{snippet}…" if len(compact) > len(snippet) else snippet
    start = max(0, index - radius)
    end = min(len(compact), index + len(needle) + radius)
    snippet = compact[start:end]
    if start > 0:
        snippet = f"…{snippet}"
    if end < len(compact):
        snippet = f"{snippet}…"
    return snippet


async def search_user_messages(
    db: AsyncSession,
    user_id: uuid.UUID,
    query: str,
    limit: int | None = None,
) -> list[tuple[Chat, Message | None]]:
    settings = get_settings()
    hit_limit = settings.search_hit_limit if limit is None else limit
    if hit_limit <= 0:
        return []
    needle = query.strip()
    pattern = f"%{escape_like(needle)}%"
    ranked_messages = (
        select(
            Message.id.label("msg_id"),
            Message.chat_id.label("msg_chat_id"),
            func.row_number()
            .over(
                partition_by=Message.chat_id,
                order_by=Message.seq.desc(),
            )
            .label("rn"),
        )
        .join(Chat, Chat.id == Message.chat_id)
        .where(
            Chat.user_id == user_id,
            Chat.deleted_at.is_(None),
            Message.text.ilike(pattern, escape="\\"),
        )
        .subquery()
    )
    msg_stmt = (
        select(Chat, Message)
        .join(ranked_messages, ranked_messages.c.msg_chat_id == Chat.id)
        .join(Message, Message.id == ranked_messages.c.msg_id)
        .where(ranked_messages.c.rn == 1)
        .order_by(Chat.updated_at.desc())
        .limit(hit_limit)
    )
    hits: list[tuple[Chat, Message | None]] = list((await db.execute(msg_stmt)).all())
    remaining = hit_limit - len(hits)
    if remaining > 0:
        title_stmt = (
            select(Chat)
            .where(
                Chat.user_id == user_id,
                Chat.deleted_at.is_(None),
                Chat.title.ilike(pattern, escape="\\"),
            )
            .order_by(Chat.updated_at.desc())
            .limit(remaining)
        )
        if hits:
            title_stmt = title_stmt.where(~Chat.id.in_([chat.id for chat, _ in hits]))
        for chat in await db.scalars(title_stmt):
            hits.append((chat, None))
    return hits


def _message_text(message: Any) -> str:
    return extract_content_text(getattr(message, "content", ""))


def last_ai_text(messages: list[Any]) -> str:
    for message in reversed(messages):
        if getattr(message, "type", None) in {"ai", "AIMessageChunk"}:
            text = _message_text(message).strip()
            if text:
                return text
    return ""


async def align_cancelled_turn(
    graph: Any,
    config: dict[str, Any],
    previous_messages: list[Any],
    user_text: str,
    partial_reply: str,
) -> list[Any]:
    snapshot = await graph.aget_state(config)
    current = list(snapshot.values.get("messages") or [])
    extras = current[len(previous_messages) :]
    removals = [
        RemoveMessage(id=message.id)
        for message in extras
        if getattr(message, "id", None)
    ]
    if removals:
        await graph.aupdate_state(config, {"messages": removals})
    additions: list[Any] = [HumanMessage(content=user_text)]
    reply = partial_reply.strip() or last_ai_text(extras)
    if reply:
        additions.append(AIMessage(content=reply))
    await graph.aupdate_state(config, {"messages": additions})
    aligned = await graph.aget_state(config)
    return list(aligned.values.get("messages") or [])


async def prune_dangling_tool_calls(
    graph: Any,
    config: dict[str, Any],
    previous_messages: list[Any],
) -> list[Any]:
    """Remove failed-turn extras from the checkpoint if any AI tool_call lacks a ToolMessage."""
    snapshot = await graph.aget_state(config)
    current = list(snapshot.values.get("messages") or [])
    extras = current[len(previous_messages) :]
    if not extras:
        return current

    has_dangling = False
    for idx, msg in enumerate(extras):
        tool_calls = getattr(msg, "tool_calls", None)
        if not tool_calls:
            continue
        requested_ids = [
            call.get("id")
            for call in tool_calls
            if isinstance(call, dict) and call.get("id")
        ]
        answered_ids = {
            getattr(follow, "tool_call_id", None)
            for follow in extras[idx + 1 :]
            if getattr(follow, "type", None) == "tool" and getattr(follow, "tool_call_id", None)
        }
        if not requested_ids or any(call_id not in answered_ids for call_id in requested_ids):
            has_dangling = True
            break

    if not has_dangling:
        return current

    removals = [
        RemoveMessage(id=message.id)
        for message in extras
        if getattr(message, "id", None)
    ]
    if removals:
        await graph.aupdate_state(config, {"messages": removals})
        cleaned = await graph.aget_state(config)
        return list(cleaned.values.get("messages") or [])
    return list(previous_messages)
