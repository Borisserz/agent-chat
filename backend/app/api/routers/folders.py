import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import get_settings
from app.core.database import get_db
from app.models.user import User
from app.schemas.chat import FolderCreateRequest, FolderPublic, FolderUpdateRequest
from app.services.folders import (
    create_user_folder,
    delete_user_folder,
    find_user_folder_by_name,
    get_user_folder,
    list_user_folders,
    normalize_folder_name,
    rename_user_folder,
)

router = APIRouter(prefix="/api/folders", tags=["folders"])


@router.get("", response_model=list[FolderPublic])
async def list_folders(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[FolderPublic]:
    folders = await list_user_folders(db, user.id)
    return [FolderPublic.model_validate(folder) for folder in folders]


@router.post("", response_model=FolderPublic, status_code=status.HTTP_201_CREATED)
async def create_folder(
    payload: FolderCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> FolderPublic:
    name = normalize_folder_name(payload.name)
    if not name:
        raise HTTPException(status_code=400, detail="Название папки пустое")
    if len(name) > get_settings().folder_name_max_length:
        raise HTTPException(
            status_code=422,
            detail=f"Название папки длиннее {get_settings().folder_name_max_length} символов",
        )
    existing = await find_user_folder_by_name(db, user.id, name)
    if existing is not None:
        raise HTTPException(status_code=409, detail="Папка с таким названием уже есть")
    try:
        folder = await create_user_folder(db, user.id, name)
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail="Папка с таким названием уже есть") from exc
    return FolderPublic.model_validate(folder)


@router.patch("/{folder_id}", response_model=FolderPublic)
async def update_folder(
    folder_id: uuid.UUID,
    payload: FolderUpdateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> FolderPublic:
    folder = await get_user_folder(db, user.id, folder_id)
    if folder is None:
        raise HTTPException(status_code=404, detail="Папка не найдена")

    name = normalize_folder_name(payload.name)
    if not name:
        raise HTTPException(status_code=400, detail="Название папки пустое")
    if len(name) > get_settings().folder_name_max_length:
        raise HTTPException(
            status_code=422,
            detail=f"Название папки длиннее {get_settings().folder_name_max_length} символов",
        )
    existing = await find_user_folder_by_name(db, user.id, name, exclude_id=folder.id)
    if existing is not None:
        raise HTTPException(status_code=409, detail="Папка с таким названием уже есть")

    try:
        folder = await rename_user_folder(db, folder, name)
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail="Папка с таким названием уже есть") from exc
    return FolderPublic.model_validate(folder)


@router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(
    folder_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    folder = await get_user_folder(db, user.id, folder_id)
    if folder is None:
        raise HTTPException(status_code=404, detail="Папка не найдена")
    await delete_user_folder(db, folder)
