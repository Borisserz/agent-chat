import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessageChunk, BaseMessage
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import cancel_generation
from app.api.deps import get_current_user
from app.core.config import get_settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.locks import chat_advisory_lock
from app.core.rate_limit import enforce_rate_limit
from app.models.user import User
from app.schemas.chat import ChatRequest
from app.services.chats import derive_chat_title, get_user_chat, touch_user_chat
from app.services.messages import (
    add_chat_message,
    align_cancelled_turn,
    replace_messages_from_checkpoint,
    sync_messages_with_checkpoint,
    upsert_streaming_bot_message,
)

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


async def run_graph_stream(
    graph: Any,
    payload: ChatRequest,
    config: dict[str, Any],
    queue: asyncio.Queue,
    cancel_event: asyncio.Event,
) -> None:
    token = cancel_generation.set(cancel_event)
    try:
        async for mode, data in graph.astream(
            {"messages": [{"role": "user", "content": payload.message}]},
            config,
            stream_mode=["messages"],
        ):
            await queue.put((mode, data))
        await queue.put(None)
    except Exception as exc:
        await queue.put(exc)
    finally:
        cancel_generation.reset(token)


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
        cancelled = False
        cancel_persisted = False
        previous_messages: list[Any] = []
        graph_task: asyncio.Task | None = None
        cancel_event = asyncio.Event()
        async with chat_advisory_lock(chat_id):
            async with AsyncSessionLocal() as stream_db:
                live_chat = await get_user_chat(stream_db, user.id, chat_id)
                if live_chat is None:
                    yield sse({"type": "error", "detail": "Чат не найден"})
                    return

                async def persist_cancelled_turn() -> None:
                    nonlocal cancel_persisted
                    if cancel_persisted:
                        return
                    if graph_task is not None:
                        try:
                            await asyncio.shield(graph_task)
                        except Exception:
                            logger.exception("Graph task failed after cancel for chat %s", thread_id)
                    aligned = await asyncio.shield(
                        align_cancelled_turn(
                            graph,
                            config,
                            previous_messages,
                            payload.message,
                            reply,
                        )
                    )
                    await asyncio.shield(
                        replace_messages_from_checkpoint(stream_db, chat_id, aligned)
                    )
                    cancel_persisted = True

                try:
                    snapshot = await graph.aget_state(config)
                    previous_messages = list(snapshot.values.get("messages") or [])
                    await sync_messages_with_checkpoint(
                        stream_db,
                        chat_id,
                        previous_messages,
                    )
                    await add_chat_message(stream_db, chat_id, "user", payload.message)
                    await touch_user_chat(
                        stream_db,
                        live_chat,
                        title=derive_chat_title(payload.message),
                    )

                    yield sse({"type": "chat", "chat_id": thread_id})
                    queue: asyncio.Queue = asyncio.Queue()
                    graph_task = asyncio.create_task(
                        run_graph_stream(graph, payload, config, queue, cancel_event)
                    )
                    last_persist_at = 0.0
                    while True:
                        if await request.is_disconnected():
                            cancelled = True
                            cancel_event.set()
                            break
                        try:
                            item = await asyncio.wait_for(queue.get(), timeout=0.2)
                        except TimeoutError:
                            continue
                        if item is None:
                            completed = True
                            break
                        if isinstance(item, Exception):
                            raise item
                        mode, data = item
                        if mode == "messages":
                            chunk, _metadata = data
                            if isinstance(chunk, AIMessageChunk) and chunk.content:
                                content = (
                                    chunk.content
                                    if isinstance(chunk.content, str)
                                    else str(chunk.content)
                                )
                                reply += content
                                now = time.monotonic()
                                if reply.strip() and now - last_persist_at >= 0.3:
                                    await upsert_streaming_bot_message(
                                        stream_db, chat_id, reply
                                    )
                                    last_persist_at = now
                                yield sse({"type": "message", "content": content})

                    if cancelled:
                        await persist_cancelled_turn()
                        return

                    if graph_task is not None:
                        await asyncio.shield(graph_task)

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
                    cancelled = True
                    cancel_event.set()
                    try:
                        await persist_cancelled_turn()
                    except Exception:
                        logger.exception("Failed to align cancelled chat %s", thread_id)
                    raise
                except Exception:
                    logger.exception("Chat stream failed for chat %s", thread_id)
                    cancel_event.set()
                    if graph_task is not None:
                        try:
                            await asyncio.shield(graph_task)
                        except Exception:
                            logger.exception("Graph task failed for chat %s", thread_id)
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
                finally:
                    if cancelled and not cancel_persisted:
                        try:
                            await persist_cancelled_turn()
                        except Exception:
                            logger.exception("Failed to persist cancelled chat %s", thread_id)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    )
