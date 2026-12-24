from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from langchain_core.messages import AIMessageChunk, HumanMessage, SystemMessage
from langgraph.checkpoint.memory import InMemorySaver

from app.agent.emoji_filter import (
    NO_EMOJI_SYSTEM_INSTRUCTION,
    StreamingEmojiFilter,
    strip_emojis,
)
from app.agent.graph import build_graph


def test_strip_emojis_standalone_zwj_flags_keycaps_and_spacing() -> None:
    assert strip_emojis("Привет 🚀 мир") == "Привет мир"
    assert strip_emojis("Привет 🚀 🔥 мир") == "Привет мир"
    assert strip_emojis("Готово! ✅") == "Готово!"
    assert strip_emojis("Готово ✅.") == "Готово."
    assert strip_emojis("Привет ✅, мир") == "Привет, мир"
    assert strip_emojis("🚀 Старт") == "Старт"
    assert strip_emojis("🚀") == ""

    # ZWJ families, professions, skin tones, and tag-sequence flags.
    assert strip_emojis("Семья: 👨‍👩‍👧‍👦 и разработчик 👩‍💻!") == "Семья: и разработчик!"
    assert strip_emojis("Ок 👍🏽 отлично") == "Ок отлично"
    assert strip_emojis("Флаги: 🇧🇾 🇺🇸 🏴󠁧󠁢󠁳󠁣󠁴󠁿 готово") == "Флаги: готово"
    assert strip_emojis("Радуга 🏳️‍🌈 и глаз 👁️‍🗨️") == "Радуга и глаз"
    assert strip_emojis("Значки ©️ ®️ ™️ ℹ️") == "Значки"

    # Keycaps removed ONLY when U+20E3 is present.
    assert strip_emojis("1️⃣ Первый\n2️⃣ Второй\n#️⃣ Тег\n*️⃣ Звезда") == (
        "Первый\nВторой\nТег\nЗвезда"
    )
    assert strip_emojis("Шаги 1, 2, 3 #1 *важно*") == "Шаги 1, 2, 3 #1 *важно*"


def test_strip_emojis_markdown_and_code_indentation() -> None:
    assert strip_emojis("- ✅ Пункт 1\n  - 🔥 Подпункт 2") == "- Пункт 1\n  - Подпункт 2"
    assert strip_emojis("### 🚀 Старт проекта") == "### Старт проекта"
    assert strip_emojis("> 💡 Важная мысль") == "> Важная мысль"
    assert strip_emojis("**✅ Готово**") == "**Готово**"
    assert strip_emojis("(🚀 тест)") == "(тест)"

    code = (
        "```python\n"
        "def compute(x: int) -> int:\n"
        "    # 🚀 fast path\n"
        "    return x * 2  # keep spacing\n"
        "```\n"
    )
    assert strip_emojis(code) == (
        "```python\n"
        "def compute(x: int) -> int:\n"
        "    # fast path\n"
        "    return x * 2  # keep spacing\n"
        "```\n"
    )

    clean_code = "def foo():\n    a = 1  # two spaces\n    return a\n"
    assert strip_emojis(clean_code) == clean_code


def test_strip_emojis_preserves_text_arrows_dashes_bullets_math_and_digits() -> None:
    preserved = (
        "Кириллица и Latin 0123456789 #tag *bold*\n"
        "Стрелки: → ← ↑ ↓ ↔\n"
        "Тире и маркеры: — – • ·\n"
        "Математика: ≤ ≥ ≠ ± × ÷ ∞ ∑ √ ≈\n"
    )
    assert strip_emojis(preserved) == preserved


@pytest.mark.parametrize(
    ("chunks", "expected"),
    [
        (["Привет ", "🚀", " мир"], "Привет мир"),
        (["- ", "✅", " Пункт"], "- Пункт"),
        (["### ", "🔥", " ", "Заголовок"], "### Заголовок"),
        (["1", "\uFE0F", "\u20E3", " Первый"], "Первый"),
        (["#", "\uFE0F\u20E3", " Тег"], "Тег"),
        (["👨", "\u200D", "💻", " dev"], "dev"),
        (["👨", "\u200D👩\u200D", "👧\u200D👦", " ok"], "ok"),
        (["🇧", "🇾", " Минск"], "Минск"),
        (["Готово", " ✅", "\n", "Дальше"], "Готово\nДальше"),
        (["Привет ", "🚀", "."], "Привет."),
        (["©", "\uFE0F", " 2026"], "2026"),
        (["Ответ: ", "5"], "Ответ: 5"),
        (["Номер ", "123456"], "Номер 123456"),
        (["def f():\n    ", "🚀", " pass"], "def f():\n    pass"),
        (["def f():\n    ", "return 1  # ", "🎉", "\n"], "def f():\n    return 1  #\n"),
    ],
)
def test_streaming_emoji_filter_handles_split_chunks_and_flush(
    chunks: list[str],
    expected: str,
) -> None:
    flt = StreamingEmojiFilter()
    out = "".join(flt.feed(chunk) for chunk in chunks) + flt.flush()
    assert out == expected


