import subprocess
import sys
from collections.abc import AsyncIterator
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

import os

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage
from sqlalchemy import create_engine, text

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
    os.environ["AUTH_RATE_LIMIT"] = "1000"
    os.environ["CHAT_RATE_LIMIT"] = "1000"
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


def _promote_admin(email: str) -> None:
    url = get_settings().database_url.replace(
        "postgresql+asyncpg://",
        "postgresql+psycopg://",
        1,
    )
    engine = create_engine(url)
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE users SET role = 'admin' WHERE email = :email"),
            {"email": email},
        )
    engine.dispose()


def _set_chat_deleted_at(chat_id: str, deleted_at: datetime) -> None:
    url = get_settings().database_url.replace(
        "postgresql+asyncpg://",
        "postgresql+psycopg://",
        1,
    )
    engine = create_engine(url)
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE chats SET deleted_at = :deleted_at WHERE id = :chat_id"),
            {"deleted_at": deleted_at, "chat_id": UUID(chat_id)},
        )
    engine.dispose()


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


def test_signout_all_invalidates_previous_token(client: TestClient) -> None:
    user = _signup(client, "revoke-all")
    cookie = client.cookies.get("access_token")
    assert cookie
    assert client.post("/api/auth/signout-all").status_code == 200
    client.cookies.set("access_token", cookie)
    assert client.get("/api/auth/me").status_code == 401
    signin = client.post(
        "/api/auth/signin",
        json={"email": user["email"], "password": "Password123"},
    )
    assert signin.status_code == 200
    assert client.get("/api/auth/me").status_code == 200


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
        json={"message": "привет", "chat_id": chat["id"]},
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
    matched = next(item for item in payload if item["chat_id"] == chat["id"])
    assert matched["message_id"]
    assert matched["message_seq"] is not None
    assert matched["role"] in {"user", "bot"}


def test_rejects_too_long_message(client: TestClient) -> None:
    _signup(client, "limit")
    chat = client.post("/api/chats", json={}).json()
    response = client.post(
        "/api/chat",
        json={"message": "x" * (get_settings().message_max_length + 1), "chat_id": chat["id"]},
    )
    assert response.status_code == 422


def test_user_cannot_open_admin_api(client: TestClient) -> None:
    _signup(client, "plain")
    response = client.get("/api/admin/users")
    assert response.status_code == 403


