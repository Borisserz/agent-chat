"""Reload admin runtime settings when another worker persisted a newer revision."""

from __future__ import annotations

from starlette.types import ASGIApp, Receive, Scope, Send

from app.agent.graph import build_graph
from app.core.database import AsyncSessionLocal
from app.core.runtime import refresh_runtime_if_stale


class RuntimeSyncMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            app = scope.get("app")
            try:
                async with AsyncSessionLocal() as db:
                    changed = await refresh_runtime_if_stale(db)
                if changed and app is not None:
                    checkpointer = getattr(app.state, "checkpointer", None)
                    if checkpointer is not None:
                        app.state.graph = build_graph(checkpointer)
            except Exception:
                pass
        await self.app(scope, receive, send)
