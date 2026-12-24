from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage
from langgraph.checkpoint.memory import InMemorySaver
from sqlalchemy import select

from app.agent.graph import (
    build_graph,
    checkpoint_messages_to_public,
    extract_content_text,
)
from app.core.database import AsyncSessionLocal, engine
from app.models.chat import Chat
from app.models.chat_generation import ChatGeneration as ChatGenerationRow
from app.models.chat_generation import ChatGenerationEvent
from app.models.message import Message
from app.models.token_usage import TokenUsage
from app.models.user import User
from app.services.generation import ChatGeneration, GenerationHub, _TurnState
from app.services.generation_store import (
    DONE,
    ERROR,
    RUNNING,
    STALE_AFTER,
    claim_generation,
    finish_generation,
    heartbeat_generation,
    list_generation_events,
)
from app.services.messages import search_user_messages, upsert_streaming_bot_message
from app.services.usage import backfill_estimated_usage, usage_from_message


def _make_runtime(**overrides: Any) -> MagicMock:
    runtime = MagicMock()
    runtime.model_name = overrides.get("model_name", "test-model")
    runtime.model_api_key = overrides.get("model_api_key", "test-key")
    runtime.model_path = overrides.get("model_path", "http://127.0.0.1:1234/v1")
    runtime.model_temperature = overrides.get("model_temperature", 0.5)
    runtime.model_health_timeout_seconds = overrides.get("model_health_timeout_seconds", 4.0)
    runtime.model_context_window = overrides.get("model_context_window", 40000)
    runtime.system_prompt = overrides.get("system_prompt", "")
    runtime.stream_persist_interval_seconds = overrides.get("stream_persist_interval_seconds", 0.3)
    runtime.generation_poll_interval_seconds = overrides.get("generation_poll_interval_seconds", 0.1)
    return runtime


def test_extract_content_text_handles_lists_and_ignores_non_text_blocks() -> None:
    assert extract_content_text(None) == ""
    assert extract_content_text("hello") == "hello"
    assert (
        extract_content_text(
            [
                {"type": "text", "text": "Part 1 "},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,abc"}},
                "Part 2",
                {"type": "text", "text": "!"},
            ]
        )
        == "Part 1 Part 2!"
    )


def test_checkpoint_messages_to_public_extracts_list_content() -> None:
    messages = [
        HumanMessage(content=[{"type": "text", "text": "Вопрос"}, {"type": "image_url", "image_url": {"url": "x"}}]),
        AIMessage(content=[{"type": "text", "text": "Ответ"}]),
        AIMessage(content=[{"type": "image_url", "image_url": {"url": "y"}}]),
    ]
    public = checkpoint_messages_to_public(messages)
    assert [(item["role"], item["text"]) for item in public] == [
        ("user", "Вопрос"),
        ("bot", "Ответ"),
    ]


async def test_build_graph_preserves_usage_from_empty_final_chunk_and_sets_timeout() -> None:
    captured_kwargs: dict[str, Any] = {}

    class FakeModel:
        def astream(self, _messages: list[Any]):
            async def _gen():
                yield AIMessageChunk(content=[{"type": "text", "text": "Привет"}])
                yield AIMessageChunk(
                    content="",
                    usage_metadata={"input_tokens": 11, "output_tokens": 7, "total_tokens": 18},
                )

            return _gen()

    def _fake_chat_openai(**kwargs: Any):
        captured_kwargs.update(kwargs)
        return FakeModel()

    runtime = _make_runtime(model_health_timeout_seconds=6.0)
    saver = InMemorySaver()
    with patch("app.agent.graph.get_runtime", return_value=runtime), patch(
        "app.agent.graph.ChatOpenAI", side_effect=_fake_chat_openai
    ):
        graph = build_graph(saver)

    assert captured_kwargs["timeout"] == 90.0

    config = {"configurable": {"thread_id": f"usage-chunk-{uuid4()}"}}
    async for _ in graph.astream(
        {"messages": [{"role": "user", "content": "hi"}]},
        config,
        stream_mode=["messages"],
    ):
        pass

    snapshot = await graph.aget_state(config)
    final_messages = snapshot.values["messages"]
    assert usage_from_message(final_messages[-1]) == (11, 7, 18)
    assert extract_content_text(final_messages[-1].content) == "Привет"


