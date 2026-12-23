import asyncio
import json
import urllib.error
import uuid
from dataclasses import replace
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import build_graph
from app.api.deps import get_current_admin, get_generation_hub
from app.core.database import get_db
from app.core.locks import try_chat_advisory_lock
from app.core.model_url import validate_model_url
from app.core.pagination import clamp_limit
from app.core.runtime import GRAPH_KEYS, RuntimeSettings, get_runtime, mask_api_key, save_runtime_overrides
from app.models.user import User
from app.schemas.admin import (
    AdminChatDetail,
    AdminChatPublic,
    AdminModelListPublic,
    AdminModelProbeRequest,
    AdminModelPublic,
    AdminModelTestResult,
    AdminSavedModelCreate,
    AdminSavedModelPublic,
    AdminSavedModelUpdate,
    AdminSettingsPublic,
    AdminSettingsUpdate,
    AdminUsagePublic,
    AdminUserPublic,
)
from app.schemas.document import DocumentPublic, document_to_public
from app.services.admin import get_user_for_admin, list_users_for_admin
from app.services.chats import get_chat_by_id, list_user_chats_for_admin, restore_user_chat
from app.services.documents.service import (
    count_documents_by_chat_ids,
    estimate_pre_turn_document_tokens,
    list_chat_documents,
)
from app.services.generation import GenerationHub
from app.services.messages import (
    list_chat_messages,
    messages_to_public,
    sync_messages_with_checkpoint,
)
from app.services.provider import list_provider_models, test_provider_model
from app.services.saved_models import (
    add_saved_model,
    delete_saved_model,
    ensure_saved_models,
    list_saved_models,
    sync_catalog_from_runtime,
    update_saved_model,
)
from app.services.usage import collect_usage_for_admin, context_tokens_for_messages, last_chat_usage

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _settings_public(settings: RuntimeSettings) -> AdminSettingsPublic:
    return AdminSettingsPublic(
        model_path=settings.model_path,
        model_name=settings.model_name,
        model_api_key_masked=mask_api_key(settings.model_api_key),
        has_api_key=bool(settings.model_api_key.strip()),
        signup_enabled=settings.signup_enabled,
        deleted_chat_retention_days=settings.deleted_chat_retention_days,
        system_prompt=settings.system_prompt,
        model_context_window=settings.model_context_window,
        model_temperature=settings.model_temperature,
    )


