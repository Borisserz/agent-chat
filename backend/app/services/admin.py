import uuid

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.chat import Chat
from app.models.user import User
from app.schemas.admin import AdminUserPublic


async def list_users_for_admin(
    db: AsyncSession,
    *,
    limit: int | None = None,
    cursor: uuid.UUID | None = None,
) -> tuple[list[AdminUserPublic], str | None]:
    result = await db.execute(
        select(
            User,
            func.count(Chat.id).label("chat_count"),
            func.coalesce(
                func.sum(case((Chat.deleted_at.is_(None), 1), else_=0)),
                0,
            ).label("active_chat_count"),
            func.coalesce(
                func.sum(case((Chat.deleted_at.is_not(None), 1), else_=0)),
                0,
            ).label("deleted_chat_count"),
            func.max(Chat.updated_at).label("last_active_at"),
        )
        .outerjoin(Chat, Chat.user_id == User.id)
        .group_by(User.id)
        .order_by(User.created_at.asc(), User.id.asc())
    )
    users: list[AdminUserPublic] = []
    for user, chat_count, active_chat_count, deleted_chat_count, last_active_at in result.all():
        payload = AdminUserPublic.model_validate(user)
        users.append(
            payload.model_copy(
                update={
                    "chat_count": int(chat_count or 0),
                    "active_chat_count": int(active_chat_count or 0),
                    "deleted_chat_count": int(deleted_chat_count or 0),
                    "last_active_at": last_active_at,
                }
            )
        )
    if cursor is not None:
        start = 0
        for index, item in enumerate(users):
            if item.id == cursor:
                start = index + 1
                break
        users = users[start:]
    next_cursor = None
    if limit is not None and len(users) > limit:
        users = users[:limit]
        next_cursor = str(users[-1].id) if users else None
    return users, next_cursor


async def get_user_for_admin(db: AsyncSession, user_id: uuid.UUID) -> User | None:
    return await db.get(User, user_id)
