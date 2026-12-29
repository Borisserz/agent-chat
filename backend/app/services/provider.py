"""OpenAI-compatible model discovery, health, and test calls."""

from __future__ import annotations

import http.client
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from app.core.config import get_settings
from app.core.model_url import reachable_model_url, validate_model_url
from app.core.runtime import RuntimeSettings

MODEL_LIST_LIMIT = 500
_MAX_PROVIDER_RESPONSE_BYTES = 5 * 1024 * 1024


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urljoin(req.full_url, newurl)
        validate_model_url(target)
        redirected = super().redirect_request(req, fp, code, msg, headers, target)
        if redirected is None:
            return None
        old_parts = urllib.parse.urlsplit(req.full_url)
        new_parts = urllib.parse.urlsplit(target)
        if new_parts.netloc.lower() != old_parts.netloc.lower() or (
            old_parts.scheme.lower() == "https" and new_parts.scheme.lower() != "https"
        ):
            redirected.remove_header("Authorization")
        return redirected


_OPENER = urllib.request.build_opener(_SafeRedirectHandler)


def _headers(settings: RuntimeSettings) -> dict[str, str]:
    headers = {"Accept": "application/json", "Content-Type": "application/json"}
    if settings.model_api_key.strip():
        headers["Authorization"] = f"Bearer {settings.model_api_key.strip()}"
    return headers


def _provider_base(settings: RuntimeSettings) -> str:
    validate_model_url(settings.model_path)
    return reachable_model_url(settings.model_path).rstrip("/")


def _open(url: str, settings: RuntimeSettings, *, data: bytes | None = None, timeout: float) -> Any:
    request = urllib.request.Request(
        url,
        data=data,
        headers=_headers(settings),
        method="POST" if data is not None else "GET",
    )
    with _OPENER.open(request, timeout=timeout) as response:
        raw = response.read(_MAX_PROVIDER_RESPONSE_BYTES + 1)
        if len(raw) > _MAX_PROVIDER_RESPONSE_BYTES:
            raise ValueError("Ответ провайдера слишком большой")
        payload = raw.decode("utf-8")
        return json.loads(payload) if payload else {}


CONTEXT_WINDOW_FIELDS = (
    "loaded_context_length",
    "n_ctx",
    "max_model_len",
    "context_length",
    "context_window",
)


def extract_context_window(item: dict[str, Any]) -> int | None:
    """Return positive context window from an OpenAI/self-hosted model entry."""
    meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
    for source in (item, meta):
        for key in CONTEXT_WINDOW_FIELDS:
            raw = source.get(key)
            if isinstance(raw, bool):
                continue
            try:
                value = int(raw)
            except (TypeError, ValueError):
                continue
            if value > 0:
                return value
    return None


def _context_length(item: dict[str, Any]) -> int | None:
    return extract_context_window(item)


def probe_model(settings: RuntimeSettings) -> str:
    if not settings.model_name.strip() or not settings.model_path.strip():
        return "missing"
    try:
        url = _provider_base(settings) + "/models"
        _open(url, settings, timeout=settings.model_health_timeout_seconds)
        return "ok"
    except (
        urllib.error.URLError,
        http.client.HTTPException,
        TimeoutError,
        OSError,
        ValueError,
        json.JSONDecodeError,
    ):
        return "error"


def fetch_provider_models_raw(
    settings: RuntimeSettings, *, timeout: float | None = None
) -> list[Any]:
    """Fetch raw model entries from provider GET /models without truncating."""
    if not settings.model_path.strip():
        raise ValueError("Не задан адрес API")
    url = _provider_base(settings) + "/models"
    effective_timeout = (
        timeout if timeout is not None else max(8.0, settings.model_health_timeout_seconds)
    )
    payload = _open(url, settings, timeout=effective_timeout)
    rows = payload.get("data") if isinstance(payload, dict) else payload
    if not isinstance(rows, list):
        raise ValueError("Провайдер вернул неожиданный список моделей")
    return rows


