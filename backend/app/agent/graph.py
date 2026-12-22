from typing import Annotated, TypedDict

from langchain_core.messages import AnyMessage
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import START, StateGraph
from langgraph.graph.message import add_messages

from app.core.config import get_settings

settings = get_settings()

model = ChatOpenAI(
    model=settings.model_name,
    api_key=settings.model_api_key,
    base_url=settings.model_path,
    streaming=True,
)


class State(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]


async def agent(state: State) -> dict:
    response = await model.ainvoke(state["messages"])
    return {"messages": [response]}


graph = (
    StateGraph(State)
    .add_node("agent", agent)
    .add_edge(START, "agent")
    .compile(checkpointer=InMemorySaver())
)
