import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.routers.chat import sse_response, stream_generation
from app.core.config import get_settings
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
    get_user_chat,
    list_user_chats,
    soft_delete_user_chat,
)
from app.services.folders import get_user_folder
from app.services.generation import GenerationHub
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


def _hub(request: Request) -> GenerationHub:
    hub = getattr(request.app.state, "generations", None)
    if hub is None:
        raise HTTPException(status_code=503, detail="Генерация ещё не готова")
    return hub


@router.get("", response_model=list[ChatPublic])
async def list_chats(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ChatPublic]:
    chats = await list_user_chats(db, user.id)
    return [ChatPublic.model_validate(chat) for chat in chats]


@router.get("/search", response_model=list[ChatSearchHit])
async def search_chats(
    q: str = Query(min_length=1),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ChatSearchHit]:
    settings = get_settings()
    query = q.strip()
    if not query:
        raise HTTPException(status_code=422, detail="Пустой поисковый запрос")
    if len(query) > settings.search_query_max_length:
        raise HTTPException(
            status_code=422,
            detail=f"Поисковый запрос длиннее {settings.search_query_max_length} символов",
        )
    rows = await search_user_messages(db, user.id, query)
    hits: list[ChatSearchHit] = []
    for chat, message in rows:
        source = message.text if message is not None else chat.title
        snippet = make_search_snippet(source, query)
        hits.append(
            ChatSearchHit(
                chat_id=chat.id,
                title=chat.title,
                message_id=message.id if message is not None else chat.id,
                role=message.role if message is not None else "user",
                text=snippet,
                snippet=snippet,
                created_at=message.created_at if message is not None else chat.updated_at,
            )
        )
    return hits


@router.post("", response_model=ChatPublic, status_code=status.HTTP_201_CREATED)
async def create_chat(
    payload: ChatCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatPublic:
    settings = get_settings()
    title = payload.title
    if title is not None and len(title.strip()) > settings.chat_title_max_length:
        raise HTTPException(
            status_code=422,
            detail=f"Название чата длиннее {settings.chat_title_max_length} символов",
        )
    chat = await create_user_chat(db, user.id, title)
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

    generating = _hub(request).is_generating(chat.id)
    if generating:
        stored = await list_chat_messages(db, chat.id)
    else:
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


@router.get("/{chat_id}/stream")
async def stream_chat(
    chat_id: uuid.UUID,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")
    hub = _hub(request)
    generation = hub.get(chat.id)
    if generation is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    return sse_response(stream_generation(hub, generation, request))


@router.post("/{chat_id}/stop")
async def stop_chat(
    chat_id: uuid.UUID,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, bool]:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")
    stopped = await _hub(request).stop(chat.id)
    return {"ok": True, "stopped": stopped}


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
    settings = get_settings()
    updates = payload.model_dump(exclude_unset=True)
    if "title" in updates and updates["title"] is not None:
        title = updates["title"].strip()
        if len(title) > settings.chat_title_max_length:
            raise HTTPException(
                status_code=422,
                detail=f"Название чата длиннее {settings.chat_title_max_length} символов",
            )
        chat.title = title or chat.title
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

    await _hub(request).stop(chat.id)
    async with chat_advisory_lock(chat.id):
        await soft_delete_user_chat(db, chat, user.id)
