import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.user_context import build_user_context_block
from app.api.deps import get_current_user, get_generation_hub, get_graph
from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limit import enforce_rate_limit
from app.models.user import User
from app.schemas.chat import ChatRequest
from app.services.chats import get_user_chat
from app.services.documents.service import (
    DocumentServiceError,
    derive_title_from_filename,
    validate_and_bind_documents,
)
from app.services.generation import ChatGeneration, GenerationHub, GenerationStartError

router = APIRouter(prefix="/api", tags=["chat"])


async def stream_generation(
    hub: GenerationHub,
    generation: ChatGeneration,
    request: Request,
) -> AsyncIterator[str]:
    queue = hub.subscribe(generation)
    try:
        while True:
            if await request.is_disconnected():
                break
            try:
                item = await asyncio.wait_for(queue.get(), timeout=0.2)
            except TimeoutError:
                if generation.finished.is_set() and queue.empty():
                    break
                continue
            if item is None:
                break
            yield item
            if isinstance(item, str):
                try:
                    payload = json.loads(item.removeprefix("data:").strip())
                except json.JSONDecodeError:
                    payload = {}
                if payload.get("type") in {"done", "error"}:
                    break
    finally:
        hub.unsubscribe(generation, queue)


def sse_response(iterator: AsyncIterator[str]) -> StreamingResponse:
    return StreamingResponse(
        iterator,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    )


def _default_attachment_prompt(docs: list[Any]) -> str:
    kinds = {doc.kind for doc in docs}
    if kinds == {"image"}:
        if len(docs) == 1:
            return "Опиши и проанализируй прикреплённое изображение."
        return "Опиши и проанализируй прикреплённые изображения."
    if kinds == {"document", "image"}:
        return "Проанализируй прикреплённые файлы."
    return "Проанализируй прикреплённые документы."


@router.post("/chat")
async def chat(
    payload: ChatRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    hub: GenerationHub = Depends(get_generation_hub),
    graph: Any = Depends(get_graph),
) -> StreamingResponse:
    settings = get_settings()
    raw_message = payload.message.strip()
    document_ids = list(dict.fromkeys(payload.document_ids))
    if not raw_message and not document_ids:
        raise HTTPException(status_code=422, detail="Сообщение не может быть пустым")
    if len(raw_message) > settings.message_max_length:
        raise HTTPException(
            status_code=422,
            detail=f"Сообщение длиннее {settings.message_max_length} символов",
        )

    await enforce_rate_limit(
        db,
        f"chat:{user.id}",
        settings.chat_rate_limit,
        settings.chat_rate_window_seconds,
    )

    chat_row = await get_user_chat(db, user.id, payload.chat_id)
    if chat_row is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    validated_docs = []
    if document_ids:
        try:
            validated_docs = await validate_and_bind_documents(
                db,
                user_id=user.id,
                chat_id=chat_row.id,
                document_ids=document_ids,
                message_seq=None,
            )
        except DocumentServiceError as exc:
            raise HTTPException(status_code=exc.http_status, detail=exc.message) from exc

    message = raw_message or _default_attachment_prompt(validated_docs)
    title_override = (
        derive_title_from_filename(validated_docs[0].original_filename)
        if not raw_message and validated_docs
        else None
    )

    if await hub.is_generating(chat_row.id):
        raise HTTPException(status_code=409, detail="В этом чате уже пишется ответ")

    try:
        generation = await hub.start(
            chat_id=chat_row.id,
            user_id=user.id,
            message=message,
            graph=graph,
            checkpointer=getattr(request.app.state, "checkpointer", None),
            user_context=build_user_context_block(
                name=user.name,
                email=user.email,
                role=user.role,
            ),
            user_system_prompt=(user.system_prompt or "").strip(),
            document_ids=document_ids,
            title_override=title_override,
        )
    except GenerationStartError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except RuntimeError as exc:
        detail = str(exc)
        status_code = 404 if detail == "Чат не найден" else 503
        raise HTTPException(status_code=status_code, detail=detail) from exc

    await db.rollback()
    return sse_response(stream_generation(hub, generation, request))
