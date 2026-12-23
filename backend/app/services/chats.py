import uuid
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.chat import Chat


def derive_chat_title(text: str) -> str:
    one_line = " ".join(text.split()).strip()
    if not one_line:
        return "Новый чат"
    if len(one_line) <= 48:
        return one_line
    return f"{one_line[:47].rstrip()}…"


def _active_chat_filters(user_id: uuid.UUID):
    return Chat.user_id == user_id, Chat.deleted_at.is_(None)


async def list_user_chats(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    limit: int | None = None,
    cursor: uuid.UUID | None = None,
) -> tuple[list[Chat], str | None]:
    result = await db.scalars(
        select(Chat)
        .where(*_active_chat_filters(user_id))
        .order_by(Chat.pinned.desc(), Chat.updated_at.desc(), Chat.id.desc())
    )
    chats = list(result)
    if cursor is not None:
        start = 0
        for index, chat in enumerate(chats):
            if chat.id == cursor:
                start = index + 1
                break
        chats = chats[start:]
    next_cursor = None
    if limit is not None and len(chats) > limit:
        chats = chats[:limit]
        next_cursor = str(chats[-1].id) if chats else None
    return chats, next_cursor


async def get_user_chat(db: AsyncSession, user_id: uuid.UUID, chat_id: uuid.UUID) -> Chat | None:
    return await db.scalar(
        select(Chat).where(
            Chat.id == chat_id,
            *_active_chat_filters(user_id),
        )
    )


async def get_chat_by_id(db: AsyncSession, chat_id: uuid.UUID) -> Chat | None:
    return await db.get(Chat, chat_id)


async def list_user_chats_for_admin(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    limit: int | None = None,
    cursor: uuid.UUID | None = None,
) -> tuple[list[Chat], str | None]:
    result = await db.scalars(
        select(Chat)
        .where(Chat.user_id == user_id)
        .order_by(Chat.deleted_at.is_(None).desc(), Chat.updated_at.desc(), Chat.id.desc())
    )
    chats = list(result)
    if cursor is not None:
        start = 0
        for index, chat in enumerate(chats):
            if chat.id == cursor:
                start = index + 1
                break
        chats = chats[start:]
    next_cursor = None
    if limit is not None and len(chats) > limit:
        chats = chats[:limit]
        next_cursor = str(chats[-1].id) if chats else None
    return chats, next_cursor


async def create_user_chat(
    db: AsyncSession,
    user_id: uuid.UUID,
    title: str | None = None,
) -> Chat:
    now = datetime.now(timezone.utc)
    chat = Chat(
        user_id=user_id,
        title=(title or "Новый чат").strip() or "Новый чат",
        created_at=now,
        updated_at=now,
    )
    db.add(chat)
    await db.commit()
    await db.refresh(chat)
    return chat


async def touch_user_chat(
    db: AsyncSession,
    chat: Chat,
    *,
    title: str | None = None,
) -> Chat:
    if title and chat.title == "Новый чат":
        chat.title = title
    chat.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(chat)
    return chat


async def restore_user_chat(db: AsyncSession, chat: Chat) -> Chat:
    chat.deleted_at = None
    chat.deleted_by = None
    chat.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(chat)
    return chat


async def soft_delete_user_chat(
    db: AsyncSession,
    chat: Chat,
    deleted_by: uuid.UUID,
) -> Chat:
    now = datetime.now(timezone.utc)
    chat.deleted_at = now
    chat.deleted_by = deleted_by
    chat.updated_at = now
    await db.commit()
    await db.refresh(chat)
    return chat


async def list_expired_deleted_chats(
    db: AsyncSession,
    cutoff: datetime,
) -> list[Chat]:
    result = await db.scalars(
        select(Chat).where(
            Chat.deleted_at.is_not(None),
            Chat.deleted_at < cutoff,
        )
    )
    return list(result)


async def delete_user_chat(db: AsyncSession, chat: Chat) -> None:
    await db.delete(chat)
    await db.commit()
