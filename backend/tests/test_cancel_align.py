from langchain_core.messages import AIMessage, HumanMessage

from app.services.messages import last_ai_text


def test_cancelled_turn_does_not_reuse_previous_assistant_reply() -> None:
    previous = [HumanMessage(content="старый"), AIMessage(content="старый ответ")]
    current = previous + [HumanMessage(content="новый")]
    extras = current[len(previous) :]
    assert last_ai_text(current) == "старый ответ"
    assert last_ai_text(extras) == ""
