import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_generation_hub, get_graph
from app.api.routers.chat import sse_response, stream_generation
from app.core.config import get_settings
from app.core.database import get_db
from app.core.locks import chat_advisory_lock, try_chat_advisory_lock
from app.core.pagination import clamp_limit
from app.core.runtime import get_runtime
from app.models.user import User
from app.schemas.chat import (
    ChatCreateRequest,
    ChatDetail,
    ChatPublic,
    ChatSearchHit,
    ChatUpdateRequest,
)
from app.schemas.document import DocumentPublic, document_to_public
from app.services.chats import (
    create_user_chat,
    get_user_chat,
    list_user_chats,
    soft_delete_user_chat,
)
from app.services.documents.service import (
    effective_document_context_budget,
    list_chat_documents,
    select_vision_images,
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
from app.services.usage import context_tokens_for_messages, last_chat_usage

router = APIRouter(prefix="/api/chats", tags=["chats"])


def _set_next_cursor(response: Response, cursor: str | None) -> None:
    if cursor:
        response.headers["X-Next-Cursor"] = cursor


async def _chat_detail(
    db: AsyncSession,
    chat,
    stored,
    generating: bool,
    *,
    next_message_cursor: int | None = None,
) -> ChatDetail:
    usage = await last_chat_usage(db, chat.id)
    docs = await list_chat_documents(db, chat.id)
    public_docs = [document_to_public(doc) for doc in docs]
    docs_by_seq: dict[int, list[DocumentPublic]] = {}
    for doc_pub in public_docs:
        if doc_pub.message_seq is not None:
            docs_by_seq.setdefault(doc_pub.message_seq, []).append(doc_pub)
    context_tokens = context_tokens_for_messages(stored, usage)
    if not context_tokens and docs:
        base = get_settings()
        doc_budget = effective_document_context_budget(
            base.document_context_max_tokens,
            get_runtime().model_context_window,
        )
        ready_docs = [doc for doc in docs if doc.status == "ready"]
        text_tokens = sum(doc.token_estimate for doc in ready_docs if doc.kind != "image")
        image_docs = [doc for doc in ready_docs if doc.kind == "image"]
        selected_images, _ = select_vision_images(image_docs, base.vision_max_images_per_turn)
        image_tokens = sum(doc.token_estimate for doc in selected_images)
        context_tokens = min(text_tokens + image_tokens, doc_budget)
    return ChatDetail(
        **ChatPublic.model_validate(chat).model_dump(),
        messages=messages_to_public(stored, docs_by_seq=docs_by_seq),
        documents=public_docs,
        generating=generating,
        last_prompt_tokens=usage.prompt_tokens if usage else None,
        last_completion_tokens=usage.completion_tokens if usage else None,
        last_total_tokens=usage.total_tokens if usage else None,
        context_tokens=context_tokens,
        next_message_cursor=next_message_cursor,
    )


@router.get("", response_model=list[ChatPublic])
async def list_chats(
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    limit: int | None = Query(default=None, ge=1, le=200),
    cursor: uuid.UUID | None = Query(default=None),
) -> list[ChatPublic]:
    chats, next_cursor = await list_user_chats(
        db,
        user.id,
        limit=clamp_limit(limit),
        cursor=cursor,
    )
    _set_next_cursor(response, next_cursor)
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
        role = message.role if message is not None and message.role in {"user", "bot"} else None
        hits.append(
            ChatSearchHit(
                chat_id=chat.id,
                title=chat.title,
                message_id=message.id if message is not None else None,
                message_seq=message.seq if message is not None else None,
                role=role,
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
    hub: GenerationHub = Depends(get_generation_hub),
    graph: Any = Depends(get_graph),
    limit: int | None = Query(default=None, ge=1, le=500),
    cursor: int | None = Query(default=None, ge=0),
) -> ChatDetail:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    generating = await hub.is_generating(chat.id)
    if generating:
        stored = await list_chat_messages(db, chat.id, after_seq=cursor)
    else:
        async with try_chat_advisory_lock(chat.id) as acquired:
            if acquired:
                snapshot = await graph.aget_state(
                    {"configurable": {"thread_id": str(chat.id)}}
                )
                stored = await sync_messages_with_checkpoint(
                    db,
                    chat.id,
                    snapshot.values.get("messages") or [],
                )
                if cursor is not None:
                    stored = [item for item in stored if item.seq > cursor]
            else:
                generating = True
                stored = await list_chat_messages(db, chat.id, after_seq=cursor)
    page_limit = clamp_limit(limit, default_max=500)
    next_message_cursor = None
    if page_limit is not None and len(stored) > page_limit:
        stored = stored[:page_limit]
        next_message_cursor = stored[-1].seq if stored else None
    return await _chat_detail(
        db,
        chat,
        stored,
        generating,
        next_message_cursor=next_message_cursor,
    )


@router.get("/{chat_id}/stream")
async def stream_chat(
    chat_id: uuid.UUID,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    hub: GenerationHub = Depends(get_generation_hub),
):
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")
    generation = hub.get(chat.id)
    if generation is not None:
        return sse_response(stream_generation(hub, generation, request))
    if await hub.is_generating(chat.id):
        return sse_response(hub.stream_remote(chat.id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{chat_id}/stop")
async def stop_chat(
    chat_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    hub: GenerationHub = Depends(get_generation_hub),
) -> dict[str, bool]:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")
    stopped = await hub.stop(chat.id)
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
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    hub: GenerationHub = Depends(get_generation_hub),
) -> None:
    chat = await get_user_chat(db, user.id, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    await hub.stop(chat.id)
    async with chat_advisory_lock(chat.id):
        await soft_delete_user_chat(db, chat, user.id)
