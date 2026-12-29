from __future__ import annotations

import urllib.error
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from langchain_core.messages import AIMessageChunk
from langgraph.checkpoint.memory import InMemorySaver

from app.agent.graph import build_graph
from app.core.runtime import get_runtime
from app.services import generation as gen_mod
from app.services import model_context as mc
from app.services.documents.tokens import estimate_document_tokens
from app.services.generation import ChatGeneration, GenerationHub, _TurnState


def _settings(**overrides: Any) -> SimpleNamespace:
    values = {
        "model_path": "http://127.0.0.1:8080/v1",
        "model_name": "qwen",
        "model_api_key": "",
        "model_context_window": 40000,
        "model_health_timeout_seconds": 4.0,
        "model_temperature": 0.7,
        "system_prompt": "",
        "stream_persist_interval_seconds": 0.3,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


@pytest.fixture(autouse=True)
def _reset_cache():
    mc.clear_model_context_cache()
    yield
    mc.clear_model_context_cache()


def _http_error(url: str, code: int = 404) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(url, code, "error", {}, None)  # type: ignore[arg-type]


def test_estimate_counts_table_digits_and_pipes_densely() -> None:
    table = "| 123456 | 78.90 | 2024-05-12 |\n" * 100
    assert estimate_document_tokens(table) > len(table) // 2
    assert estimate_document_tokens("a" * 400) == 100
    assert estimate_document_tokens("а" * 260) == 100


def test_server_root_strips_v1() -> None:
    assert mc.server_root("http://127.0.0.1:8080/v1/") == "http://127.0.0.1:8080"
    assert mc.server_root("http://host/llm/v1") == "http://host/llm"


def test_effective_window_clamps_to_llama_props(monkeypatch) -> None:
    monkeypatch.setattr(mc, "_discovery_enabled", lambda: True)

    def fake_open(url, _settings, *, data=None, timeout):
        assert "/props" in url
        return {"default_generation_settings": {"n_ctx": 31232}}

    monkeypatch.setattr(mc.provider, "_open", fake_open)
    assert mc.effective_context_window(_settings()) == 31232
    assert mc.effective_context_window(_settings(model_context_window=16000)) == 16000


def test_effective_window_falls_back_to_models_metadata(monkeypatch) -> None:
    monkeypatch.setattr(mc, "_discovery_enabled", lambda: True)

    def fake_open(url, _settings, *, data=None, timeout):
        if url.endswith("/v1/models"):
            return {"data": [{"id": "qwen", "max_model_len": 8192}]}
        raise _http_error(url)

    monkeypatch.setattr(mc.provider, "_open", fake_open)
    assert mc.effective_context_window(_settings()) == 8192


def test_remote_provider_clamps_to_reported_context(monkeypatch) -> None:
    monkeypatch.setattr(mc, "_discovery_enabled", lambda: True)
    monkeypatch.setattr(mc.provider, "_provider_base", lambda s: s.model_path)

    def fake_open(url, _settings, *, data=None, timeout):
        if str(url).endswith("/models"):
            return {"data": [{"id": "qwen", "context_length": 10000}]}
        raise AssertionError(f"unexpected probe {url}")

    monkeypatch.setattr(mc.provider, "_open", fake_open)
    settings = _settings(
        model_path="https://openrouter.ai/api/v1",
        model_context_window=50000,
    )
    assert mc.effective_context_window(settings) == 10000
    assert mc.count_server_tokens(settings, "hello") is None


def test_count_server_tokens_supports_llama_and_vllm(monkeypatch) -> None:
    import json

    monkeypatch.setattr(mc, "_discovery_enabled", lambda: True)

    def llama(url, _settings, *, data=None, timeout):
        body = json.loads(data)
        return {"tokens": list(range(len(body["content"])))}

    monkeypatch.setattr(mc.provider, "_open", llama)
    assert mc.count_server_tokens(_settings(), "abcd") == 4

    mc.clear_model_context_cache()

    def vllm(url, _settings, *, data=None, timeout):
        body = json.loads(data)
        if "prompt" not in body:
            raise _http_error(url, 400)
        return {"count": 7, "tokens": [1] * 7}

    monkeypatch.setattr(mc.provider, "_open", vllm)
    assert mc.count_server_tokens(_settings(), "abcd") == 7


def test_turn_document_budget_leaves_room_for_history_and_reply() -> None:
    assert mc.turn_document_budget(24000, 40000, 500) == 24000
    assert mc.turn_document_budget(24000, 40000, 20000) == 16000
    assert mc.turn_document_budget(24000, 40000, 39000) == 0


def test_detect_context_overflow_parses_provider_errors() -> None:
    llama = RuntimeError(
        "Error code: 400 - request (48666 tokens) exceeds the available context size "
        "(31232 tokens), try increasing it"
    )
    assert mc.detect_context_overflow(llama) == mc.ContextOverflow(48666, 31232)
    openai = RuntimeError(
        "This model's maximum context length is 8192 tokens. "
        "However, your messages resulted in 9000 tokens."
    )
    assert mc.detect_context_overflow(openai) == mc.ContextOverflow(9000, 8192)
    assert mc.detect_context_overflow(RuntimeError("connection refused")) is None


def test_overflow_retry_budget_fits_reported_limit() -> None:
    overflow = mc.ContextOverflow(48666, 31232)
    budget = mc.overflow_retry_budget(24000, 24000, 300, overflow)
    ratio = 48666 / 24300
    assert 0 < budget < 24000
    assert (budget + 300) * ratio < 31232


class _Session:
    async def __aenter__(self):
        return object()

    async def __aexit__(self, *_args):
        return False


async def test_fit_documents_to_server_repacks_oversized_context() -> None:
    generation = ChatGeneration(chat_id=uuid4(), user_id=uuid4(), message="hi")
    state = _TurnState(text_doc_budget=1000, text_doc_tokens=1000)

    async def fake_build(_db, _chat_id, budget, **_kwargs):
        return "x" * budget, budget

    with (
        patch.object(gen_mod, "AsyncSessionLocal", return_value=_Session()),
        patch.object(gen_mod, "build_document_context_block", side_effect=fake_build),
        patch.object(gen_mod, "count_server_tokens", side_effect=lambda _s, t: len(t) * 2),
    ):
        text, actual = await gen_mod._fit_documents_to_server(
            _settings(), generation, state, "x" * 1000
        )

    assert actual is not None and actual <= 1000
    assert len(text) == state.text_doc_tokens


async def test_stream_retries_with_smaller_documents_after_overflow() -> None:
    prompts: list[list[Any]] = []

    class FakeModel:
        def astream(self, messages: list[Any]):
            prompts.append(list(messages))

            async def _gen():
                system = messages[0].content
                if len(system) > 600:
                    raise RuntimeError(
                        "request (2000 tokens) exceeds the available context size (1000 tokens)"
                    )
                yield AIMessageChunk(content="Готово")

            return _gen()

    settings = _settings()
    with (
        patch("app.agent.graph.get_runtime", return_value=settings),
        patch("app.agent.graph.ChatOpenAI", return_value=FakeModel()),
    ):
        graph = build_graph(InMemorySaver())

    hub = GenerationHub()
    chat_id = uuid4()
    generation = ChatGeneration(chat_id=chat_id, user_id=uuid4(), message="сводка")
    config = {"configurable": {"thread_id": str(chat_id)}}
    state = _TurnState(
        doc_ctx_text="d" * 1000,
        text_doc_budget=1000,
        text_doc_tokens=1000,
        doc_prompt_tokens=1000,
        other_prompt_tokens=50,
    )

    async def fake_build(_db, _chat_id, budget, **_kwargs):
        return "d" * budget, budget

    with (
        patch.object(gen_mod, "AsyncSessionLocal", return_value=_Session()),
        patch.object(gen_mod, "build_document_context_block", side_effect=fake_build),
        patch.object(gen_mod, "generation_cancel_requested", new=AsyncMock(return_value=False)),
        patch.object(gen_mod, "heartbeat_generation", new=AsyncMock()),
        patch.object(gen_mod, "upsert_streaming_bot_message", new=AsyncMock()),
        patch.object(hub, "_publish", new=AsyncMock()),
    ):
        await hub._stream_within_context(generation, graph, config, settings, state)

    assert len(prompts) == 2
    assert generation.reply == "Готово"
    assert state.completed is True
    snapshot = await graph.aget_state(config)
    assert [m.content for m in snapshot.values["messages"]] == ["сводка", "Готово"]
    assert mc.effective_context_window(settings) == 1000


def test_provider_and_model_context_agree_on_loaded_context_length() -> None:
    entry = {
        "id": "qwen-local",
        "owned_by": "lmstudio",
        "context_length": 131072,
        "loaded_context_length": 32768,
    }
    payload = {"data": [entry]}
    settings = replace(
        get_runtime(),
        model_path="http://127.0.0.1:8080/v1",
        model_name="qwen-local",
        model_api_key="",
    )
    with patch("app.services.provider._open", return_value=payload):
        listed = mc.provider.list_provider_models(settings)
        reachable, found, window = mc.inspect_provider_model(settings, "qwen-local")
    assert listed["models"][0]["context_length"] == 32768
    assert (reachable, found, window) == (True, True, 32768)


def test_inspect_provider_model_skips_discover_on_error_or_missing() -> None:
    settings = replace(
        get_runtime(),
        model_path="http://127.0.0.1:8080/v1",
        model_name="missing-model",
        model_api_key="",
    )
    with (
        patch("app.services.provider._open", side_effect=OSError("down")),
        patch.object(mc, "discover_server_window") as discover_mock,
    ):
        assert mc.inspect_provider_model(settings, "missing-model") == (False, None, None)
        discover_mock.assert_not_called()

    with (
        patch("app.services.provider._open", return_value={"data": [{"id": "other-model"}]}),
        patch.object(mc, "discover_server_window") as discover_mock,
    ):
        assert mc.inspect_provider_model(settings, "missing-model") == (True, False, None)
        discover_mock.assert_not_called()
