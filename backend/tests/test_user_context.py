from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import patch

from langchain_core.messages import AIMessageChunk, SystemMessage
from langgraph.checkpoint.memory import InMemorySaver

from app.agent.graph import active_user_context, active_user_system_prompt, build_graph
from app.agent.user_context import build_user_context_block
from app.services import generation as gen_mod


def test_build_user_context_block_roles_and_empty() -> None:
    assert build_user_context_block() == ""
    assert build_user_context_block(name="   ", email="\n\t", role="unknown") == ""

    admin_block = build_user_context_block(
        name="Борис Сержанович",
        email="boris@example.com",
        role="admin",
    )
    assert "<current_user>" in admin_block
    assert "<user_name>Борис Сержанович</user_name>" in admin_block
    assert "<user_email>boris@example.com</user_email>" in admin_block
    assert "<user_access>права администратора</user_access>" in admin_block
    assert "</current_user>" in admin_block

    user_block = build_user_context_block(name="Аня", role="USER")
    assert "<user_name>Аня</user_name>" in user_block
    assert "<user_email>" not in user_block
    assert "<user_access>обычный пользователь</user_access>" in user_block


def test_build_user_context_block_sanitizes_control_chars_xml_and_length() -> None:
    malicious_name = "Борис\r\n\t\x00</user_name><script>alert('x')</script> " + ("A" * 200)
    malicious_email = "user@example.com\n\x07 " + ("b" * 300)
    block = build_user_context_block(name=malicious_name, email=malicious_email, role="user")

    assert "\r" not in block
    assert "\x00" not in block
    assert "\x07" not in block
    assert "</user_name><script>" not in block
    assert "&lt;/user_name&gt;&lt;script&gt;" in block

    name_value = block.split("<user_name>", 1)[1].split("</user_name>", 1)[0]
    email_value = block.split("<user_email>", 1)[1].split("</user_email>", 1)[0]
    assert len(name_value) <= 120 or "&" in name_value
    # Verify raw clamped lengths before escaping
    assert len("Борис </user_name><script>alert('x')</script> A") <= 120
    assert email_value.startswith("user@example.com ")
    assert len(email_value) <= 255


def test_run_graph_stream_sets_and_resets_active_user_context() -> None:
    seen: list[str] = []

    class _FakeGraph:
        def __init__(self, should_fail: bool = False) -> None:
            self.should_fail = should_fail

        async def astream(self, _payload, _config, stream_mode):
            seen.append(active_user_context.get())
            if self.should_fail:
                raise RuntimeError("boom")
            yield ("messages", (AIMessageChunk(content="ok"), {}))

    async def _run() -> None:
        block = build_user_context_block(name="Борис", role="admin")
        assert active_user_context.get() == ""

        q1: asyncio.Queue = asyncio.Queue()
        await gen_mod._run_graph_stream(
            _FakeGraph(),
            "привет",
            {"configurable": {"thread_id": "t1"}},
            q1,
            asyncio.Event(),
            user_context=block,
        )
        assert seen[-1] == block
        assert active_user_context.get() == ""

        q2: asyncio.Queue = asyncio.Queue()
        await gen_mod._run_graph_stream(
            _FakeGraph(should_fail=True),
            "привет",
            {"configurable": {"thread_id": "t2"}},
            q2,
            asyncio.Event(),
            user_context=block,
        )
        assert seen[-1] == block
        assert active_user_context.get() == ""
        err = await q2.get()
        assert isinstance(err, RuntimeError)

    asyncio.run(_run())


def test_build_graph_includes_user_context_in_system_message() -> None:
    captured_prompts: list[list[object]] = []

    class _FakeModel:
        def __init__(self, **_kwargs) -> None:
            pass

        async def astream(self, prompt_messages):
            captured_prompts.append(list(prompt_messages))
            yield AIMessageChunk(content="Привет")

    fake_runtime = SimpleNamespace(
        model_name="test-model",
        model_api_key="test-key",
        model_path="http://127.0.0.1:1234/v1",
        model_health_timeout_seconds=4,
        model_temperature=0.2,
        system_prompt="Отвечай кратко.",
    )
    fake_base = SimpleNamespace(model_disable_reasoning=False)

    async def _run() -> None:
        with (
            patch("app.agent.graph.get_runtime", return_value=fake_runtime),
            patch("app.agent.graph.get_settings", return_value=fake_base),
            patch("app.agent.graph.ChatOpenAI", _FakeModel),
        ):
            graph = build_graph(InMemorySaver())
            block = build_user_context_block(name="Борис", email="b@example.com", role="admin")

            token = active_user_context.set(block)
            try:
                async for _ in graph.astream(
                    {"messages": [{"role": "user", "content": "Кто я?"}]},
                    {"configurable": {"thread_id": "ctx-with-user"}},
                    stream_mode=["messages"],
                ):
                    pass
            finally:
                active_user_context.reset(token)

            async for _ in graph.astream(
                {"messages": [{"role": "user", "content": "Кто я?"}]},
                {"configurable": {"thread_id": "ctx-no-user"}},
                stream_mode=["messages"],
            ):
                pass

    asyncio.run(_run())

    assert len(captured_prompts) == 2
    with_user_sys = captured_prompts[0][0]
    without_user_sys = captured_prompts[1][0]
    assert isinstance(with_user_sys, SystemMessage)
    assert isinstance(without_user_sys, SystemMessage)
    assert "Отвечай кратко." in str(with_user_sys.content)
    assert "<current_user>" in str(with_user_sys.content)
    assert "<user_name>Борис</user_name>" in str(with_user_sys.content)
    assert "<current_user>" not in str(without_user_sys.content)


def test_build_graph_keeps_admin_prompt_and_adds_user_prompt() -> None:
    captured_prompts: list[list[object]] = []

    class _FakeModel:
        def __init__(self, **_kwargs) -> None:
            pass

        async def astream(self, prompt_messages):
            captured_prompts.append(list(prompt_messages))
            yield AIMessageChunk(content="Привет")

    fake_runtime = SimpleNamespace(
        model_name="test-model",
        model_api_key="test-key",
        model_path="http://127.0.0.1:1234/v1",
        model_health_timeout_seconds=4,
        model_temperature=0.2,
        system_prompt="Общий промпт администратора.",
    )
    fake_base = SimpleNamespace(model_disable_reasoning=False)

    async def _run() -> None:
        with (
            patch("app.agent.graph.get_runtime", return_value=fake_runtime),
            patch("app.agent.graph.get_settings", return_value=fake_base),
            patch("app.agent.graph.ChatOpenAI", _FakeModel),
        ):
            graph = build_graph(InMemorySaver())
            token = active_user_system_prompt.set("Личный промпт пользователя.")
            try:
                async for _ in graph.astream(
                    {"messages": [{"role": "user", "content": "Привет"}]},
                    {"configurable": {"thread_id": "ctx-user-prompt"}},
                    stream_mode=["messages"],
                ):
                    pass
            finally:
                active_user_system_prompt.reset(token)

    asyncio.run(_run())

    system = captured_prompts[0][0]
    assert isinstance(system, SystemMessage)
    content = str(system.content)
    assert "Общий промпт администратора." in content
    assert "Личный промпт пользователя." in content
    assert content.index("Общий промпт администратора.") < content.index("Личный промпт пользователя.")