def test_streaming_emoji_filter_char_by_char_matches_strip_emojis() -> None:
    samples = [
        "Привет 🚀 мир! 1️⃣\n- ✅ Пункт\n### 🔥 Заголовок\n👨\u200D💻 🇧🇾 ≤ ≥ → — 42",
        "```python\n    # 🎉\n    x = 1  # ok\n```",
    ]
    for sample in samples:
        flt = StreamingEmojiFilter()
        streamed = "".join(flt.feed(ch) for ch in sample) + flt.flush()
        assert streamed == strip_emojis(sample)


def test_graph_prepends_no_emoji_instruction_and_sanitizes_checkpoint() -> None:
    captured_messages: list[list[object]] = []

    class _FakeModel:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def astream(self, messages):
            captured_messages.append(list(messages))
            for idx, piece in enumerate(("Привет ", "🚀 мир! ", "1️⃣")):
                yield AIMessageChunk(
                    content=piece,
                    id="ai-msg-1",
                    usage_metadata=(
                        {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}
                        if idx == 2
                        else None
                    ),
                    response_metadata={"finish_reason": "stop"} if idx == 2 else {},
                )

    runtime = SimpleNamespace(
        model_health_timeout_seconds=4.0,
        model_name="test-model",
        model_api_key="test-key",
        model_path="http://127.0.0.1:1234/v1",
        model_temperature=0.0,
        system_prompt="",
    )

    async def _run() -> None:
        checkpointer = InMemorySaver()
        with (
            patch("app.agent.graph.get_runtime", return_value=runtime),
            patch("app.agent.graph.ChatOpenAI", _FakeModel),
        ):
            graph = build_graph(checkpointer)
            config = {"configurable": {"thread_id": "emoji-test-thread"}}
            await graph.ainvoke(
                {"messages": [HumanMessage(content="Тест")]},
                config=config,
            )
            snapshot = await graph.aget_state(config)
            assert len(captured_messages) == 1
            first_msg = captured_messages[0][0]
            assert isinstance(first_msg, SystemMessage)
            assert first_msg.content == NO_EMOJI_SYSTEM_INSTRUCTION

            ai_msg = snapshot.values["messages"][-1]
            assert ai_msg.content == "Привет мир!"
            assert ai_msg.id == "ai-msg-1"
            assert ai_msg.usage_metadata == {
                "input_tokens": 10,
                "output_tokens": 5,
                "total_tokens": 15,
            }
            assert ai_msg.response_metadata.get("finish_reason") == "stop"

    asyncio.run(_run())


def test_generation_stream_turn_filters_split_emojis_and_flushes_tail() -> None:
    import json
    import uuid
    from contextlib import asynccontextmanager

    from app.services import generation as gen_mod

    class _FakeStreamingGraph:
        async def astream(self, _payload, _config, stream_mode):
            assert stream_mode == ["messages"]
            for piece in ("Привет ", "🚀", " мир, шаг ", "1", "\uFE0F", "\u20E3", " — ", "5"):
                yield ("messages", (AIMessageChunk(content=piece), {}))

    @asynccontextmanager
    async def _fake_session():
        yield object()

    async def _noop(*args, **kwargs):
        return None

    async def _no_cancel(_chat_id):
        return False

    async def _run() -> None:
        hub = gen_mod.GenerationHub()
        gen = gen_mod.ChatGeneration(
            chat_id=uuid.uuid4(),
            user_id=uuid.uuid4(),
            message="Тест",
        )
        state = gen_mod._TurnState()
        settings = SimpleNamespace(stream_persist_interval_seconds=0.0)
        persisted: list[str] = []

        async def _record_persist(_db, _chat_id, reply: str) -> None:
            persisted.append(reply)

        with (
            patch.object(gen_mod, "AsyncSessionLocal", _fake_session),
            patch.object(gen_mod, "generation_cancel_requested", _no_cancel),
            patch.object(gen_mod, "heartbeat_generation", _noop),
            patch.object(gen_mod, "upsert_streaming_bot_message", _record_persist),
            patch.object(gen_mod, "append_generation_event", _noop),
        ):
            await hub._stream_turn(
                gen,
                _FakeStreamingGraph(),
                {"configurable": {"thread_id": str(gen.chat_id)}},
                settings,
                state,
            )

        sse_contents = [
            json.loads(ev.removeprefix("data: ").strip())["content"]
            for ev in gen.events
        ]
        assert state.completed is True
        assert "".join(sse_contents) == "Привет мир, шаг — 5"
        assert gen.reply == "Привет мир, шаг — 5"
        assert persisted[-1] == "Привет мир, шаг — 5"

    asyncio.run(_run())

