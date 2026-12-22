import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.core.locks import chat_advisory_lock, try_chat_advisory_lock
from app.models.user import User
from app.schemas.chat import (
    ChatCreateRequest,
    ChatDetail,
    ChatPublic,
    ChatSearchHit,
    ChatUpdateRequest,
)
from app.services.chats import (
    create_user_chat,
    delete_user_chat,
    get_user_chat,
    list_user_chats,
)
from app.services.folders import get_user_folder
from app.services.messages import (
    list_chat_messages,
    make_search_snippet,
    messages_to_public,
    search_user_messages,
    sync_messages_with_checkpoint,
)

router = APIRouter(prefix="/api/chats", tags=["chats"])


def _graph(request: Request):
    graph = getattr(request.app.state, "graph", None)
    if graph is None:
        raise HTTPException(status_code=503, detail="Граф ещё не готов")
    return graph


@router.get("", response_model=list[ChatPublic])
async def list_chats(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ChatPublic]:
    chats = await list_user_chats(db, user.id)
    return [ChatPublic.model_validate(chat) for chat in chats]


@router.get("/search", response_model=list[ChatSearchHit])
async def search_chats(
    q: str = Query(min_length=1, max_length=200),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ChatSearchHit]:
    rows = await search_user_messages(db, user.id, q)
    return [
        ChatSearchHit(
            chat_id=chat.id,
            title=chat.title,
            message_id=message.id,
            role=message.role,
            text=make_search_snippet(message.text, q),
            snippet=make_search_snippet(message.text, q),
            created_at=message.created_at,
        )
        for chat, message in rows
    ]


@router.post("", response_model=ChatPublic, status_code=status.HTTP_201_CREATED)
async def create_chat(
    payload: ChatCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatPublic:
    chat = await create_user_chat(db, user.id, payload.title)
    return ChatPublic.model_validate(chat)


@router.get("/{chat_id}", response_model=ChatDetail)
async def get_chat(
    chat_id: uuid.UUID,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatDetail:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    generating = False
    async with try_chat_advisory_lock(chat.id) as acquired:
        if acquired:
            snapshot = await _graph(request).aget_state(
                {"configurable": {"thread_id": str(chat.id)}}
            )
            stored = await sync_messages_with_checkpoint(
                db,
                chat.id,
                snapshot.values.get("messages") or [],
            )
        else:
            generating = True
            stored = await list_chat_messages(db, chat.id)
    return ChatDetail(
        **ChatPublic.model_validate(chat).model_dump(),
        messages=messages_to_public(stored),
        generating=generating,
    )


@router.patch("/{chat_id}", response_model=ChatPublic)
async def update_chat(
    chat_id: uuid.UUID,
    payload: ChatUpdateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatPublic:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")
    updates = payload.model_dump(exclude_unset=True)
    if "title" in updates and updates["title"] is not None:
        chat.title = updates["title"].strip() or chat.title
    if "pinned" in updates and updates["pinned"] is not None:
        chat.pinned = updates["pinned"]
    if "folder_id" in updates:
        folder_id = updates["folder_id"]
        if folder_id is not None:
            folder = await get_user_folder(db, user.id, folder_id)
            if folder is None:
                raise HTTPException(status_code=404, detail="Папка не найдена")
        chat.folder_id = folder_id
    await db.commit()
    await db.refresh(chat)
    return ChatPublic.model_validate(chat)


@router.delete("/{chat_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_chat(
    chat_id: uuid.UUID,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    async with chat_advisory_lock(chat.id):
        await delete_user_chat(db, chat)
        checkpointer = getattr(request.app.state, "checkpointer", None)
        if checkpointer is not None and hasattr(checkpointer, "adelete_thread"):
            await checkpointer.adelete_thread(str(chat.id))
