import asyncio
import json
import urllib.error
import uuid
from dataclasses import replace

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import build_graph
from app.api.deps import get_current_admin
from app.core.database import get_db
from app.core.locks import try_chat_advisory_lock
from app.core.runtime import RuntimeSettings, get_runtime, mask_api_key, save_runtime_overrides
from app.models.user import User
from app.schemas.admin import (
    AdminChatDetail,
    AdminChatPublic,
    AdminModelProbeRequest,
    AdminModelPublic,
    AdminModelTestResult,
    AdminSettingsPublic,
    AdminSettingsUpdate,
    AdminUsagePublic,
    AdminUserPublic,
)
from app.services.admin import get_user_for_admin, list_users_for_admin
from app.services.chats import get_chat_by_id, list_user_chats_for_admin, restore_user_chat
from app.services.generation import GenerationHub
from app.services.messages import (
    list_chat_messages,
    messages_to_public,
    sync_messages_with_checkpoint,
)
from app.services.provider import list_provider_models, test_provider_model
from app.services.usage import collect_usage_for_admin

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _hub(request: Request) -> GenerationHub:
    hub = getattr(request.app.state, "generations", None)
    if hub is None:
        raise HTTPException(status_code=503, detail="Генерация ещё не готова")
    return hub


def _settings_public(settings: RuntimeSettings) -> AdminSettingsPublic:
    return AdminSettingsPublic(
        model_path=settings.model_path,
        model_name=settings.model_name,
        model_api_key_masked=mask_api_key(settings.model_api_key),
        has_api_key=bool(settings.model_api_key.strip()),
        signup_enabled=settings.signup_enabled,
        deleted_chat_retention_days=settings.deleted_chat_retention_days,
    )


def _normalize_model_path(value: str) -> str:
    path = value.strip().rstrip("/")
    if not path.startswith(("http://", "https://")):
        raise HTTPException(status_code=422, detail="Адрес API должен начинаться с http:// или https://")
    return path


def _probe_settings(payload: AdminModelProbeRequest) -> RuntimeSettings:
    current = get_runtime()
    path = current.model_path if payload.model_path is None else _normalize_model_path(payload.model_path)
    name = current.model_name if payload.model_name is None else payload.model_name.strip()
    key = current.model_api_key
    if payload.model_api_key is not None and payload.model_api_key.strip():
        key = payload.model_api_key.strip()
    elif payload.model_path is not None and path != _normalize_model_path(current.model_path):
        key = ""
    return replace(current, model_path=path, model_name=name, model_api_key=key)


def _provider_error(exc: Exception) -> HTTPException:
    if isinstance(exc, urllib.error.HTTPError):
        return HTTPException(status_code=502, detail=f"Провайдер ответил {exc.code}")
    if isinstance(exc, (urllib.error.URLError, TimeoutError)):
        return HTTPException(status_code=502, detail="Не удалось связаться с API модели")
    if isinstance(exc, (ValueError, json.JSONDecodeError)):
        return HTTPException(status_code=502, detail=str(exc) or "Провайдер вернул ошибку")
    return HTTPException(status_code=502, detail="Не удалось проверить подключение")


@router.get("/users", response_model=list[AdminUserPublic])
async def admin_list_users(
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> list[AdminUserPublic]:
    return await list_users_for_admin(db)


@router.get("/users/{user_id}/chats", response_model=list[AdminChatPublic])
async def admin_list_user_chats(
    user_id: uuid.UUID,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> list[AdminChatPublic]:
    user = await get_user_for_admin(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    chats = await list_user_chats_for_admin(db, user.id)
    return [AdminChatPublic.model_validate(chat) for chat in chats]


@router.get("/chats/{chat_id}", response_model=AdminChatDetail)
async def admin_get_chat(
    chat_id: uuid.UUID,
    request: Request,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminChatDetail:
    chat = await get_chat_by_id(db, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    generating = _hub(request).is_generating(chat.id)
    if generating or chat.deleted_at is not None:
        stored = await list_chat_messages(db, chat.id)
    else:
        graph = getattr(request.app.state, "graph", None)
        async with try_chat_advisory_lock(chat.id) as acquired:
            if acquired and graph is not None:
                snapshot = await graph.aget_state(
                    {"configurable": {"thread_id": str(chat.id)}}
                )
                stored = await sync_messages_with_checkpoint(
                    db,
                    chat.id,
                    snapshot.values.get("messages") or [],
                )
            else:
                generating = generating or not acquired
                stored = await list_chat_messages(db, chat.id)

    return AdminChatDetail(
        **AdminChatPublic.model_validate(chat).model_dump(),
        messages=messages_to_public(stored),
        generating=generating,
    )


@router.post("/chats/{chat_id}/restore", response_model=AdminChatPublic)
async def admin_restore_chat(
    chat_id: uuid.UUID,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminChatPublic:
    chat = await get_chat_by_id(db, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")
    if chat.deleted_at is None:
        return AdminChatPublic.model_validate(chat)
    restored = await restore_user_chat(db, chat)
    return AdminChatPublic.model_validate(restored)


@router.get("/usage", response_model=AdminUsagePublic)
async def admin_usage(
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminUsagePublic:
    return await collect_usage_for_admin(db)


@router.get("/settings", response_model=AdminSettingsPublic)
async def admin_get_settings(
    _admin: User = Depends(get_current_admin),
) -> AdminSettingsPublic:
    return _settings_public(get_runtime())


@router.patch("/settings", response_model=AdminSettingsPublic)
async def admin_update_settings(
    payload: AdminSettingsUpdate,
    request: Request,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminSettingsPublic:
    updates: dict[str, object] = {}
    if payload.model_path is not None:
        updates["model_path"] = _normalize_model_path(payload.model_path)
    if payload.model_name is not None:
        name = payload.model_name.strip()
        if not name:
            raise HTTPException(status_code=422, detail="Укажите имя модели")
        updates["model_name"] = name
    if payload.clear_api_key:
        updates["model_api_key"] = ""
    elif payload.model_api_key is not None and payload.model_api_key.strip():
        updates["model_api_key"] = payload.model_api_key.strip()
    if payload.signup_enabled is not None:
        updates["signup_enabled"] = "true" if payload.signup_enabled else "false"
    if payload.deleted_chat_retention_days is not None:
        updates["deleted_chat_retention_days"] = str(payload.deleted_chat_retention_days)

    settings = await save_runtime_overrides(db, updates) if updates else get_runtime()
    checkpointer = getattr(request.app.state, "checkpointer", None)
    if checkpointer is not None and any(
        key in updates for key in ("model_path", "model_name", "model_api_key")
    ):
        request.app.state.graph = build_graph(checkpointer)
    return _settings_public(settings)


@router.post("/models", response_model=list[AdminModelPublic])
async def admin_list_models(
    payload: AdminModelProbeRequest = AdminModelProbeRequest(),
    _admin: User = Depends(get_current_admin),
) -> list[AdminModelPublic]:
    settings = _probe_settings(payload)
    try:
        rows = await asyncio.to_thread(list_provider_models, settings)
    except Exception as exc:
        raise _provider_error(exc) from exc
    return [AdminModelPublic.model_validate(row) for row in rows]


@router.post("/models/test", response_model=AdminModelTestResult)
async def admin_test_model(
    payload: AdminModelProbeRequest = AdminModelProbeRequest(),
    _admin: User = Depends(get_current_admin),
) -> AdminModelTestResult:
    settings = _probe_settings(payload)
    try:
        result = await asyncio.to_thread(test_provider_model, settings)
    except Exception as exc:
        raise _provider_error(exc) from exc
    return AdminModelTestResult.model_validate(result)
