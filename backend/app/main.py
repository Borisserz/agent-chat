import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.agent.graph import build_graph
from app.api.routers import admin, auth, chat, chats, documents, folders, greeting, health
from app.core.config import get_settings
from app.core.csrf import OriginCSRFMiddleware
from app.core.database import AsyncSessionLocal, engine
from app.core.runtime import load_runtime_overrides
from app.core.runtime_sync import RuntimeSyncMiddleware
from app.services.documents.storage import (
    S3DocumentStorage,
    StorageUnavailableError,
    get_document_storage,
)
from app.services.generation import GenerationHub
from app.services.retention import run_retention_loop
from app.services.saved_models import ensure_saved_models
from app.services.usage import backfill_estimated_usage


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    storage = get_document_storage()
    if isinstance(storage, S3DocumentStorage):
        try:
            await asyncio.to_thread(storage.ensure_bucket)
        except StorageUnavailableError as exc:
            logging.getLogger(__name__).warning("Document bucket is not ready: %s", exc)
    async with AsyncPostgresSaver.from_conn_string(settings.checkpoint_database_url) as checkpointer:
        await checkpointer.setup()
        async with AsyncSessionLocal() as db:
            await load_runtime_overrides(db)
            await ensure_saved_models(db)
            await backfill_estimated_usage(db)
        app.state.checkpointer = checkpointer
        app.state.graph = build_graph(checkpointer)
        app.state.generations = GenerationHub()
        purge_task: asyncio.Task[None] | None = None
        if not os.environ.get("PYTEST_CURRENT_TEST"):
            purge_task = asyncio.create_task(
                run_retention_loop(checkpointer),
                name="deleted-chat-purge",
            )
        try:
            yield
        finally:
            if purge_task is not None:
                purge_task.cancel()
                try:
                    await purge_task
                except asyncio.CancelledError:
                    pass
            generations = getattr(app.state, "generations", None)
            if generations is not None:
                await generations.stop_all(timeout=5.0)
            await engine.dispose()


def create_app() -> FastAPI:
    """Build and configure the Agent Chat FastAPI application."""
    settings = get_settings()
    app = FastAPI(title="Agent Chat API", version="0.1.0", lifespan=lifespan)

    app.add_middleware(RuntimeSyncMiddleware)
    app.add_middleware(OriginCSRFMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(health.router)
    app.include_router(greeting.router)
    app.include_router(auth.router)
    app.include_router(chats.router)
    app.include_router(documents.router)
    app.include_router(folders.router)
    app.include_router(chat.router)
    app.include_router(admin.router)
    return app


app = create_app()
