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


async def list_user_chats(db: AsyncSession, user_id: uuid.UUID) -> list[Chat]:
    result = await db.scalars(
        select(Chat)
        .where(Chat.user_id == user_id)
        .order_by(Chat.pinned.desc(), Chat.updated_at.desc())
    )
    return list(result)


async def get_user_chat(db: AsyncSession, user_id: uuid.UUID, chat_id: uuid.UUID) -> Chat | None:
    return await db.scalar(
        select(Chat).where(Chat.id == chat_id, Chat.user_id == user_id)
    )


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


async def delete_user_chat(db: AsyncSession, chat: Chat) -> None:
    await db.delete(chat)
    await db.commit()
