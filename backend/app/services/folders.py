import uuid
from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.folder import Folder


def normalize_folder_name(name: str) -> str:
    return " ".join(name.split()).strip()[:40]


async def list_user_folders(db: AsyncSession, user_id: uuid.UUID) -> list[Folder]:
    result = await db.scalars(
        select(Folder).where(Folder.user_id == user_id).order_by(Folder.name.asc())
    )
    return list(result)


async def get_user_folder(
    db: AsyncSession,
    user_id: uuid.UUID,
    folder_id: uuid.UUID,
) -> Folder | None:
    return await db.scalar(
        select(Folder).where(Folder.id == folder_id, Folder.user_id == user_id)
    )


async def find_user_folder_by_name(
    db: AsyncSession,
    user_id: uuid.UUID,
    name: str,
    *,
    exclude_id: uuid.UUID | None = None,
) -> Folder | None:
    stmt = select(Folder).where(
        Folder.user_id == user_id,
        func.lower(Folder.name) == name.lower(),
    )
    if exclude_id is not None:
        stmt = stmt.where(Folder.id != exclude_id)
    return await db.scalar(stmt)


async def create_user_folder(db: AsyncSession, user_id: uuid.UUID, name: str) -> Folder:
    folder = Folder(
        user_id=user_id,
        name=normalize_folder_name(name),
        created_at=datetime.now(timezone.utc),
    )
    db.add(folder)
    await db.commit()
    await db.refresh(folder)
    return folder


async def rename_user_folder(db: AsyncSession, folder: Folder, name: str) -> Folder:
    folder.name = normalize_folder_name(name)
    await db.commit()
    await db.refresh(folder)
    return folder


async def delete_user_folder(db: AsyncSession, folder: Folder) -> None:
    await db.delete(folder)
    await db.commit()
