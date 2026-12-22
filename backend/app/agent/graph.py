from typing import Annotated, Any, TypedDict

from langchain_core.messages import AnyMessage, BaseMessage
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import START, StateGraph
from langgraph.graph.message import add_messages

from app.core.config import get_settings


class State(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]


def build_graph(checkpointer: BaseCheckpointSaver):
    settings = get_settings()
    model = ChatOpenAI(
        model=settings.model_name,
        api_key=settings.model_api_key,
        base_url=settings.model_path,
        streaming=True,
    )

    async def agent(state: State) -> dict:
        response = await model.ainvoke(state["messages"])
        return {"messages": [response]}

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
        text = message.content if isinstance(message.content, str) else str(message.content)
        if message.type == "human":
            role = "user"
        elif message.type == "ai":
            role = "bot"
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
