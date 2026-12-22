from collections.abc import AsyncIterator
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage

from app.core.config import get_settings
from app.main import create_app


class FakeSnapshot:
    def __init__(self, messages: list[Any] | None = None) -> None:
        self.values = {"messages": messages or []}


class FakeGraph:
    def __init__(self) -> None:
        self.threads: dict[str, list[Any]] = {}

    async def aget_state(self, config: dict[str, Any]) -> FakeSnapshot:
        thread_id = config["configurable"]["thread_id"]
        return FakeSnapshot(self.threads.get(thread_id, []))

    async def astream(
        self,
        payload: dict[str, Any],
        config: dict[str, Any],
        stream_mode: list[str] | None = None,
    ) -> AsyncIterator[tuple[str, Any]]:
        thread_id = config["configurable"]["thread_id"]
        history = list(self.threads.get(thread_id, []))
        user_text = payload["messages"][0]["content"]
        history.append(HumanMessage(content=user_text))
        reply = f"echo:{user_text}"
        yield ("messages", (AIMessageChunk(content=reply), {}))
        history.append(AIMessage(content=reply))
        self.threads[thread_id] = history
        yield ("values", {"messages": history})


@pytest.fixture
def client() -> TestClient:
    get_settings.cache_clear()
    app = create_app()
    with TestClient(app) as test_client:
        app.state.graph = FakeGraph()
        yield test_client


def _signup(client: TestClient, prefix: str) -> dict[str, Any]:
    email = f"{prefix}-{uuid4().hex[:10]}@example.com"
    response = client.post(
        "/api/auth/signup",
        json={"name": prefix, "email": email, "password": "Password123"},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert "access_token" not in body
    return body["user"]


def test_health_reports_graph(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["db"] == "ok"
    assert payload["graph"] == "ok"
    assert payload["model"] == "ok"


def test_rejects_foreign_origin(client: TestClient) -> None:
    response = client.post(
        "/api/auth/signin",
        json={"email": "a@example.com", "password": "Password123"},
        headers={"Origin": "https://evil.example"},
    )
    assert response.status_code == 403


def test_signout_revokes_session(client: TestClient) -> None:
    _signup(client, "revoke")
    assert client.get("/api/auth/me").status_code == 200
    cookie = client.cookies.get("access_token")
    assert cookie
    assert client.post("/api/auth/signout").status_code == 200
    client.cookies.set("access_token", cookie)
    assert client.get("/api/auth/me").status_code == 401


def test_chat_and_folder_isolation(client: TestClient) -> None:
    _signup(client, "owner")
    folder = client.post("/api/folders", json={"name": "Работа"}).json()
    chat = client.post("/api/chats", json={}).json()
    moved = client.patch(f"/api/chats/{chat['id']}", json={"folder_id": folder["id"]})
    assert moved.status_code == 200
    assert moved.json()["folder_id"] == folder["id"]

    client.post("/api/auth/signout")
    _signup(client, "intruder")
    assert client.get(f"/api/chats/{chat['id']}").status_code == 404
    stolen = client.patch(f"/api/chats/{chat['id']}", json={"folder_id": folder["id"]})
    assert stolen.status_code == 404
    foreign_folder = client.patch(
        f"/api/folders/{folder['id']}",
        json={"name": "Чужая"},
    )
    assert foreign_folder.status_code == 404


def test_chat_persists_messages_and_search(client: TestClient) -> None:
    _signup(client, "persist")
    chat = client.post("/api/chats", json={}).json()
    with client.stream(
        "POST",
        "/api/chat",
        json={"message": "привет", "chat_id": chat["id"], "history": []},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())
    assert "echo:привет" in body

    detail = client.get(f"/api/chats/{chat['id']}")
    assert detail.status_code == 200
    messages = detail.json()["messages"]
    assert [item["role"] for item in messages] == ["user", "bot"]
    assert messages[0]["text"] == "привет"
    assert messages[1]["text"] == "echo:привет"

    hits = client.get("/api/chats/search", params={"q": "привет"})
    assert hits.status_code == 200
    payload = hits.json()
    assert any(item["chat_id"] == chat["id"] for item in payload)
    assert all("snippet" in item and "привет" in item["snippet"].lower() for item in payload)
    assert all(len(item["snippet"]) <= 160 for item in payload)


def test_rejects_too_long_message(client: TestClient) -> None:
    _signup(client, "limit")
    chat = client.post("/api/chats", json={}).json()
    response = client.post(
        "/api/chat",
        json={"message": "x" * 8001, "chat_id": chat["id"], "history": []},
    )
    assert response.status_code == 422
