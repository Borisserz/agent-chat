import asyncio

from fastapi import APIRouter, Depends, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.runtime import get_runtime
from app.schemas.chat import PublicConfig
from app.schemas.system import HealthResponse
from app.services.model_context import effective_context_window
from app.services.provider import probe_model


async def _public_context_window(settings: object) -> int:
    """Return the usable context window without failing config when the model is down."""
    try:
        return await asyncio.to_thread(effective_context_window, settings)
    except Exception:
        return settings.model_context_window

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health", response_model=HealthResponse)
async def health_check(request: Request, db: AsyncSession = Depends(get_db)) -> HealthResponse:
    """Verify API, database, graph readiness, and live model availability."""
    await db.execute(text("SELECT 1"))
    settings = get_runtime()
    graph_ready = getattr(request.app.state, "graph", None) is not None
    checkpointer_ready = getattr(request.app.state, "checkpointer", None) is not None
    model_status = await asyncio.to_thread(probe_model, settings)
    return HealthResponse(
        ok=graph_ready and checkpointer_ready and model_status == "ok",
        db="ok",
        graph="ok" if graph_ready else "missing",
        checkpointer="ok" if checkpointer_ready else "missing",
        model=model_status,
    )


@router.get("/config", response_model=PublicConfig)
async def public_config() -> PublicConfig:
    """Return UI limits and flags sourced from environment settings."""
    settings = get_runtime()
    base = get_settings()
    return PublicConfig(
        message_max_length=settings.message_max_length,
        search_query_max_length=settings.search_query_max_length,
        chat_title_max_length=settings.chat_title_max_length,
        folder_name_max_length=settings.folder_name_max_length,
        signup_enabled=settings.signup_enabled,
        generation_poll_interval_ms=max(100, int(settings.generation_poll_interval_seconds * 1000)),
        model_name=settings.model_name,
        model_context_window=await _public_context_window(settings),
        upload_max_file_bytes=base.upload_max_file_bytes,
        upload_max_files_per_chat=base.upload_max_files_per_chat,
        upload_allowed_extensions=base.allowed_document_extensions,
        upload_allowed_image_extensions=base.allowed_image_extensions,
        upload_max_image_bytes=base.upload_max_image_bytes,
        vision_max_images_per_turn=base.vision_max_images_per_turn,
        document_context_max_tokens=base.document_context_max_tokens,
    )
