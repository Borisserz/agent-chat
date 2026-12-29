import asyncio
from contextvars import ContextVar
from typing import Annotated, Any, TypedDict

from langchain_core.messages import AIMessage, AnyMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import START, StateGraph
from langgraph.graph.message import add_messages

from app.agent.emoji_filter import NO_EMOJI_SYSTEM_INSTRUCTION, strip_emojis
from app.agent.user_context import build_user_preferences_block
from app.core.config import get_settings
from app.core.model_url import reachable_model_url
from app.core.runtime import get_runtime

cancel_generation: ContextVar[asyncio.Event | None] = ContextVar(
    "cancel_generation",
    default=None,
)
active_user_context: ContextVar[str] = ContextVar(
    "active_user_context",
    default="",
)
active_user_system_prompt: ContextVar[str] = ContextVar(
    "active_user_system_prompt",
    default="",
)
active_document_context: ContextVar[str] = ContextVar(
    "active_document_context",
    default="",
)
active_vision_parts: ContextVar[tuple[dict[str, Any], ...]] = ContextVar(
    "active_vision_parts",
    default=(),
)


class State(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]


def extract_content_text(content: Any) -> str:
    """Extract concatenated plain text from string or multimodal block-list content."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get("text")
                if isinstance(text, str):
                    parts.append(text)
        return "".join(parts)
    return str(content)


def build_graph(checkpointer: BaseCheckpointSaver):
    settings = get_runtime()
    raw_timeout = settings.model_health_timeout_seconds
    request_timeout = (
        max(60.0, float(raw_timeout) * 15) if isinstance(raw_timeout, (int, float)) else 60.0
    )
    model_kwargs: dict[str, Any] = {}
    if get_settings().model_disable_reasoning:
        model_kwargs["extra_body"] = {
            "reasoning_effort": "none",
            "chat_template_kwargs": {"enable_thinking": False},
        }
    model = ChatOpenAI(
        model=settings.model_name,
        api_key=settings.model_api_key or "not-needed",
        base_url=reachable_model_url(settings.model_path),
        streaming=True,
        stream_usage=True,
        temperature=settings.model_temperature,
        timeout=request_timeout,
        **model_kwargs,
    )

    async def agent(state: State) -> dict:
        assembled: Any = None
        prompt_messages: list[Any] = list(state["messages"])
        system_parts = [
            part
            for part in (
                NO_EMOJI_SYSTEM_INSTRUCTION,
                settings.system_prompt.strip(),
                build_user_preferences_block(active_user_system_prompt.get()),
                active_user_context.get().strip(),
                active_document_context.get().strip(),
            )
            if part
        ]
        if system_parts:
            prompt_messages = [SystemMessage(content="\n\n".join(system_parts)), *prompt_messages]
        vision_parts = active_vision_parts.get()
        if vision_parts and prompt_messages:
            for idx in range(len(prompt_messages) - 1, -1, -1):
                candidate = prompt_messages[idx]
                if getattr(candidate, "type", None) != "human":
                    continue
                already_has_images = isinstance(candidate.content, list) and any(
                    isinstance(part, dict) and part.get("type") == "image_url"
                    for part in candidate.content
                )
                if not already_has_images:
                    prompt_messages = [
                        *prompt_messages[:idx],
                        HumanMessage(
                            content=[
                                *vision_parts,
                                {"type": "text", "text": extract_content_text(candidate.content)},
                            ],
                            id=getattr(candidate, "id", None),
                        ),
                        *prompt_messages[idx + 1 :],
                    ]
                break
        stream = model.astream(prompt_messages)
        iterator = stream.__aiter__()
        cancelled = False
        try:
            while True:
                event = cancel_generation.get()
                next_chunk = asyncio.create_task(iterator.__anext__())
                while not next_chunk.done():
                    if event is not None and event.is_set():
                        cancelled = True
                        next_chunk.cancel()
                        break
                    await asyncio.wait({next_chunk}, timeout=0.2)
                if cancelled:
                    try:
                        await next_chunk
                    except (asyncio.CancelledError, StopAsyncIteration):
                        pass
                    break
                try:
                    chunk = next_chunk.result()
                except StopAsyncIteration:
                    break
                piece = extract_content_text(chunk.content)
                has_usage = bool(getattr(chunk, "usage_metadata", None))
                has_response_meta = bool(getattr(chunk, "response_metadata", None))
                has_tool_calls = bool(
                    getattr(chunk, "tool_call_chunks", None)
                    or getattr(chunk, "tool_calls", None)
                    or getattr(chunk, "invalid_tool_calls", None)
                )
                if not piece and not has_usage and not has_response_meta and not has_tool_calls:
                    continue
                assembled = chunk if assembled is None else assembled + chunk
        finally:
            aclose = getattr(stream, "aclose", None)
            if aclose is not None:
                try:
                    await aclose()
                except Exception:
                    pass
        if assembled is None:
            return {"messages": []}
        text = extract_content_text(assembled.content)
        cleaned_text = strip_emojis(text)
        raw_tool_calls = list(getattr(assembled, "tool_calls", None) or [])
        raw_invalid_tool_calls = list(getattr(assembled, "invalid_tool_calls", None) or [])
        if cancelled and not cleaned_text.strip():
            return {"messages": []}
        if cleaned_text != text or (cancelled and (raw_tool_calls or raw_invalid_tool_calls)):
            assembled = AIMessage(
                content=cleaned_text,
                id=getattr(assembled, "id", None),
                tool_calls=[] if cancelled else raw_tool_calls,
                invalid_tool_calls=[] if cancelled else raw_invalid_tool_calls,
                usage_metadata=getattr(assembled, "usage_metadata", None),
                response_metadata=dict(getattr(assembled, "response_metadata", None) or {}),
                additional_kwargs=dict(getattr(assembled, "additional_kwargs", None) or {}),
            )
        return {"messages": [assembled]}

    return (
        StateGraph(State)
        .add_node("agent", agent)
        .add_edge(START, "agent")
        .compile(checkpointer=checkpointer)
    )


def checkpoint_messages_to_public(messages: list[Any]) -> list[dict[str, str]]:
    public: list[dict[str, str]] = []
    for index, message in enumerate(messages):
        if not isinstance(message, BaseMessage):
            continue
        text = extract_content_text(message.content)
        if message.type == "human":
            role = "user"
        elif message.type in {"ai", "AIMessageChunk"}:
            role = "bot"
            if not text.strip():
                continue
        else:
            continue
        public.append(
            {
                "id": getattr(message, "id", None) or f"{role}_{index}",
                "role": role,
                "text": text,
            }
        )
    return public