async def test_finalize_turn_publishes_done_before_finish_generation() -> None:
    call_order: list[str] = []
    hub = GenerationHub()
    chat_id = uuid4()
    generation = ChatGeneration(chat_id=chat_id, user_id=uuid4(), message="hi", reply="hello")
    state = _TurnState(chat_title="Test", completed=True, usage_tuple=(3, 4, 7))

    class FakeGraph:
        async def aget_state(self, _config: dict[str, Any]):
            snap = MagicMock()
            snap.values = {"messages": [HumanMessage(content="hi"), AIMessage(content="hello")]}
            return snap

    class FakeSessionCM:
        async def __aenter__(self):
            return MagicMock()

        async def __aexit__(self, *_args):
            return False

    recorded = MagicMock(prompt_tokens=3, completion_tokens=4, total_tokens=7)

    async def _fake_publish(_gen: ChatGeneration, item: Any) -> None:
        if isinstance(item, str) and '"type": "done"' in item:
            call_order.append("publish_done")

    async def _fake_finish(cid: Any, *, status: str, worker_id: str | None = None, **_kwargs: Any) -> None:
        assert cid == chat_id
        assert status == DONE
        assert worker_id == hub.worker_id
        call_order.append("finish_generation")

    with (
        patch("app.services.generation.AsyncSessionLocal", return_value=FakeSessionCM()),
        patch("app.services.generation.sync_messages_with_checkpoint", new=AsyncMock()),
        patch("app.services.generation.record_token_usage", new=AsyncMock(return_value=recorded)),
        patch.object(hub, "_publish", side_effect=_fake_publish),
        patch("app.services.generation.finish_generation", side_effect=_fake_finish),
    ):
        await hub._finalize_turn(
            generation, FakeGraph(), None, {"configurable": {"thread_id": str(chat_id)}}, state
        )

    assert call_order == ["publish_done", "finish_generation"]


async def test_recover_failed_turn_publishes_error_before_finish_generation() -> None:
    call_order: list[str] = []
    hub = GenerationHub()
    chat_id = uuid4()
    generation = ChatGeneration(chat_id=chat_id, user_id=uuid4(), message="hi")
    state = _TurnState()

    async def _fake_publish(_gen: ChatGeneration, item: Any) -> None:
        if isinstance(item, str) and '"type": "error"' in item:
            call_order.append("publish_error")

    async def _fake_finish(cid: Any, *, status: str, worker_id: str | None = None, **_kwargs: Any) -> None:
        assert cid == chat_id
        assert status == ERROR
        assert worker_id == hub.worker_id
        call_order.append("finish_generation")

    class FakeLockCM:
        async def __aenter__(self):
            return None

        async def __aexit__(self, *_args):
            return False

    class FakeSessionCM:
        async def __aenter__(self):
            return MagicMock()

        async def __aexit__(self, *_args):
            return False

    class FakeGraph:
        async def aget_state(self, _config: dict[str, Any]):
            snap = MagicMock()
            snap.values = {"messages": []}
            return snap

    with (
        patch("app.services.generation.chat_advisory_lock", return_value=FakeLockCM()),
        patch("app.services.generation.AsyncSessionLocal", return_value=FakeSessionCM()),
        patch.object(hub, "_publish", side_effect=_fake_publish),
        patch("app.services.generation.finish_generation", side_effect=_fake_finish),
    ):
        await hub._recover_failed_turn(
            generation, FakeGraph(), {"configurable": {"thread_id": str(chat_id)}}, state
        )

    assert generation.ready.is_set()
    assert call_order == ["publish_error", "finish_generation"]


