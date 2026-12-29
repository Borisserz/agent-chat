from datetime import date

from app.services.greeting import (
    build_home_greeting,
    clear_greeting_cache,
    fallback_greeting,
    parse_greeting_reply,
)


def test_parse_greeting_reply_reads_json_inside_text() -> None:
    parsed = parse_greeting_reply(
        'Вот ответ: {"title": "Добрый день, Илья", "subtitle": "Чем займёмся?"}'
    )
    assert parsed == {
        "title": "Добрый день, Илья",
        "subtitle": "Чем займёмся?",
        "source": "model",
    }


def test_parse_greeting_reply_rejects_empty_fields() -> None:
    assert parse_greeting_reply('{"title": "", "subtitle": "ок"}') is None
    assert parse_greeting_reply("просто текст") is None
    assert parse_greeting_reply('{"title": "Good afternoon, Ilya", "subtitle": "What shall we do?"}') is None


def test_fallback_greeting_hides_latin_first_name() -> None:
    greeting = fallback_greeting("Ilya Petrov", 16, today=date(2026, 12, 29))
    assert greeting["title"] == "Добрый день"
    assert greeting["source"] == "fallback"
    russian = fallback_greeting("Илья Петров", 16, today=date(2026, 12, 29))
    assert russian["title"] == "Добрый день, Илья"


def test_build_home_greeting_uses_model_reply(monkeypatch) -> None:
    clear_greeting_cache()
    monkeypatch.setattr(
        "app.services.greeting.complete_provider_text",
        lambda settings, prompt, **kwargs: '{"title":"Добрый день, Илья","subtitle":"С чего начнём?"}',
    )
    greeting = build_home_greeting("user-1", "Ilya", 16)
    assert greeting["title"] == "Добрый день, Илья"
    assert greeting["source"] == "model"
    cached = build_home_greeting("user-1", "Ilya", 16)
    assert cached["title"] == "Добрый день, Илья"


def test_build_home_greeting_fresh_skips_cache(monkeypatch) -> None:
    clear_greeting_cache()
    replies = [
        '{"title":"Добрый день, Илья","subtitle":"С чего начнём?"}',
        '{"title":"Добрый день, Илья","subtitle":"С чего начнём?"}',
        '{"title":"Добрый день, Илья","subtitle":"Что разберём дальше?"}',
    ]
    prompts: list[str] = []

    def fake_complete(settings, prompt: str, **kwargs) -> str:
        prompts.append(prompt)
        return replies.pop(0)

    monkeypatch.setattr("app.services.greeting.complete_provider_text", fake_complete)
    first = build_home_greeting("user-3", "Ilya", 16)
    second = build_home_greeting("user-3", "Ilya", 16, fresh=True)
    assert first["subtitle"] == "С чего начнём?"
    assert second["subtitle"] == "Что разберём дальше?"
    assert "С чего начнём?" in prompts[1]
    assert len(prompts) == 3


def test_build_home_greeting_retries_unparsed_reply(monkeypatch) -> None:
    clear_greeting_cache()
    replies = [
        "We need to output JSON with title and subtitle.",
        '{"title":"Добрый день, Илья","subtitle":"С чего начнём?"}',
    ]

    def fake_complete(settings, prompt: str, **kwargs) -> str:
        return replies.pop(0)

    monkeypatch.setattr("app.services.greeting.complete_provider_text", fake_complete)
    greeting = build_home_greeting("user-4", "Ilya", 16)
    assert greeting["subtitle"] == "С чего начнём?"
    assert greeting["source"] == "model"


def test_build_home_greeting_falls_back_when_model_fails(monkeypatch) -> None:
    clear_greeting_cache()
    calls = 0

    def boom(settings, prompt, **kwargs):
        nonlocal calls
        calls += 1
        raise RuntimeError("model down")

    monkeypatch.setattr("app.services.greeting.complete_provider_text", boom)
    greeting = build_home_greeting("user-2", "Ilya", 8)
    assert greeting["title"] == "Доброе утро"
    assert greeting["source"] == "fallback"
    assert calls == 1

    # Failure cooldown skips outbound LLM until cache is cleared.
    second = build_home_greeting("user-2", "Ilya", 8, fresh=True)
    assert second["source"] == "fallback"
    assert calls == 1


def test_parse_greeting_reply_ignores_earlier_non_greeting_braces() -> None:
    raw = 'Reasoning: {step: 1} then {"title": "Добрый вечер, Борис", "subtitle": "Поехали?"}'
    parsed = parse_greeting_reply(raw)
    assert parsed == {
        "title": "Добрый вечер, Борис",
        "subtitle": "Поехали?",
        "source": "model",
    }
