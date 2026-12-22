from fastapi import APIRouter, Depends
from langchain_core.messages import AIMessageChunk

from app.agent.graph import graph
from app.api.deps import get_current_user
from app.models.user import User
from app.schemas.chat import ChatRequest, ChatResponse

router = APIRouter(prefix="/api", tags=["chat"])


@router.post("/chat", response_model=ChatResponse)
async def chat(
    request: ChatRequest,
    _user: User = Depends(get_current_user),
) -> ChatResponse:
    config = {"configurable": {"thread_id": request.chat_id}}
    parts: list[str] = []

    async for mode, data in graph.astream(
        {"messages": [{"role": "user", "content": request.message}]},
        config,
        stream_mode=["messages", "values"],
    ):
        if mode == "messages":
            chunk, _metadata = data
            if isinstance(chunk, AIMessageChunk) and chunk.content:
                content = chunk.content if isinstance(chunk.content, str) else str(chunk.content)
                parts.append(content)

    return ChatResponse(reply="".join(parts))