def list_provider_models(settings: RuntimeSettings) -> dict[str, Any]:
    rows = fetch_provider_models_raw(settings)
    models: list[dict[str, Any]] = []
    seen: set[str] = set()
    truncated = False
    for item in rows:
        context_length = None
        if isinstance(item, str):
            model_id = item.strip()
            owned = ""
        elif isinstance(item, dict):
            model_id = str(item.get("id") or item.get("name") or "").strip()
            owned = str(item.get("owned_by") or item.get("ownedBy") or "").strip()
            context_length = _context_length(item)
        else:
            continue
        if not model_id or model_id in seen:
            continue
        seen.add(model_id)
        models.append(
            {
                "id": model_id,
                "owned_by": owned,
                "context_length": context_length,
            }
        )
        if len(models) >= MODEL_LIST_LIMIT:
            truncated = True
            break
    models.sort(key=lambda row: str(row["id"]).lower())
    return {"models": models, "truncated": truncated}


def _reply_from_payload(payload: Any) -> str:
    reply = ""
    choices = payload.get("choices") if isinstance(payload, dict) else None
    if isinstance(choices, list) and choices:
        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        if isinstance(message, dict):
            content = message.get("content")
            if isinstance(content, list):
                reply = " ".join(
                    str(part.get("text") or "")
                    for part in content
                    if isinstance(part, dict)
                ).strip()
            else:
                reply = str(content or "").strip()
            if not reply:
                reply = str(message.get("reasoning") or message.get("reasoning_content") or "").strip()
        elif isinstance(choices[0], dict):
            reply = str(choices[0].get("text") or "").strip()
    return reply


def complete_provider_text(
    settings: RuntimeSettings,
    prompt: str,
    *,
    max_tokens: int = 160,
    timeout: float = 12.0,
) -> str:
    """Ask the configured model for a short non-streaming completion."""
    if not settings.model_name.strip() or not settings.model_path.strip():
        raise ValueError("Нужны адрес API и имя модели")
    url = _provider_base(settings) + "/chat/completions"
    payload_body: dict[str, Any] = {
        "model": settings.model_name.strip(),
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0.7,
    }
    if get_settings().model_disable_reasoning:
        payload_body["reasoning_effort"] = "none"
        payload_body["chat_template_kwargs"] = {"enable_thinking": False}
    payload = _open(
        url,
        settings,
        data=json.dumps(payload_body).encode("utf-8"),
        timeout=timeout,
    )
    return _reply_from_payload(payload)


def test_provider_model(settings: RuntimeSettings) -> dict[str, Any]:
    if not settings.model_name.strip() or not settings.model_path.strip():
        raise ValueError("Нужны адрес API и имя модели")
    url = _provider_base(settings) + "/chat/completions"
    payload_body: dict[str, Any] = {
        "model": settings.model_name.strip(),
        "messages": [{"role": "user", "content": "Ответь одним словом: ок"}],
        "max_tokens": 128,
        "temperature": 0,
    }
    if get_settings().model_disable_reasoning:
        payload_body["reasoning_effort"] = "none"
        payload_body["chat_template_kwargs"] = {"enable_thinking": False}
    body = json.dumps(payload_body).encode("utf-8")
    started = time.perf_counter()
    payload = _open(
        url,
        settings,
        data=body,
        timeout=max(20.0, settings.model_health_timeout_seconds),
    )
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    reply = _reply_from_payload(payload)
    usage = payload.get("usage") if isinstance(payload, dict) else None
    total_tokens = 0
    if isinstance(usage, dict):
        total_tokens = int(usage.get("total_tokens") or 0)
    return {
        "ok": True,
        "model": settings.model_name.strip(),
        "latency_ms": elapsed_ms,
        "reply": reply[:240],
        "total_tokens": total_tokens,
    }