async def test_run_handles_cancelled_error_and_releases_lease() -> None:
    hub = GenerationHub()
    chat_id = uuid4()
    generation = ChatGeneration(chat_id=chat_id, user_id=uuid4(), message="hi")
    hub._items[chat_id] = generation
    finish_mock = AsyncMock()
    publish_mock = AsyncMock()

    class FakeLockCM:
        async def __aenter__(self):
            return None

        async def __aexit__(self, *_args):
            return False

    with (
        patch("app.services.generation.chat_advisory_lock", return_value=FakeLockCM()),
        patch.object(hub, "_prepare_turn", side_effect=asyncio.CancelledError()),
        patch.object(hub, "_publish", new=publish_mock),
        patch("app.services.generation.finish_generation", new=finish_mock),
    ):
        with pytest.raises(asyncio.CancelledError):
            await hub._run(generation, MagicMock(), None)

    assert generation.ready.is_set()
    assert generation.finished.is_set()
    assert chat_id not in hub._items
    finish_mock.assert_awaited_once()
    assert finish_mock.await_args.kwargs["status"] == ERROR
    assert finish_mock.await_args.kwargs["worker_id"] == hub.worker_id


async def test_stop_all_drains_active_tasks() -> None:
    hub = GenerationHub()
    chat_id = uuid4()
    generation = ChatGeneration(chat_id=chat_id, user_id=uuid4(), message="hi")

    async def _worker() -> None:
        await generation.cancel_event.wait()

    generation.task = asyncio.create_task(_worker())
    hub._items[chat_id] = generation

    with patch("app.services.generation.request_generation_cancel", new=AsyncMock()):
        await hub.stop_all(timeout=1.0)

    assert generation.cancel_event.is_set()
    assert generation.task.done()


async def test_fail_start_and_start_wait_for_finish_and_unlock() -> None:
    events: list[str] = []
    hub = GenerationHub()
    chat_id = uuid4()
    user_id = uuid4()
    release_lock_exit = asyncio.Event()

    class FakeSessionCM:
        async def __aenter__(self):
            return MagicMock()

        async def __aexit__(self, *_args):
            return False

    class TrackingLockCM:
        async def __aenter__(self):
            events.append("lock_enter")

        async def __aexit__(self, *_args):
            await release_lock_exit.wait()
            events.append("lock_exit")

    async def _fake_finish(cid: Any, *, status: str, worker_id: str | None = None, **_kw: Any):
        assert cid == chat_id
        assert status == ERROR
        assert worker_id == hub.worker_id
        events.append("finish_generation")

    async def _fake_prepare(gen: ChatGeneration, *_args: Any) -> bool:
        await hub._fail_start(gen, 404, "Чат не найден")
        assert events == ["lock_enter", "finish_generation"]
        assert gen.ready.is_set()
        events.append("ready_observed")
        return False

    with (
        patch("app.services.generation.AsyncSessionLocal", return_value=FakeSessionCM()),
        patch("app.services.generation.claim_generation", new=AsyncMock(return_value=True)),
        patch("app.services.generation.chat_advisory_lock", return_value=TrackingLockCM()),
        patch("app.services.generation.finish_generation", side_effect=_fake_finish),
        patch.object(hub, "_prepare_turn", side_effect=_fake_prepare),
    ):
        start_task = asyncio.create_task(
            hub.start(
                chat_id=chat_id,
                user_id=user_id,
                message="hi",
                graph=MagicMock(),
                checkpointer=None,
            )
        )
        await asyncio.sleep(0.05)
        # start() must still wait for lock_exit / generation.finished before raising.
        assert not start_task.done()
        assert chat_id in hub._items
        release_lock_exit.set()
        with pytest.raises(Exception, match="Чат не найден"):
            await start_task

    assert chat_id not in hub._items
    assert events == ["lock_enter", "finish_generation", "ready_observed", "lock_exit"]


