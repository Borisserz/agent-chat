"""Chat generation that survives client disconnects and other backend workers."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import AIMessageChunk, RemoveMessage

from app.agent.emoji_filter import NO_EMOJI_SYSTEM_INSTRUCTION, StreamingEmojiFilter
from app.agent.graph import (
    active_document_context,
    active_user_context,
    active_user_system_prompt,
    active_vision_parts,
    cancel_generation,
    extract_content_text,
)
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
    prune_dangling_tool_calls,
    replace_messages_from_checkpoint,
    sync_messages_with_checkpoint,
    upsert_streaming_bot_message,
)
from app.services.model_context import (
    count_server_tokens,
    detect_context_overflow,
    effective_context_window,
    overflow_retry_budget,
    prompt_overhead_tokens,
    remember_server_window,
    scaled_budget,
    turn_document_budget,
)
from app.services.usage import record_token_usage, usage_from_message
from app.services.vision_support import model_supports_vision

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
    user_context: str = ""
    user_system_prompt: str = ""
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


@dataclass
class _TurnState:
    previous_messages: list[Any] = field(default_factory=list)
    chat_title: str = ""
    doc_ctx_text: str = ""
    vision_parts: tuple[dict[str, Any], ...] = ()
    doc_prompt_tokens: int = 0
    text_doc_budget: int = 0
    text_doc_tokens: int = 0
    other_prompt_tokens: int = 0
    vision_tokens: int = 0
    vision_overflow_note: str = ""
    bound_seq: int | None = None
    user_msg_inserted: bool = False
    graph_task: asyncio.Task | None = None
    cancelled: bool = False
    completed: bool = False
    usage_tuple: tuple[int, int, int] | None = None
    error_detail: str | None = None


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
        user_context: str = "",
        user_system_prompt: str = "",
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
                user_context=user_context,
                user_system_prompt=user_system_prompt,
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
            await generation.finished.wait()
            async with self._guard:
                if self._items.get(chat_id) is generation:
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

    async def stop_all(self, timeout: float = 5.0) -> None:
        """Gracefully cancel and drain all in-flight generations on shutdown."""
        items = list(self._items.values())
        tasks: list[asyncio.Task] = []
        for generation in items:
            generation.cancel_event.set()
            try:
                await request_generation_cancel(generation.chat_id)
            except Exception:
                logger.debug("Failed to flag cancel for chat %s during shutdown", generation.chat_id)
            if generation.task is not None and not generation.task.done():
                tasks.append(generation.task)
        if not tasks:
            return
        done, pending = await asyncio.wait(tasks, timeout=timeout)
        for task in done:
            try:
                task.result()
            except (asyncio.CancelledError, Exception):
                logger.debug("Generation task finished with error during shutdown", exc_info=True)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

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

    async def _fail_start(
        self,
        generation: ChatGeneration,
        status_code: int,
        detail: str,
    ) -> None:
        generation.start_error = detail
        generation.start_error_status = status_code
        try:
            await finish_generation(
                generation.chat_id,
                status=ERROR,
                error=detail,
                worker_id=self.worker_id,
            )
        finally:
            generation.ready.set()

    async def _prepare_turn(
        self,
        generation: ChatGeneration,
        graph: Any,
        config: dict[str, Any],
        settings: Any,
        state: _TurnState,
    ) -> bool:
        chat_id = generation.chat_id
        base_settings = get_settings()
        window = await asyncio.to_thread(effective_context_window, settings)
        doc_budget = effective_document_context_budget(
            base_settings.document_context_max_tokens,
            window,
        )
        candidate_docs: list[Any] = []
        vision_err: str | None = None
        # Phase 1: short read-only session to validate chat/docs and load vision inputs.
        async with AsyncSessionLocal() as db:
            live_chat = await get_user_chat(db, generation.user_id, chat_id)
            if live_chat is None:
                await db.rollback()
                await self._fail_start(generation, 404, "Чат не найден")
                return False

            snapshot = await graph.aget_state(config)
            state.previous_messages = list(snapshot.values.get("messages") or [])
            state.other_prompt_tokens = _fixed_prompt_tokens(
                settings, generation, state.previous_messages
            )
            doc_budget = turn_document_budget(doc_budget, window, state.other_prompt_tokens)
            if generation.document_ids:
                try:
                    candidate_docs = await validate_and_bind_documents(
                        db,
                        user_id=generation.user_id,
                        chat_id=chat_id,
                        document_ids=generation.document_ids,
                        message_seq=None,
                        commit=False,
                    )
                except DocumentServiceError as exc:
                    await db.rollback()
                    await self._fail_start(generation, exc.http_status, exc.message)
                    return False
            vision_err = _vision_requirement_error(candidate_docs, settings.model_name)

            vision_parts, vision_tokens, vision_overflow_note = await build_vision_context_parts(
                db,
                chat_id,
                get_document_storage(),
                max_images=base_settings.vision_max_images_per_turn,
                priority_document_ids=generation.document_ids,
                max_tokens=doc_budget,
            )
            await db.rollback()

        # External HTTP check runs outside any open DB transaction.
        if vision_parts:
            vision_supported = await asyncio.to_thread(model_supports_vision, settings)
            if vision_supported is False:
                if vision_err is not None:
                    await self._fail_start(generation, 422, vision_err)
                    return False
                vision_parts = ()
                vision_tokens = 0
                vision_overflow_note = VISION_IMAGES_DROPPED_NOTE_RU

        # Phase 2: short write session to commit user message, bind docs, and build text context.
        async with AsyncSessionLocal() as db:
            live_chat = await get_user_chat(db, generation.user_id, chat_id)
            if live_chat is None:
                await db.rollback()
                await self._fail_start(generation, 404, "Чат не найден")
                return False

            await sync_messages_with_checkpoint(db, chat_id, state.previous_messages)
            user_msg = await add_chat_message(
                db, chat_id, "user", generation.message, commit=False
            )
            bound_docs: list[Any] = []
            if generation.document_ids:
                try:
                    bound_docs = await validate_and_bind_documents(
                        db,
                        user_id=generation.user_id,
                        chat_id=chat_id,
                        document_ids=generation.document_ids,
                        message_seq=user_msg.seq,
                        commit=False,
                    )
                except DocumentServiceError as exc:
                    await db.rollback()
                    await self._fail_start(generation, exc.http_status, exc.message)
                    return False

            await db.commit()
            await db.refresh(user_msg)
            state.user_msg_inserted = True
            if bound_docs:
                state.bound_seq = user_msg.seq

            title_source = generation.title_override or generation.message
            await touch_user_chat(db, live_chat, title=derive_chat_title(title_source))
            state.chat_title = live_chat.title

            overflow_note_tokens = (
                estimate_document_tokens(vision_overflow_note) if vision_overflow_note else 0
            )
            text_doc_budget = max(0, doc_budget - vision_tokens - overflow_note_tokens)
            doc_ctx_text, text_doc_prompt_tokens = await build_document_context_block(
                db,
                chat_id,
                text_doc_budget,
                priority_document_ids=generation.document_ids,
            )

        state.vision_tokens = vision_tokens
        state.vision_overflow_note = vision_overflow_note
        state.vision_parts = vision_parts
        state.text_doc_budget = text_doc_budget
        state.text_doc_tokens = text_doc_prompt_tokens
        actual = None
        if doc_ctx_text:
            doc_ctx_text, actual = await _fit_documents_to_server(
                settings, generation, state, doc_ctx_text
            )
        _set_document_context(state, doc_ctx_text, actual)
        return True

    async def _stream_within_context(
        self,
        generation: ChatGeneration,
        graph: Any,
        config: dict[str, Any],
        settings: Any,
        state: _TurnState,
    ) -> None:
        """Stream the reply, shrinking document context when the server reports overflow."""
        for attempt in range(_MAX_OVERFLOW_RETRIES + 1):
            try:
                await self._stream_turn(generation, graph, config, settings, state)
                return
            except Exception as exc:
                overflow = detect_context_overflow(exc)
                if overflow is None:
                    raise
                if overflow.limit:
                    remember_server_window(settings, overflow.limit)
                if (
                    attempt == _MAX_OVERFLOW_RETRIES
                    or generation.reply
                    or state.text_doc_tokens <= 0
                    or generation.cancel_event.is_set()
                ):
                    raise
                other = (
                    state.other_prompt_tokens
                    + state.vision_tokens
                    + estimate_document_tokens(state.vision_overflow_note)
                )
                budget = overflow_retry_budget(
                    state.text_doc_budget, state.text_doc_tokens, other, overflow
                )
                if budget <= 0:
                    raise
                if state.graph_task is not None:
                    await state.graph_task
                if not await _drop_failed_attempt(graph, config, state.previous_messages):
                    raise
                logger.warning(
                    "Context overflow for chat %s; retrying with document budget %s",
                    generation.chat_id,
                    budget,
                )
                async with AsyncSessionLocal() as db:
                    doc_ctx_text, tokens = await build_document_context_block(
                        db,
                        generation.chat_id,
                        budget,
                        priority_document_ids=generation.document_ids,
                    )
                state.text_doc_budget = budget
                state.text_doc_tokens = tokens
                state.usage_tuple = None
                _set_document_context(state, doc_ctx_text, None)

    async def _stream_turn(
        self,
        generation: ChatGeneration,
        graph: Any,
        config: dict[str, Any],
        settings: Any,
        state: _TurnState,
    ) -> None:
        chat_id = generation.chat_id
        if generation.cancel_event.is_set():
            state.cancelled = True
            return
        queue: asyncio.Queue = asyncio.Queue()
        state.graph_task = asyncio.create_task(
            _run_graph_stream(
                graph,
                generation.message,
                config,
                queue,
                generation.cancel_event,
                state.doc_ctx_text,
                state.vision_parts,
                generation.user_context,
                generation.user_system_prompt,
            )
        )
        emoji_filter = StreamingEmojiFilter()
        last_persist_at = 0.0
        last_heartbeat_at = 0.0
        while True:
            now = time.monotonic()
            if now - last_heartbeat_at >= 2:
                if await generation_cancel_requested(chat_id):
                    generation.cancel_event.set()
                await heartbeat_generation(
                    chat_id,
                    reply=generation.reply,
                    worker_id=self.worker_id,
                )
                last_heartbeat_at = now
            if generation.cancel_event.is_set():
                state.cancelled = True
                break
            try:
                item = await asyncio.wait_for(queue.get(), timeout=0.2)
            except TimeoutError:
                if state.graph_task.done() and queue.empty():
                    break
                continue
            if item is None:
                state.completed = True
                break
            if isinstance(item, Exception):
                raise item
            mode, data = item
            if mode != "messages":
                continue
            chunk, _metadata = data
            extracted = usage_from_message(chunk)
            if extracted is not None:
                state.usage_tuple = extracted
            if isinstance(chunk, AIMessageChunk) and chunk.content:
                raw_content = extract_content_text(chunk.content)
                if not raw_content:
                    continue
                content = emoji_filter.feed(raw_content)
                if not content:
                    continue
                generation.reply += content
                now = time.monotonic()
                if (
                    generation.reply.strip()
                    and now - last_persist_at >= settings.stream_persist_interval_seconds
                ):
                    async with AsyncSessionLocal() as db:
                        await upsert_streaming_bot_message(db, chat_id, generation.reply)
                    last_persist_at = now
                await self._publish(generation, sse({"type": "message", "content": content}))
        tail = emoji_filter.flush()
        if tail:
            generation.reply += tail
            if generation.reply.strip():
                async with AsyncSessionLocal() as db:
                    await upsert_streaming_bot_message(db, chat_id, generation.reply)
            await self._publish(generation, sse({"type": "message", "content": tail}))

    async def _finalize_turn(
        self,
        generation: ChatGeneration,
        graph: Any,
        checkpointer: Any,
        config: dict[str, Any],
        state: _TurnState,
    ) -> None:
        chat_id = generation.chat_id
        thread_id = str(chat_id)
        if state.graph_task is not None:
            try:
                await asyncio.shield(state.graph_task)
            except Exception:
                if state.cancelled:
                    logger.exception("Graph task failed after cancel for chat %s", thread_id)
                else:
                    raise

        async with AsyncSessionLocal() as db:
            if state.cancelled:
                aligned = await align_cancelled_turn(
                    graph,
                    config,
                    state.previous_messages,
                    generation.message,
                    generation.reply,
                )
                await replace_messages_from_checkpoint(db, chat_id, aligned)
            else:
                snapshot = await graph.aget_state(config)
                final_messages = snapshot.values.get("messages") or []
                await sync_messages_with_checkpoint(db, chat_id, final_messages)
                if state.usage_tuple is None and final_messages:
                    state.usage_tuple = usage_from_message(final_messages[-1])

            recorded = await record_token_usage(
                db,
                user_id=generation.user_id,
                chat_id=chat_id,
                chat_title=state.chat_title,
                prompt_text=generation.message,
                completion_text=generation.reply,
                usage=state.usage_tuple,
                extra_prompt_tokens=state.doc_prompt_tokens,
            )
            usage_tuple = (
                recorded.prompt_tokens,
                recorded.completion_tokens,
                recorded.total_tokens,
            )

        if state.completed and checkpointer is not None and hasattr(checkpointer, "aprune"):
            try:
                await checkpointer.aprune([thread_id], strategy="keep_latest")
            except Exception:
                logger.exception("Failed to prune checkpoints for chat %s", thread_id)

        # Publish terminal SSE event BEFORE releasing the running lease so remote pollers never miss it.
        await self._publish(generation, sse(done_event(usage_tuple)))
        await finish_generation(
            chat_id,
            status=DONE,
            reply=generation.reply,
            usage=usage_tuple,
            worker_id=self.worker_id,
        )

    async def _recover_failed_turn(
        self,
        generation: ChatGeneration,
        graph: Any,
        config: dict[str, Any],
        state: _TurnState,
    ) -> None:
        chat_id = generation.chat_id
        thread_id = str(chat_id)
        generation.cancel_event.set()
        generation.error = state.error_detail or "Не удалось получить ответ модели"
        if not generation.ready.is_set():
            generation.start_error = generation.error
            generation.start_error_status = 503
            generation.ready.set()
        if state.graph_task is not None:
            try:
                await asyncio.shield(state.graph_task)
            except Exception:
                logger.exception("Graph task failed for chat %s", thread_id)
        try:
            async with chat_advisory_lock(chat_id):
                async with AsyncSessionLocal() as db:
                    current_messages = await prune_dangling_tool_calls(
                        graph, config, state.previous_messages
                    )
                    if len(current_messages) <= len(state.previous_messages):
                        if state.bound_seq is not None and generation.document_ids:
                            await unbind_documents_from_seq(
                                db,
                                chat_id=chat_id,
                                document_ids=generation.document_ids,
                                message_seq=state.bound_seq,
                            )
                        if state.user_msg_inserted:
                            await replace_messages_from_checkpoint(db, chat_id, current_messages)
                    else:
                        await sync_messages_with_checkpoint(db, chat_id, current_messages)
        except Exception:
            logger.exception("Failed to resync messages for chat %s", thread_id)
        await self._publish(generation, sse({"type": "error", "detail": generation.error}))
        await finish_generation(
            chat_id,
            status=ERROR,
            reply=generation.reply,
            error=generation.error,
            worker_id=self.worker_id,
        )

    async def _handle_cancellation(
        self,
        generation: ChatGeneration,
        state: _TurnState,
    ) -> None:
        generation.cancel_event.set()
        generation.error = generation.error or "Генерация прервана"
        if not generation.ready.is_set():
            generation.start_error = generation.error
            generation.start_error_status = 503
            generation.ready.set()
        if state.graph_task is not None and not state.graph_task.done():
            state.graph_task.cancel()
            try:
                await asyncio.shield(state.graph_task)
            except (asyncio.CancelledError, Exception):
                pass
        try:
            await asyncio.shield(
                self._publish(generation, sse({"type": "error", "detail": generation.error}))
            )
        except BaseException:
            logger.debug("Failed to publish cancel error for chat %s", generation.chat_id)
        try:
            await asyncio.shield(
                finish_generation(
                    generation.chat_id,
                    status=ERROR,
                    reply=generation.reply,
                    error=generation.error,
                    worker_id=self.worker_id,
                )
            )
        except BaseException:
            logger.debug("Failed to close cancelled lease for chat %s", generation.chat_id)

    async def _run(self, generation: ChatGeneration, graph: Any, checkpointer: Any) -> None:
        settings = get_runtime()
        chat_id = generation.chat_id
        thread_id = str(chat_id)
        config = {"configurable": {"thread_id": thread_id}, "recursion_limit": 25}
        state = _TurnState()
        try:
            async with chat_advisory_lock(chat_id):
                if not await self._prepare_turn(generation, graph, config, settings, state):
                    return
                generation.ready.set()
                await self._publish(generation, sse({"type": "chat", "chat_id": thread_id}))
                await self._stream_within_context(generation, graph, config, settings, state)
                await self._finalize_turn(generation, graph, checkpointer, config, state)
        except asyncio.CancelledError:
            await self._handle_cancellation(generation, state)
            raise
        except Exception as exc:
            logger.exception("Chat generation failed for chat %s", thread_id)
            if detect_context_overflow(exc) is not None:
                state.error_detail = _CONTEXT_OVERFLOW_ERROR
            await self._recover_failed_turn(generation, graph, config, state)
        finally:
            generation.ready.set()
            generation.finished.set()
            if self._items.get(chat_id) is generation:
                self._items.pop(chat_id, None)


_MAX_OVERFLOW_RETRIES = 2
_CONTEXT_OVERFLOW_ERROR = (
    "Запрос не помещается в контекст модели. Удалите часть файлов или начните новый чат."
)


def _fixed_prompt_tokens(
    settings: Any, generation: ChatGeneration, previous_messages: list[Any]
) -> int:
    """Estimate tokens taken by everything in the prompt except attached documents."""
    system_prompt = getattr(settings, "system_prompt", "")
    parts = [
        NO_EMOJI_SYSTEM_INSTRUCTION,
        system_prompt if isinstance(system_prompt, str) else "",
        generation.user_system_prompt,
        generation.user_context,
        generation.message,
        *(extract_content_text(getattr(message, "content", "")) for message in previous_messages),
    ]
    return prompt_overhead_tokens(len(previous_messages)) + sum(
        estimate_document_tokens(part) for part in parts
    )


def _set_document_context(state: _TurnState, text: str, actual_tokens: int | None) -> None:
    note = state.vision_overflow_note
    if note:
        state.doc_ctx_text = f"{text}\n\n{note}" if text else note
        if actual_tokens is None:
            tokens = estimate_document_tokens(state.doc_ctx_text)
        else:
            tokens = actual_tokens + estimate_document_tokens(note)
    else:
        state.doc_ctx_text = text
        tokens = state.text_doc_tokens if actual_tokens is None else actual_tokens
    state.doc_prompt_tokens = tokens + state.vision_tokens


async def _fit_documents_to_server(
    settings: Any,
    generation: ChatGeneration,
    state: _TurnState,
    text: str,
) -> tuple[str, int | None]:
    """Repack document context when the server tokenizer counts more than the budget."""
    limit = state.text_doc_budget
    actual = await asyncio.to_thread(count_server_tokens, settings, text)
    for _ in range(3):
        if actual is None or actual <= limit or not text:
            break
        budget = scaled_budget(state.text_doc_budget, state.text_doc_tokens, actual, limit)
        async with AsyncSessionLocal() as db:
            text, tokens = await build_document_context_block(
                db,
                generation.chat_id,
                budget,
                priority_document_ids=generation.document_ids,
            )
        state.text_doc_budget = budget
        state.text_doc_tokens = tokens
        actual = await asyncio.to_thread(count_server_tokens, settings, text) if text else 0
    return text, actual


async def _drop_failed_attempt(
    graph: Any, config: dict[str, Any], previous_messages: list[Any]
) -> bool:
    """Remove the user message checkpointed by a rejected attempt before retrying."""
    snapshot = await graph.aget_state(config)
    current = list(snapshot.values.get("messages") or [])
    extras = current[len(previous_messages) :]
    if not extras:
        return True
    removals = [RemoveMessage(id=message.id) for message in extras if getattr(message, "id", None)]
    if len(removals) != len(extras) or not hasattr(graph, "aupdate_state"):
        return False
    await graph.aupdate_state(config, {"messages": removals})
    return True


async def _run_graph_stream(
    graph: Any,
    message: str,
    config: dict[str, Any],
    queue: asyncio.Queue,
    cancel_event: asyncio.Event,
    document_context: str = "",
    vision_parts: tuple[dict[str, Any], ...] = (),
    user_context: str = "",
    user_system_prompt: str = "",
) -> None:
    token = cancel_generation.set(cancel_event)
    doc_token = active_document_context.set(document_context)
    vision_token = active_vision_parts.set(vision_parts)
    user_token = active_user_context.set(user_context)
    prompt_token = active_user_system_prompt.set(user_system_prompt)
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
        active_user_system_prompt.reset(prompt_token)
        active_user_context.reset(user_token)
        active_vision_parts.reset(vision_token)
        active_document_context.reset(doc_token)
        cancel_generation.reset(token)
