from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.agent.graph import build_graph
from app.api.routers import auth, chat, chats, folders, health
from app.core.config import get_settings
from app.core.csrf import OriginCSRFMiddleware


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    async with AsyncPostgresSaver.from_conn_string(settings.checkpoint_database_url) as checkpointer:
        await checkpointer.setup()
        app.state.checkpointer = checkpointer
        app.state.graph = build_graph(checkpointer)
        yield


def create_app() -> FastAPI:
    """Build and configure the Agent Chat FastAPI application."""
    settings = get_settings()
    app = FastAPI(title="Agent Chat API", version="0.1.0", lifespan=lifespan)

    app.add_middleware(OriginCSRFMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(chats.router)
    app.include_router(folders.router)
    app.include_router(chat.router)
    return app


app = create_app()