def _normalize_model_path(value: str) -> str:
    try:
        return validate_model_url(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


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


def _set_next_cursor(response: Response, cursor: str | None) -> None:
    if cursor:
        response.headers["X-Next-Cursor"] = cursor


@router.get("/users", response_model=list[AdminUserPublic])
async def admin_list_users(
    response: Response,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
    limit: int | None = Query(default=None, ge=1, le=200),
    cursor: uuid.UUID | None = Query(default=None),
) -> list[AdminUserPublic]:
    users, next_cursor = await list_users_for_admin(
        db,
        limit=clamp_limit(limit),
        cursor=cursor,
    )
    _set_next_cursor(response, next_cursor)
    return users


@router.get("/users/{user_id}/chats", response_model=list[AdminChatPublic])
async def admin_list_user_chats(
    user_id: uuid.UUID,
    response: Response,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
    limit: int | None = Query(default=None, ge=1, le=200),
    cursor: uuid.UUID | None = Query(default=None),
) -> list[AdminChatPublic]:
    user = await get_user_for_admin(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    chats, next_cursor = await list_user_chats_for_admin(
        db,
        user.id,
        limit=clamp_limit(limit),
        cursor=cursor,
    )
    _set_next_cursor(response, next_cursor)
    doc_counts = await count_documents_by_chat_ids(db, [chat.id for chat in chats])
    return [
        AdminChatPublic.model_validate(chat).model_copy(
            update={"document_count": doc_counts.get(chat.id, 0)}
        )
        for chat in chats
    ]


@router.get("/chats/{chat_id}", response_model=AdminChatDetail)
async def admin_get_chat(
    chat_id: uuid.UUID,
    request: Request,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
    hub: GenerationHub = Depends(get_generation_hub),
) -> AdminChatDetail:
    chat = await get_chat_by_id(db, chat_id)
    if chat is None:
        raise HTTPException(status_code=404, detail="Чат не найден")

    generating = await hub.is_generating(chat.id)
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

    usage = await last_chat_usage(db, chat.id)
    docs = await list_chat_documents(db, chat.id)
    public_docs = [document_to_public(doc) for doc in docs]
    docs_by_seq: dict[int, list[DocumentPublic]] = {}
    for doc_pub in public_docs:
        if doc_pub.message_seq is not None:
            docs_by_seq.setdefault(doc_pub.message_seq, []).append(doc_pub)
    context_tokens = context_tokens_for_messages(stored, usage)
    if not context_tokens and docs:
        context_tokens = estimate_pre_turn_document_tokens(
            docs,
            get_runtime().model_context_window,
        )
    base_chat = AdminChatPublic.model_validate(chat).model_copy(
        update={"document_count": len(public_docs)}
    )
    return AdminChatDetail(
        **base_chat.model_dump(),
        messages=messages_to_public(stored, docs_by_seq=docs_by_seq),
        documents=public_docs,
        generating=generating,
        last_prompt_tokens=usage.prompt_tokens if usage else None,
        last_completion_tokens=usage.completion_tokens if usage else None,
        last_total_tokens=usage.total_tokens if usage else None,
        context_tokens=context_tokens,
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
    if chat.deleted_at is not None:
        chat = await restore_user_chat(db, chat)
    doc_counts = await count_documents_by_chat_ids(db, [chat.id])
    return AdminChatPublic.model_validate(chat).model_copy(
        update={"document_count": doc_counts.get(chat.id, 0)}
    )


@router.get("/usage", response_model=AdminUsagePublic)
async def admin_usage(
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
    date_from: datetime | None = Query(default=None, alias="from"),
    date_to: datetime | None = Query(default=None, alias="to"),
) -> AdminUsagePublic:
    return await collect_usage_for_admin(db, date_from=date_from, date_to=date_to)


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
    if payload.system_prompt is not None:
        updates["system_prompt"] = payload.system_prompt
    if payload.model_context_window is not None:
        updates["model_context_window"] = str(payload.model_context_window)
    if payload.model_temperature is not None:
        updates["model_temperature"] = str(payload.model_temperature)

    settings = await save_runtime_overrides(db, updates) if updates else get_runtime()
    if (
        payload.model_name is not None
        or payload.model_context_window is not None
        or payload.model_temperature is not None
    ):
        await sync_catalog_from_runtime(
            db,
            model_name=payload.model_name,
            context_window=payload.model_context_window,
            temperature=payload.model_temperature,
        )
        settings = get_runtime()
    checkpointer = getattr(request.app.state, "checkpointer", None)
    if checkpointer is not None and any(key in updates for key in GRAPH_KEYS):
        request.app.state.graph = build_graph(checkpointer)
    return _settings_public(settings)


def _rebuild_graph(request: Request) -> None:
    checkpointer = getattr(request.app.state, "checkpointer", None)
    if checkpointer is not None:
        request.app.state.graph = build_graph(checkpointer)


@router.get("/saved-models", response_model=list[AdminSavedModelPublic])
async def admin_list_saved_models(
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> list[AdminSavedModelPublic]:
    await ensure_saved_models(db)
    return [AdminSavedModelPublic.model_validate(row) for row in await list_saved_models(db)]


@router.post("/saved-models", response_model=AdminSavedModelPublic, status_code=201)
async def admin_add_saved_model(
    payload: AdminSavedModelCreate,
    request: Request,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminSavedModelPublic:
    row = await add_saved_model(
        db,
        name=payload.name,
        context_window=payload.context_window,
        temperature=payload.temperature,
        enabled=payload.enabled,
    )
    if row.enabled:
        _rebuild_graph(request)
    return AdminSavedModelPublic.model_validate(row)


@router.patch("/saved-models/{model_id}", response_model=AdminSavedModelPublic)
async def admin_update_saved_model(
    model_id: uuid.UUID,
    payload: AdminSavedModelUpdate,
    request: Request,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminSavedModelPublic:
    row = await update_saved_model(
        db,
        model_id,
        enabled=payload.enabled,
        context_window=payload.context_window,
        temperature=payload.temperature,
    )
    if payload.enabled is True or (
        row.enabled and (payload.context_window is not None or payload.temperature is not None)
    ):
        _rebuild_graph(request)
    return AdminSavedModelPublic.model_validate(row)


@router.delete("/saved-models/{model_id}", status_code=204)
async def admin_delete_saved_model(
    model_id: uuid.UUID,
    request: Request,
    _admin: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await delete_saved_model(db, model_id)
    _rebuild_graph(request)
    return Response(status_code=204)


@router.post("/models", response_model=AdminModelListPublic)
async def admin_list_models(
    payload: AdminModelProbeRequest = AdminModelProbeRequest(),
    _admin: User = Depends(get_current_admin),
) -> AdminModelListPublic:
    settings = _probe_settings(payload)
    try:
        result = await asyncio.to_thread(list_provider_models, settings)
    except Exception as exc:
        raise _provider_error(exc) from exc
    return AdminModelListPublic(
        models=[AdminModelPublic.model_validate(row) for row in result["models"]],
        truncated=bool(result.get("truncated")),
    )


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
