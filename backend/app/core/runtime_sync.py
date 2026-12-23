"""Reload admin runtime settings when another worker persisted a newer revision."""

from __future__ import annotations

import asyncio
import logging
import time

from starlette.types import ASGIApp, Receive, Scope, Send

from app.agent.graph import build_graph
from app.core.database import AsyncSessionLocal
from app.core.runtime import (
    mark_runtime_sync_checked,
    refresh_runtime_if_stale,
    runtime_sync_due,
)

logger = logging.getLogger(__name__)
_SYNC_TTL_SECONDS = 1.5


class RuntimeSyncMiddleware:
    def __init__(self, app: ASGIApp, ttl_seconds: float = _SYNC_TTL_SECONDS) -> None:
        self.app = app
        self.ttl_seconds = ttl_seconds

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            now = time.monotonic()
            if runtime_sync_due(self.ttl_seconds, now):
                app = scope.get("app")
                try:
                    async with AsyncSessionLocal() as db:
                        changed = await refresh_runtime_if_stale(db)
                    mark_runtime_sync_checked(now)
                    if changed and app is not None:
                        checkpointer = getattr(app.state, "checkpointer", None)
                        if checkpointer is not None:
                            app.state.graph = await asyncio.to_thread(build_graph, checkpointer)
                except Exception as exc:
                    logger.debug("Runtime settings sync skipped (%s)", type(exc).__name__)
        await self.app(scope, receive, send)