async def test_db_atomic_claim_and_worker_id_guards() -> None:
    user_id = uuid4()
    chat_id = uuid4()
    try:
        async with AsyncSessionLocal() as db:
            user = User(
                id=user_id,
                name="Gen Test",
                email=f"gen-{uuid4()}@example.com",
                password_hash="x",
                role="user",
                is_active=True,
            )
            db.add(user)
            await db.flush()
            db.add(Chat(id=chat_id, user_id=user_id, title="Lease test"))
            await db.commit()

            # Worker A claims fresh lease.
            assert (
                await claim_generation(db, chat_id=chat_id, user_id=user_id, worker_id="worker-a")
                is True
            )
            db.add(
                ChatGenerationEvent(
                    chat_id=chat_id,
                    payload='data: {"type":"message","content":"old"}\n\n',
                    created_at=datetime.now(timezone.utc),
                )
            )
            await db.commit()

            # Worker B cannot steal fresh running lease or wipe Worker A's events.
            assert (
                await claim_generation(db, chat_id=chat_id, user_id=user_id, worker_id="worker-b")
                is False
            )
            events_after_denied = await list_generation_events(chat_id)
            assert len(events_after_denied) == 1

            # Make Worker A lease stale so Worker B can atomically take over and clear old events.
            row = await db.get(ChatGenerationRow, chat_id)
            assert row is not None
            row.updated_at = datetime.now(timezone.utc) - STALE_AFTER - timedelta(seconds=5)
            await db.commit()

            assert (
                await claim_generation(db, chat_id=chat_id, user_id=user_id, worker_id="worker-b")
                is True
            )
            assert await list_generation_events(chat_id) == []

            # Stale Worker A cannot heartbeat or finish Worker B's active lease.
            await heartbeat_generation(chat_id, reply="stale", worker_id="worker-a")
            await finish_generation(
                chat_id, status=ERROR, reply="stale", error="boom", worker_id="worker-a"
            )
            db.expire_all()
            live = await db.get(ChatGenerationRow, chat_id)
            assert live is not None
            assert live.worker_id == "worker-b"
            assert live.status == RUNNING
            assert live.reply == ""

            # Worker B CAN heartbeat and finish its own lease.
            await heartbeat_generation(chat_id, reply="partial", worker_id="worker-b")
            db.expire_all()
            live = await db.get(ChatGenerationRow, chat_id)
            assert live is not None and live.reply == "partial"

            await finish_generation(chat_id, status=DONE, reply="final", worker_id="worker-b")
            db.expire_all()
            live = await db.get(ChatGenerationRow, chat_id)
            assert live is not None and live.status == DONE and live.reply == "final"

            await db.delete(user)
            await db.commit()
    finally:
        await engine.dispose()


async def test_db_upsert_streaming_bot_message_updates_last_only() -> None:
    user_id = uuid4()
    chat_id = uuid4()
    try:
        async with AsyncSessionLocal() as db:
            user = User(
                id=user_id,
                name="Stream Test",
                email=f"stream-{uuid4()}@example.com",
                password_hash="x",
                role="user",
                is_active=True,
            )
            db.add(user)
            await db.flush()
            chat = Chat(id=chat_id, user_id=user_id, title="Stream test")
            db.add(chat)
            await db.flush()
            db.add_all(
                [
                    Message(chat_id=chat_id, role="user", text="q1", seq=0),
                    Message(chat_id=chat_id, role="bot", text="a1", seq=1),
                    Message(chat_id=chat_id, role="user", text="q2", seq=2),
                ]
            )
            await db.commit()

            with patch("app.services.messages.list_chat_messages") as mock_list:
                created = await upsert_streaming_bot_message(db, chat_id, "partial 2")
                assert created is not None and created.seq == 3 and created.role == "bot"
                updated = await upsert_streaming_bot_message(db, chat_id, "final 2")
                assert updated is not None and updated.id == created.id and updated.text == "final 2"
                mock_list.assert_not_called()

            rows = list(
                await db.scalars(
                    select(Message).where(Message.chat_id == chat_id).order_by(Message.seq.asc())
                )
            )
            assert [(r.seq, r.role, r.text) for r in rows] == [
                (0, "user", "q1"),
                (1, "bot", "a1"),
                (2, "user", "q2"),
                (3, "bot", "final 2"),
            ]

            await db.delete(user)
            await db.commit()
    finally:
        await engine.dispose()


