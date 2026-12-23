"""Chat generation that survives client disconnects and other backend workers."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import AIMessageChunk

from app.agent.graph import active_document_context, active_vision_parts, cancel_generation
from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.core.locks import chat_advisory_lock
from app.core.runtime import get_runtime
from app.services.chats import derive_chat_title, get_user_chat, touch_user_chat
from app.services.documents.errors import (
    VISION_IMAGES_DROPPED_NOTE_RU,
    format_vision_unsupported_image_error,
    format_vision_unsupported_scan_error,
)
from app.services.documents.service import (
    DocumentServiceError,
    build_document_context_block,
    build_vision_context_parts,
    effective_document_context_budget,
    unbind_documents_from_seq,
    validate_and_bind_documents,
)
from app.services.documents.storage import get_document_storage
from app.services.documents.tokens import estimate_document_tokens
from app.services.vision_support import model_supports_vision
from app.services.generation_store import (
    DONE,
    ERROR,
    append_generation_event,
    claim_generation,
    finish_generation,
    generation_cancel_requested,
    heartbeat_generation,
    is_generation_running,
    list_generation_events,
    request_generation_cancel,
)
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


def _has_document_warning(doc: Any, code: str) -> bool:
    return any(
        isinstance(entry, dict) and entry.get("code") == code
        for entry in (doc.warnings or [])
    )


def _vision_requirement_error(bound_docs: list[Any], model_name: str) -> str | None:
    for doc in bound_docs:
        if doc.kind == "image":
            return format_vision_unsupported_image_error(model_name, doc.original_filename)
        if _has_document_warning(doc, "scanned_pdf_vision"):
            return format_vision_unsupported_scan_error(model_name, doc.original_filename)
    return None


def done_event(usage: tuple[int, int, int] | None) -> dict[str, Any]:
    payload: dict[str, Any] = {"type": "done"}
    if usage is not None:
        prompt, completion, total = usage
        payload.update(
            {
                "prompt_tokens": prompt,
                "completion_tokens": completion,
                "total_tokens": total,
            }
        )
    return payload


class GenerationStartError(RuntimeError):
    """Structured error raised when a chat generation cannot be started."""

    def __init__(self, status_code: int, detail: str) -> None:
        self.status_code = status_code
        self.detail = detail
        super().__init__(detail)


@dataclass
class ChatGeneration:
    chat_id: uuid.UUID
    user_id: uuid.UUID
    message: str
    document_ids: list[uuid.UUID] = field(default_factory=list)
    title_override: str | None = None
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    finished: asyncio.Event = field(default_factory=asyncio.Event)
    subscribers: list[asyncio.Queue] = field(default_factory=list)
    events: list[str] = field(default_factory=list)
    reply: str = ""
    error: str | None = None
    start_error: str | None = None
    start_error_status: int = 503
    task: asyncio.Task | None = None


class GenerationHub:
    """Track live generations for this process and coordinate them in Postgres."""

    def __init__(self) -> None:
        self.worker_id = str(uuid.uuid4())
        self._items: dict[uuid.UUID, ChatGeneration] = {}
        self._guard = asyncio.Lock()

    def get(self, chat_id: uuid.UUID) -> ChatGeneration | None:
        item = self._items.get(chat_id)
        if item is None or item.finished.is_set():
            return None
        return item

    async def is_generating(self, chat_id: uuid.UUID) -> bool:
        if self.get(chat_id) is not None:
            return True
        return await is_generation_running(chat_id)

    async def start(
        self,
        *,
        chat_id: uuid.UUID,
        user_id: uuid.UUID,
        message: str,
        graph: Any,
        checkpointer: Any,
        document_ids: list[uuid.UUID] | None = None,
        title_override: str | None = None,
    ) -> ChatGeneration:
        async with self._guard:
            current = self.get(chat_id)
            if current is not None:
                raise GenerationStartError(409, "В этом чате уже пишется ответ")
            async with AsyncSessionLocal() as db:
                claimed = await claim_generation(
                    db,
                    chat_id=chat_id,
                    user_id=user_id,
                    worker_id=self.worker_id,
                )
            if not claimed:
                raise GenerationStartError(409, "В этом чате уже пишется ответ")
            generation = ChatGeneration(
                chat_id=chat_id,
                user_id=user_id,
                message=message,
                document_ids=list(dict.fromkeys(document_ids or [])),
                title_override=title_override,
            )
            self._items[chat_id] = generation
            generation.task = asyncio.create_task(
                self._run(generation, graph, checkpointer),
                name=f"chat-generation-{chat_id}",
            )
        await generation.ready.wait()
        if generation.start_error:
            async with self._guard:
                self._items.pop(chat_id, None)
            raise GenerationStartError(generation.start_error_status, generation.start_error)
        return generation

    async def stop(self, chat_id: uuid.UUID) -> bool:
        generation = self.get(chat_id)
        if generation is not None:
            generation.cancel_event.set()
            await request_generation_cancel(chat_id)
            if generation.task is not None:
                try:
                    await asyncio.shield(generation.task)
                except Exception:
                    logger.exception("Generation stop failed for chat %s", chat_id)
            return True
        return await request_generation_cancel(chat_id)

    def subscribe(self, generation: ChatGeneration) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue()
        for item in generation.events:
            queue.put_nowait(item)
        generation.subscribers.append(queue)
        return queue

    def unsubscribe(self, generation: ChatGeneration, queue: asyncio.Queue) -> None:
        if queue in generation.subscribers:
            generation.subscribers.remove(queue)

    async def stream_remote(self, chat_id: uuid.UUID):
        last_id = 0
        settings = get_runtime()
        while True:
            events = await list_generation_events(chat_id, last_id)
            for event in events:
                last_id = event.id
                yield event.payload
                try:
                    payload = json.loads(event.payload.removeprefix("data:").strip())
                except json.JSONDecodeError:
                    payload = {}
                if payload.get("type") in {"done", "error"}:
                    return
            if not await is_generation_running(chat_id) and not events:
                return
            await asyncio.sleep(settings.generation_poll_interval_seconds)

    async def _publish(self, generation: ChatGeneration, item: Any) -> None:
        if isinstance(item, str):
            generation.events.append(item)
            try:
                await append_generation_event(generation.chat_id, item)
            except Exception:
                logger.exception("Failed to persist generation event for chat %s", generation.chat_id)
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
        bound_seq: int | None = None
        user_msg_inserted = False
        doc_prompt_tokens = 0
        try:
            async with chat_advisory_lock(chat_id):
                async with AsyncSessionLocal() as stream_db:
                    live_chat = await get_user_chat(stream_db, generation.user_id, chat_id)
                    if live_chat is None:
                        generation.start_error = "Чат не найден"
                        generation.start_error_status = 404
                        generation.ready.set()
                        await finish_generation(chat_id, status=ERROR, error=generation.start_error)
                        return

                    snapshot = await graph.aget_state(config)
                    previous_messages = list(snapshot.values.get("messages") or [])
                    await sync_messages_with_checkpoint(
                        stream_db,
                        chat_id,
                        previous_messages,
                    )
                    user_msg = await add_chat_message(
                        stream_db, chat_id, "user", generation.message, commit=False
                    )
                    bound_docs: list[Any] = []
                    if generation.document_ids:
                        try:
                            bound_docs = await validate_and_bind_documents(
                                stream_db,
                                user_id=generation.user_id,
                                chat_id=chat_id,
                                document_ids=generation.document_ids,
                                message_seq=user_msg.seq,
                                commit=False,
                            )
                        except DocumentServiceError as exc:
                            await stream_db.rollback()
                            generation.start_error = exc.message
                            generation.start_error_status = exc.http_status
                            generation.ready.set()
                            await finish_generation(chat_id, status=ERROR, error=exc.message)
                            return

                    base_settings = get_settings()
                    doc_budget = effective_document_context_budget(
                        base_settings.document_context_max_tokens,
                        settings.model_context_window,
                    )
                    vision_parts, vision_tokens, vision_overflow_note = (
                        await build_vision_context_parts(
                            stream_db,
                            chat_id,
                            get_document_storage(),
                            max_images=base_settings.vision_max_images_per_turn,
                            priority_document_ids=generation.document_ids,
                            max_tokens=doc_budget,
                        )
                    )
                    if vision_parts:
                        vision_supported = await asyncio.to_thread(model_supports_vision, settings)
                        if vision_supported is False:
                            vision_err = _vision_requirement_error(bound_docs, settings.model_name)
                            if vision_err is not None:
                                await stream_db.rollback()
                                generation.start_error = vision_err
                                generation.start_error_status = 422
                                generation.ready.set()
                                await finish_generation(chat_id, status=ERROR, error=vision_err)
                                return
                            vision_parts = ()
                            vision_tokens = 0
                            vision_overflow_note = VISION_IMAGES_DROPPED_NOTE_RU

                    await stream_db.commit()
                    await stream_db.refresh(user_msg)
                    user_msg_inserted = True
                    if bound_docs:
                        bound_seq = user_msg.seq
                    title_source = generation.title_override or generation.message
                    await touch_user_chat(
                        stream_db,
                        live_chat,
                        title=derive_chat_title(title_source),
                    )
                    overflow_note_tokens = (
                        estimate_document_tokens(vision_overflow_note)
                        if vision_overflow_note
                        else 0
                    )
                    text_doc_budget = max(0, doc_budget - vision_tokens - overflow_note_tokens)
                    doc_ctx_text, text_doc_prompt_tokens = await build_document_context_block(
                        stream_db,
                        chat_id,
                        text_doc_budget,
                        priority_document_ids=generation.document_ids,
                    )
                    if vision_overflow_note:
                        doc_ctx_text = (
                            f"{doc_ctx_text}\n\n{vision_overflow_note}"
                            if doc_ctx_text
                            else vision_overflow_note
                        )
                        doc_prompt_tokens = estimate_document_tokens(doc_ctx_text) + vision_tokens
                    else:
                        doc_prompt_tokens = text_doc_prompt_tokens + vision_tokens
                    generation.ready.set()
                    await self._publish(generation, sse({"type": "chat", "chat_id": thread_id}))

                    queue: asyncio.Queue = asyncio.Queue()
                    graph_task = asyncio.create_task(
                        _run_graph_stream(
                            graph,
                            generation.message,
                            config,
                            queue,
                            generation.cancel_event,
                            doc_ctx_text,
                            vision_parts,
                        )
                    )
                    last_persist_at = 0.0
                    last_heartbeat_at = 0.0
                    while True:
                        now = time.monotonic()
                        if now - last_heartbeat_at >= 2:
                            if await generation_cancel_requested(chat_id):
                                generation.cancel_event.set()
                            await heartbeat_generation(chat_id, reply=generation.reply)
                            last_heartbeat_at = now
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
                        recorded = await record_token_usage(
                            stream_db,
                            user_id=generation.user_id,
                            chat_id=chat_id,
                            chat_title=live_chat.title,
                            prompt_text=generation.message,
                            completion_text=generation.reply,
                            usage=usage_tuple,
                            extra_prompt_tokens=doc_prompt_tokens,
                        )
                        usage_tuple = (
                            recorded.prompt_tokens,
                            recorded.completion_tokens,
                            recorded.total_tokens,
                        )
                        await finish_generation(
                            chat_id,
                            status=DONE,
                            reply=generation.reply,
                            usage=usage_tuple,
                        )
                        await self._publish(generation, sse(done_event(usage_tuple)))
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
                    recorded = await record_token_usage(
                        stream_db,
                        user_id=generation.user_id,
                        chat_id=chat_id,
                        chat_title=live_chat.title,
                        prompt_text=generation.message,
                        completion_text=generation.reply,
                        usage=usage_tuple,
                        extra_prompt_tokens=doc_prompt_tokens,
                    )
                    usage_tuple = (
                        recorded.prompt_tokens,
                        recorded.completion_tokens,
                        recorded.total_tokens,
                    )
                    if completed and checkpointer is not None and hasattr(checkpointer, "aprune"):
                        try:
                            await checkpointer.aprune([thread_id], strategy="keep_latest")
                        except Exception:
                            logger.exception("Failed to prune checkpoints for chat %s", thread_id)
                    await finish_generation(
                        chat_id,
                        status=DONE,
                        reply=generation.reply,
                        usage=usage_tuple,
                    )
                    await self._publish(generation, sse(done_event(usage_tuple)))
        except Exception:
            logger.exception("Chat generation failed for chat %s", thread_id)
            generation.cancel_event.set()
            generation.error = "Не удалось получить ответ модели"
            if not generation.ready.is_set():
                generation.start_error = generation.error
                generation.start_error_status = 503
                generation.ready.set()
            if graph_task is not None:
                try:
                    await asyncio.shield(graph_task)
                except Exception:
                    logger.exception("Graph task failed for chat %s", thread_id)
            try:
                async with chat_advisory_lock(chat_id):
                    async with AsyncSessionLocal() as stream_db:
                        snapshot = await graph.aget_state(config)
                        current_messages = list(snapshot.values.get("messages") or [])
                        if len(current_messages) <= len(previous_messages):
                            if bound_seq is not None and generation.document_ids:
                                await unbind_documents_from_seq(
                                    stream_db,
                                    chat_id=chat_id,
                                    document_ids=generation.document_ids,
                                    message_seq=bound_seq,
                                )
                            if user_msg_inserted:
                                await replace_messages_from_checkpoint(
                                    stream_db,
                                    chat_id,
                                    current_messages,
                                )
                        else:
                            await sync_messages_with_checkpoint(
                                stream_db,
                                chat_id,
                                current_messages,
                            )
            except Exception:
                logger.exception("Failed to resync messages for chat %s", thread_id)
            await finish_generation(
                chat_id,
                status=ERROR,
                reply=generation.reply,
                error=generation.error,
            )
            await self._publish(generation, sse({"type": "error", "detail": generation.error}))
        finally:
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
    document_context: str = "",
    vision_parts: tuple[dict[str, Any], ...] = (),
) -> None:
    token = cancel_generation.set(cancel_event)
    doc_token = active_document_context.set(document_context)
    vision_token = active_vision_parts.set(vision_parts)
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
        active_vision_parts.reset(vision_token)
        active_document_context.reset(doc_token)
        cancel_generation.reset(token)
