import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import checkpoint_messages_to_public
from app.models.chat import Chat
from app.models.message import Message


async def list_chat_messages(db: AsyncSession, chat_id: uuid.UUID) -> list[Message]:
    result = await db.scalars(
        select(Message)
        .where(Message.chat_id == chat_id)
        .order_by(Message.seq.asc(), Message.created_at.asc(), Message.id.asc())
    )
    return list(result)


def messages_to_public(messages: list[Message]) -> list[dict[str, str]]:
    return [
        {"id": str(message.id), "role": message.role, "text": message.text}
        for message in messages
        if message.role in {"user", "bot"}
    ]


async def add_chat_message(
    db: AsyncSession,
    chat_id: uuid.UUID,
    role: str,
    text: str,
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
    await db.commit()
    await db.refresh(message)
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


async def search_user_messages(
    db: AsyncSession,
    user_id: uuid.UUID,
    query: str,
    limit: int = 30,
) -> list[tuple[Chat, Message]]:
    pattern = f"%{query.strip()}%"
    result = await db.execute(
        select(Chat, Message)
        .join(Message, Message.chat_id == Chat.id)
        .where(Chat.user_id == user_id, Message.text.ilike(pattern))
        .order_by(Message.created_at.desc())
        .limit(limit)
    )
    return list(result.all())