async def test_db_search_user_messages_and_backfill_usage() -> None:
    user_id = uuid4()
    chat_msg_id = uuid4()
    chat_title_id = uuid4()
    now = datetime.now(timezone.utc)
    token_word = f"needle-{uuid4().hex[:8]}"
    try:
        async with AsyncSessionLocal() as db:
            user = User(
                id=user_id,
                name="Search Backfill",
                email=f"sb-{uuid4()}@example.com",
                password_hash="x",
                role="user",
                is_active=True,
            )
            db.add(user)
            await db.flush()
            chat_msg = Chat(id=chat_msg_id, user_id=user_id, title="Normal chat", updated_at=now)
            chat_title = Chat(
                id=chat_title_id,
                user_id=user_id,
                title=f"Title {token_word}",
                updated_at=now + timedelta(seconds=10),
            )
            db.add_all([chat_msg, chat_title])
            await db.flush()
            db.add_all(
                [
                    Message(chat_id=chat_msg_id, role="user", text=f"old {token_word}", seq=0),
                    Message(chat_id=chat_msg_id, role="bot", text=f"new {token_word}", seq=1),
                ]
            )
            await db.commit()

            hits = await search_user_messages(db, user_id, token_word, limit=5)
            assert len(hits) == 2
            assert hits[0][0].id == chat_msg_id
            assert hits[0][1] is not None and hits[0][1].seq == 1
            assert hits[1][0].id == chat_title_id
            assert hits[1][1] is None

            assert len(await search_user_messages(db, user_id, token_word, limit=1)) == 1

            # Backfill inserts once and is idempotent on repeat.
            first_created = await backfill_estimated_usage(db)
            assert first_created >= 1
            second_created = await backfill_estimated_usage(db)
            assert second_created == 0
            rows = list(
                await db.scalars(select(TokenUsage).where(TokenUsage.chat_id == chat_msg_id))
            )
            assert len(rows) == 1

            await db.delete(user)
            await db.commit()
    finally:
        await engine.dispose()


def test_model_disable_reasoning_flag_controls_chat_openai_and_provider_probe():
    captured_chat_kwargs: list[dict[str, Any]] = []
    captured_probe_bodies: list[dict[str, Any]] = []

    class _FakeLLM:
        def __init__(self, **kwargs: Any) -> None:
            captured_chat_kwargs.append(kwargs)

    def _fake_open(_url: str, _settings: Any, *, data: bytes | None = None, timeout: float) -> Any:
        del timeout
        assert data is not None
        captured_probe_bodies.append(json.loads(data.decode("utf-8")))
        return {"choices": [{"message": {"content": "ок"}}], "usage": {"total_tokens": 4}}

    runtime = SimpleNamespace(
        model_name="qwen3",
        model_api_key="test-key",
        model_path="http://127.0.0.1:8080/v1",
        model_temperature=0.3,
        model_health_timeout_seconds=4.0,
        system_prompt="",
    )

    from app.services.provider import test_provider_model

    for flag in (False, True):
        app_settings = SimpleNamespace(model_disable_reasoning=flag)
        with (
            patch("app.agent.graph.get_runtime", return_value=runtime),
            patch("app.agent.graph.get_settings", return_value=app_settings),
            patch("app.agent.graph.ChatOpenAI", _FakeLLM),
            patch("app.services.provider.get_settings", return_value=app_settings),
            patch("app.services.provider.validate_model_url", lambda url: url),
            patch("app.services.provider._open", _fake_open),
        ):
            build_graph(checkpointer=None)  # type: ignore[arg-type]
            test_provider_model(runtime)  # type: ignore[arg-type]

    assert "extra_body" not in captured_chat_kwargs[0]
    assert "reasoning_effort" not in captured_probe_bodies[0]
    assert "chat_template_kwargs" not in captured_probe_bodies[0]

    assert captured_chat_kwargs[1]["extra_body"] == {
        "reasoning_effort": "none",
        "chat_template_kwargs": {"enable_thinking": False},
    }
    assert captured_probe_bodies[1]["reasoning_effort"] == "none"
    assert captured_probe_bodies[1]["chat_template_kwargs"] == {"enable_thinking": False}
