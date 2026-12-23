from langchain_core.messages import AIMessage, HumanMessage

from app.services.messages import last_ai_text


def test_cancelled_turn_does_not_reuse_previous_assistant_reply() -> None:
    previous = [HumanMessage(content="старый"), AIMessage(content="старый ответ")]
    current = previous + [HumanMessage(content="новый")]
    extras = current[len(previous) :]
    assert last_ai_text(current) == "старый ответ"
    assert last_ai_text(extras) == ""


async def test_stream_turn_skips_graph_task_when_cancelled_early(monkeypatch) -> None:
    import asyncio
    import uuid
    from types import SimpleNamespace

    from app.services import generation as gen_mod

    called = False

    async def _fail_if_called(*args, **kwargs):
        nonlocal called
        called = True

    monkeypatch.setattr(gen_mod, "_run_graph_stream", _fail_if_called)
    hub = gen_mod.GenerationHub()
    cancel_event = asyncio.Event()
    cancel_event.set()
    gen = SimpleNamespace(chat_id=uuid.uuid4(), message="hi", cancel_event=cancel_event, reply="")
    state = gen_mod._TurnState(previous_messages=[])
    await hub._stream_turn(gen, graph=None, config={}, settings=SimpleNamespace(), state=state)
    assert state.cancelled is True
    assert state.graph_task is None
    assert called is False


async def test_get_current_user_rejects_malformed_ver_claim(monkeypatch) -> None:
    import uuid
    from types import SimpleNamespace

    from fastapi import HTTPException
    from starlette.requests import Request

    from app.api import deps

    uid = uuid.uuid4()
    monkeypatch.setattr(
        deps,
        "decode_access_token",
        lambda token, settings: {"sub": str(uid), "ver": "not-an-int"},
    )
    monkeypatch.setattr(
        deps,
        "get_user_by_id",
        lambda db, user_id: _async_val(SimpleNamespace(id=uid, is_active=True, token_version=0)),
    )
    req = Request({"type": "http", "headers": []})
    creds = SimpleNamespace(credentials="tok")
    try:
        await deps.get_current_user(req, creds=creds, db=None, settings=SimpleNamespace(auth_cookie_name="c"))
    except HTTPException as exc:
        assert exc.status_code == 401
    else:
        raise AssertionError("malformed ver claim must raise 401")


async def _async_val(value):
    return value
