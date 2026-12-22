"""In-process chat generation that survives client disconnects."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import AIMessageChunk

from app.agent.graph import cancel_generation
from app.core.database import AsyncSessionLocal
from app.core.locks import chat_advisory_lock
from app.core.runtime import get_runtime
from app.services.chats import derive_chat_title, get_user_chat, touch_user_chat
from app.services.messages import (
    add_chat_message,
    align_cancelled_turn,
    replace_messages_from_checkpoint,
    sync_messages_with_checkpoint,
    upsert_streaming_bot_message,
)
from app.services.usage import record_token_usage, usage_from_message

logger = logging.getLogger(__name__)


def sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@dataclass
class ChatGeneration:
    chat_id: uuid.UUID
    user_id: uuid.UUID
    message: str
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    finished: asyncio.Event = field(default_factory=asyncio.Event)
    subscribers: list[asyncio.Queue] = field(default_factory=list)
    events: list[str] = field(default_factory=list)
    reply: str = ""
    error: str | None = None
    start_error: str | None = None
    task: asyncio.Task | None = None


class GenerationHub:
    """Track live generations for this backend process."""

    def __init__(self) -> None:
        self._items: dict[uuid.UUID, ChatGeneration] = {}
        self._guard = asyncio.Lock()

    def get(self, chat_id: uuid.UUID) -> ChatGeneration | None:
        item = self._items.get(chat_id)
        if item is None or item.finished.is_set():
            return None
        return item

    def is_generating(self, chat_id: uuid.UUID) -> bool:
        return self.get(chat_id) is not None

    async def start(
        self,
        *,
        chat_id: uuid.UUID,
        user_id: uuid.UUID,
        message: str,
        graph: Any,
        checkpointer: Any,
    ) -> ChatGeneration:
        async with self._guard:
            current = self.get(chat_id)
            if current is not None:
                raise RuntimeError("generation already running")
            generation = ChatGeneration(chat_id=chat_id, user_id=user_id, message=message)
            self._items[chat_id] = generation
            generation.task = asyncio.create_task(
                self._run(generation, graph, checkpointer),
                name=f"chat-generation-{chat_id}",
            )
        await generation.ready.wait()
        if generation.start_error:
            async with self._guard:
                self._items.pop(chat_id, None)
            raise RuntimeError(generation.start_error)
        return generation

    async def stop(self, chat_id: uuid.UUID) -> bool:
        generation = self.get(chat_id)
        if generation is None:
            return False
        generation.cancel_event.set()
        if generation.task is not None:
            try:
                await asyncio.shield(generation.task)
            except Exception:
                logger.exception("Generation stop failed for chat %s", chat_id)
        return True

    def subscribe(self, generation: ChatGeneration) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue()
        for item in generation.events:
            queue.put_nowait(item)
        generation.subscribers.append(queue)
        return queue

    def unsubscribe(self, generation: ChatGeneration, queue: asyncio.Queue) -> None:
        if queue in generation.subscribers:
            generation.subscribers.remove(queue)

    async def _publish(self, generation: ChatGeneration, item: Any) -> None:
        if isinstance(item, str):
            generation.events.append(item)
        for queue in list(generation.subscribers):
            await queue.put(item)

    async def _run(self, generation: ChatGeneration, graph: Any, checkpointer: Any) -> None:
        settings = get_runtime()
        chat_id = generation.chat_id
        usage_tuple = None
        thread_id = str(chat_id)
        config = {"configurable": {"thread_id": thread_id}}
        previous_messages: list[Any] = []
        graph_task: asyncio.Task | None = None
        cancelled = False
        completed = False
        token = cancel_generation.set(generation.cancel_event)
        try:
            async with chat_advisory_lock(chat_id):
                async with AsyncSessionLocal() as stream_db:
                    live_chat = await get_user_chat(stream_db, generation.user_id, chat_id)
                    if live_chat is None:
                        generation.start_error = "Чат не найден"
                        generation.ready.set()
                        return

                    snapshot = await graph.aget_state(config)
                    previous_messages = list(snapshot.values.get("messages") or [])
                    await sync_messages_with_checkpoint(
                        stream_db,
                        chat_id,
                        previous_messages,
                    )
                    await add_chat_message(stream_db, chat_id, "user", generation.message)
                    await touch_user_chat(
                        stream_db,
                        live_chat,
                        title=derive_chat_title(generation.message),
                    )
                    generation.ready.set()
                    await self._publish(generation, sse({"type": "chat", "chat_id": thread_id}))

                    queue: asyncio.Queue = asyncio.Queue()
                    graph_task = asyncio.create_task(
                        _run_graph_stream(graph, generation.message, config, queue, generation.cancel_event)
                    )
                    last_persist_at = 0.0
                    while True:
                        if generation.cancel_event.is_set():
                            cancelled = True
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
                        if mode != "messages":
                            continue
                        chunk, _metadata = data
                        extracted = usage_from_message(chunk)
                        if extracted is not None:
                            usage_tuple = extracted
                        if isinstance(chunk, AIMessageChunk) and chunk.content:
                            content = (
                                chunk.content
                                if isinstance(chunk.content, str)
                                else str(chunk.content)
                            )
                            generation.reply += content
                            now = time.monotonic()
                            if (
                                generation.reply.strip()
                                and now - last_persist_at >= settings.stream_persist_interval_seconds
                            ):
                                await upsert_streaming_bot_message(
                                    stream_db, chat_id, generation.reply
                                )
                                last_persist_at = now
                            await self._publish(
                                generation, sse({"type": "message", "content": content})
                            )

                    if cancelled:
                        if graph_task is not None:
                            try:
                                await asyncio.shield(graph_task)
                            except Exception:
                                logger.exception("Graph task failed after cancel for chat %s", thread_id)
                        aligned = await align_cancelled_turn(
                            graph,
                            config,
                            previous_messages,
                            generation.message,
                            generation.reply,
                        )
                        await replace_messages_from_checkpoint(stream_db, chat_id, aligned)
                        await record_token_usage(
                            stream_db,
                            user_id=generation.user_id,
                            chat_id=chat_id,
                            chat_title=live_chat.title,
                            prompt_text=generation.message,
                            completion_text=generation.reply,
                            usage=usage_tuple,
                        )
                        await self._publish(generation, sse({"type": "done"}))
                        return

                    if graph_task is not None:
                        await asyncio.shield(graph_task)

                    snapshot = await graph.aget_state(config)
                    final_messages = snapshot.values.get("messages") or []
                    await sync_messages_with_checkpoint(
                        stream_db,
                        chat_id,
                        final_messages,
                    )
                    if usage_tuple is None and final_messages:
                        usage_tuple = usage_from_message(final_messages[-1])
                    await record_token_usage(
                        stream_db,
                        user_id=generation.user_id,
                        chat_id=chat_id,
                        chat_title=live_chat.title,
                        prompt_text=generation.message,
                        completion_text=generation.reply,
                        usage=usage_tuple,
                    )
                    if completed and checkpointer is not None and hasattr(checkpointer, "aprune"):
                        try:
                            await checkpointer.aprune([thread_id], strategy="keep_latest")
                        except Exception:
                            logger.exception("Failed to prune checkpoints for chat %s", thread_id)
                    await self._publish(generation, sse({"type": "done"}))
        except Exception:
            logger.exception("Chat generation failed for chat %s", thread_id)
            generation.cancel_event.set()
            generation.error = "Не удалось получить ответ модели"
            if not generation.ready.is_set():
                generation.start_error = generation.error
                generation.ready.set()
            if graph_task is not None:
                try:
                    await asyncio.shield(graph_task)
                except Exception:
                    logger.exception("Graph task failed for chat %s", thread_id)
            try:
                async with AsyncSessionLocal() as stream_db:
                    snapshot = await graph.aget_state(config)
                    await sync_messages_with_checkpoint(
                        stream_db,
                        chat_id,
                        snapshot.values.get("messages") or [],
                    )
            except Exception:
                logger.exception("Failed to resync messages for chat %s", thread_id)
            await self._publish(generation, sse({"type": "error", "detail": generation.error}))
        finally:
            cancel_generation.reset(token)
            generation.finished.set()
            async with self._guard:
                current = self._items.get(chat_id)
                if current is generation:
                    self._items.pop(chat_id, None)


async def _run_graph_stream(
    graph: Any,
    message: str,
    config: dict[str, Any],
    queue: asyncio.Queue,
    cancel_event: asyncio.Event,
) -> None:
    token = cancel_generation.set(cancel_event)
    try:
        async for mode, data in graph.astream(
            {"messages": [{"role": "user", "content": message}]},
            config,
            stream_mode=["messages"],
        ):
            await queue.put((mode, data))
        await queue.put(None)
    except Exception as exc:
        await queue.put(exc)
    finally:
        cancel_generation.reset(token)
