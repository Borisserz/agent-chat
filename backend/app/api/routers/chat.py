import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessageChunk, BaseMessage
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.user import User
from app.schemas.chat import ChatRequest
from app.services.chats import derive_chat_title, get_user_chat, touch_user_chat

router = APIRouter(prefix="/api", tags=["chat"])


def message_to_dict(message: BaseMessage) -> dict[str, Any]:
    content = message.content if isinstance(message.content, str) else str(message.content)
    return {"type": message.type, "content": content}


def state_to_dict(state: dict[str, Any]) -> dict[str, Any]:
    return {
        "messages": [message_to_dict(message) for message in state.get("messages", [])]
    }


def sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.post("/chat")
async def chat(
    payload: ChatRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    chat_row = await get_user_chat(db, user.id, payload.chat_id)
    if chat_row is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    graph = getattr(request.app.state, "graph", None)
    if graph is None:
        raise HTTPException(status_code=503, detail="Граф ещё не готов")

    await touch_user_chat(db, chat_row, title=derive_chat_title(payload.message))
    config = {"configurable": {"thread_id": str(chat_row.id)}}

    async def events() -> AsyncIterator[str]:
        try:
            yield sse({"type": "chat", "chat_id": str(chat_row.id)})
            async for mode, data in graph.astream(
                {"messages": [{"role": "user", "content": payload.message}]},
                config,
                stream_mode=["messages", "values"],
            ):
                if mode == "messages":
                    chunk, _metadata = data
                    if isinstance(chunk, AIMessageChunk) and chunk.content:
                        content = (
                            chunk.content
                            if isinstance(chunk.content, str)
                            else str(chunk.content)
                        )
                        yield sse({"type": "message", "content": content})
                elif mode == "values":
                    yield sse({"type": "state", "state": state_to_dict(data)})
            yield sse({"type": "done"})
        except Exception as exc:
            yield sse({"type": "error", "detail": str(exc)})

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    )