def test_admin_sees_deleted_user_chat(client: TestClient) -> None:
    owner = _signup(client, "chat-owner")
    chat = client.post("/api/chats", json={}).json()
    with client.stream(
        "POST",
        "/api/chat",
        json={"message": "секретный вопрос", "chat_id": chat["id"]},
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())

    deleted = client.delete(f"/api/chats/{chat['id']}")
    assert deleted.status_code == 204
    assert client.get("/api/chats").json() == []
    assert client.get(f"/api/chats/{chat['id']}").status_code == 404

    client.post("/api/auth/signout")
    admin = _signup(client, "admin-viewer")
    _promote_admin(admin["email"])

    users = client.get("/api/admin/users")
    assert users.status_code == 200
    owner_row = next(item for item in users.json() if item["id"] == owner["id"])
    assert owner_row["deleted_chat_count"] >= 1
    assert owner_row["active_chat_count"] == owner_row["chat_count"] - owner_row["deleted_chat_count"]
    assert "last_active_at" in owner_row

    chats = client.get(f"/api/admin/users/{owner['id']}/chats")
    assert chats.status_code == 200
    payload = chats.json()
    assert any(item["id"] == chat["id"] and item["deleted_at"] for item in payload)

    detail = client.get(f"/api/admin/chats/{chat['id']}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["deleted_at"]
    assert [item["role"] for item in body["messages"]] == ["user", "bot"]
    assert body["messages"][0]["text"] == "секретный вопрос"


def test_purge_removes_expired_deleted_chat(client: TestClient) -> None:
    _signup(client, "purge-owner")
    chat = client.post("/api/chats", json={}).json()
    assert client.delete(f"/api/chats/{chat['id']}").status_code == 204
    _set_chat_deleted_at(
        chat["id"],
        datetime.now(timezone.utc)
        - timedelta(days=get_settings().deleted_chat_retention_days + 1),
    )
    purged = subprocess.check_output(
        [
            sys.executable,
            "-c",
            "import asyncio; from app.services.retention import purge_expired_deleted_chats; print(asyncio.run(purge_expired_deleted_chats()))",
        ],
        text=True,
    )
    assert int(purged.strip()) >= 1
    client.post("/api/auth/signout")
    admin = _signup(client, "purge-admin")
    _promote_admin(admin["email"])
    assert client.get(f"/api/admin/chats/{chat['id']}").status_code == 404


def test_admin_restores_archived_chat(client: TestClient) -> None:
    owner = _signup(client, "restore-owner")
    chat = client.post("/api/chats", json={}).json()
    with client.stream(
        "POST",
        "/api/chat",
        json={"message": "верни этот чат", "chat_id": chat["id"]},
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())
    assert client.delete(f"/api/chats/{chat['id']}").status_code == 204
    assert client.get(f"/api/chats/{chat['id']}").status_code == 404

    client.post("/api/auth/signout")
    admin = _signup(client, "restore-admin")
    _promote_admin(admin["email"])
    restored = client.post(f"/api/admin/chats/{chat['id']}/restore")
    assert restored.status_code == 200
    assert restored.json()["deleted_at"] is None

    client.post("/api/auth/signout")
    signin = client.post(
        "/api/auth/signin",
        json={"email": owner["email"], "password": "Password123"},
    )
    assert signin.status_code == 200
    visible = client.get("/api/chats").json()
    assert any(item["id"] == chat["id"] for item in visible)
    detail = client.get(f"/api/chats/{chat['id']}")
    assert detail.status_code == 200
    assert detail.json()["messages"][0]["text"] == "верни этот чат"


def test_admin_usage_counts_archived_chat(client: TestClient) -> None:
    owner = _signup(client, "usage-owner")
    chat = client.post("/api/chats", json={}).json()
    with client.stream(
        "POST",
        "/api/chat",
        json={"message": "посчитай токены", "chat_id": chat["id"]},
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())
    assert client.delete(f"/api/chats/{chat['id']}").status_code == 204

    client.post("/api/auth/signout")
    admin = _signup(client, "usage-admin")
    assert client.get("/api/admin/usage").status_code == 403
    _promote_admin(admin["email"])
    usage = client.get("/api/admin/usage")
    assert usage.status_code == 200
    body = usage.json()
    owner_row = next(item for item in body["users"] if item["id"] == owner["id"])
    assert owner_row["archived_tokens"] > 0
    assert body["archived_tokens"] >= owner_row["archived_tokens"]
    assert body["total_tokens"] >= body["archived_tokens"]


def test_admin_settings_hide_api_key(client: TestClient) -> None:
    _signup(client, "settings-user")
    assert client.get("/api/admin/settings").status_code == 403
    client.post("/api/auth/signout")
    admin = _signup(client, "settings-admin")
    _promote_admin(admin["email"])
    settings = client.get("/api/admin/settings")
    assert settings.status_code == 200
    body = settings.json()
    assert "model_api_key" not in body
    assert "model_path" in body
    saved = client.patch(
        "/api/admin/settings",
        json={"deleted_chat_retention_days": 30, "signup_enabled": True},
    )
    assert saved.status_code == 200
    assert saved.json()["deleted_chat_retention_days"] == 30
    prompted = client.patch(
        "/api/admin/settings",
        json={"system_prompt": "Отвечай кратко", "model_context_window": 32000},
    )
    assert prompted.status_code == 200
    assert prompted.json()["system_prompt"] == "Отвечай кратко"
    assert prompted.json()["model_context_window"] == 32000
    config = client.get("/api/config")
    assert config.status_code == 200
    assert "model_name" in config.json()
    assert config.json()["model_context_window"] == 32000
    restored = client.patch(
        "/api/admin/settings",
        json={"system_prompt": "", "model_context_window": 40000},
    )
    assert restored.status_code == 200


def test_admin_saved_models_enable_switch(client: TestClient) -> None:
    admin = _signup(client, "models-admin")
    _promote_admin(admin["email"])
    listed = client.get("/api/admin/saved-models")
    assert listed.status_code == 200
    original = listed.json()
    assert original
    original_enabled = next(item for item in original if item["enabled"])

    created = client.post(
        "/api/admin/saved-models",
        json={
            "name": f"catalog-{uuid4().hex[:8]}",
            "context_window": 16000,
            "temperature": 0.3,
        },
    )
    assert created.status_code == 201, created.text
    extra = created.json()
    assert extra["enabled"] is False
    assert extra["temperature"] == 0.3

    enabled = client.patch(
        f"/api/admin/saved-models/{extra['id']}",
        json={"enabled": True},
    )
    assert enabled.status_code == 200
    assert enabled.json()["enabled"] is True
    settings = client.get("/api/admin/settings")
    assert settings.json()["model_name"] == extra["name"]
    assert settings.json()["model_context_window"] == 16000
    assert settings.json()["model_temperature"] == 0.3
    config = client.get("/api/config")
    assert config.json()["model_name"] == extra["name"]

    switched = client.get("/api/admin/saved-models").json()
    assert sum(1 for item in switched if item["enabled"]) == 1
    assert next(item["id"] for item in switched if item["enabled"]) == extra["id"]

    restored = client.patch(
        f"/api/admin/saved-models/{original_enabled['id']}",
        json={"enabled": True},
    )
    assert restored.status_code == 200
    deleted = client.delete(f"/api/admin/saved-models/{extra['id']}")
    assert deleted.status_code == 204
    leftover = client.get("/api/admin/saved-models").json()
    assert extra["id"] not in {item["id"] for item in leftover}
    assert client.get("/api/admin/settings").json()["model_name"] == original_enabled["name"]
