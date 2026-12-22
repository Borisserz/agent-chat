import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limit import enforce_rate_limit
from app.models.user import User
from app.schemas.chat import ChatRequest
from app.services.chats import get_user_chat
from app.services.generation import ChatGeneration, GenerationHub, sse

router = APIRouter(prefix="/api", tags=["chat"])


def _hub(request: Request) -> GenerationHub:
    hub = getattr(request.app.state, "generations", None)
    if hub is None:
        raise HTTPException(status_code=503, detail="Генерация ещё не готова")
    return hub


def _graph(request: Request) -> Any:
    graph = getattr(request.app.state, "graph", None)
    if graph is None:
        raise HTTPException(status_code=503, detail="Граф ещё не готов")
    return graph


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


@router.post("/chat")
async def chat(
    payload: ChatRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    settings = get_settings()
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=422, detail="Сообщение не может быть пустым")
    if len(message) > settings.message_max_length:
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

    hub = _hub(request)
    if hub.is_generating(chat_row.id):
        raise HTTPException(status_code=409, detail="В этом чате уже пишется ответ")

    try:
        generation = await hub.start(
            chat_id=chat_row.id,
            user_id=user.id,
            message=message,
            graph=_graph(request),
            checkpointer=getattr(request.app.state, "checkpointer", None),
        )
    except RuntimeError as exc:
        detail = str(exc)
        status = 404 if detail == "Чат не найден" else 503
        raise HTTPException(status_code=status, detail=detail) from exc

    return sse_response(stream_generation(hub, generation, request))
