import asyncio
import json
import logging
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessageChunk, BaseMessage
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import get_settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.locks import chat_advisory_lock
from app.core.rate_limit import enforce_rate_limit
from app.models.user import User
from app.schemas.chat import ChatRequest
from app.services.chats import derive_chat_title, get_user_chat, touch_user_chat
from app.services.messages import add_chat_message, sync_messages_with_checkpoint

router = APIRouter(prefix="/api", tags=["chat"])
logger = logging.getLogger(__name__)


def message_to_dict(message: BaseMessage) -> dict[str, Any]:
    content = message.content if isinstance(message.content, str) else str(message.content)
    return {"type": message.type, "content": content}


def state_to_dict(state: dict[str, Any]) -> dict[str, Any]:
    return {
        "messages": [message_to_dict(message) for message in state.get("messages", [])]
    }


def sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.post("/chat")
async def chat(
    payload: ChatRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    settings = get_settings()
    await enforce_rate_limit(
        db,
        f"chat:{user.id}",
        settings.chat_rate_limit,
        settings.chat_rate_window_seconds,
    )

    chat_row = await get_user_chat(db, user.id, payload.chat_id)
    if chat_row is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    graph = getattr(request.app.state, "graph", None)
    if graph is None:
        raise HTTPException(status_code=503, detail="Граф ещё не готов")

    thread_id = str(chat_row.id)
    chat_id = chat_row.id
    config = {"configurable": {"thread_id": thread_id}}

    async def events() -> AsyncIterator[str]:
        reply = ""
        completed = False
        async with chat_advisory_lock(chat_id):
            async with AsyncSessionLocal() as stream_db:
                live_chat = await get_user_chat(stream_db, user.id, chat_id)
                if live_chat is None:
                    yield sse({"type": "error", "detail": "Чат не найден"})
                    return
                try:
                    snapshot = await graph.aget_state(config)
                    await sync_messages_with_checkpoint(
                        stream_db,
                        chat_id,
                        snapshot.values.get("messages") or [],
                    )
                    await add_chat_message(stream_db, chat_id, "user", payload.message)
                    await touch_user_chat(
                        stream_db,
                        live_chat,
                        title=derive_chat_title(payload.message),
                    )

                    yield sse({"type": "chat", "chat_id": thread_id})
                    stream = graph.astream(
                        {"messages": [{"role": "user", "content": payload.message}]},
                        config,
                        stream_mode=["messages", "values"],
                    )
                    async for mode, data in stream:
                        if await request.is_disconnected():
                            aclose = getattr(stream, "aclose", None)
                            if aclose is not None:
                                await aclose()
                            break
                        if mode == "messages":
                            chunk, _metadata = data
                            if isinstance(chunk, AIMessageChunk) and chunk.content:
                                content = (
                                    chunk.content
                                    if isinstance(chunk.content, str)
                                    else str(chunk.content)
                                )
                                reply += content
                                yield sse({"type": "message", "content": content})
                        elif mode == "values":
                            yield sse({"type": "state", "state": state_to_dict(data)})
                    else:
                        completed = True

                    snapshot = await graph.aget_state(config)
                    await sync_messages_with_checkpoint(
                        stream_db,
                        chat_id,
                        snapshot.values.get("messages") or [],
                    )
                    if completed:
                        checkpointer = getattr(request.app.state, "checkpointer", None)
                        if checkpointer is not None and hasattr(checkpointer, "aprune"):
                            try:
                                await checkpointer.aprune([thread_id], strategy="keep_latest")
                            except Exception:
                                logger.exception("Failed to prune checkpoints for chat %s", thread_id)
                        yield sse({"type": "done"})
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Chat stream failed for chat %s", thread_id)
                    try:
                        snapshot = await graph.aget_state(config)
                        await sync_messages_with_checkpoint(
                            stream_db,
                            chat_id,
                            snapshot.values.get("messages") or [],
                        )
                    except Exception:
                        logger.exception("Failed to resync messages for chat %s", thread_id)
                    yield sse({"type": "error", "detail": "Не удалось получить ответ модели"})

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    )
