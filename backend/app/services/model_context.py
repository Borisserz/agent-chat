"""Discover the model server's real context window and tokenizer, and fit prompts into it."""

from __future__ import annotations

import http.client
import ipaddress
import json
import os
import re
import threading
import time
import urllib.error
from dataclasses import dataclass, replace
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

from app.core.runtime import RuntimeSettings
from app.services import provider

_CACHE_TTL_SECONDS = 120.0
_LEARNED_TTL_SECONDS = 900.0
_PROBE_TIMEOUT_SECONDS = 2.0
_TOKENIZE_TIMEOUT_SECONDS = 6.0
_MAX_CACHE_ENTRIES = 64

_PROVIDER_ERRORS = (
    urllib.error.URLError,
    http.client.HTTPException,
    TimeoutError,
    OSError,
    ValueError,
)

_lock = threading.Lock()
_windows: dict[tuple[str, str], tuple[int | None, float]] = {}
_tokenizers: dict[tuple[str, str], tuple[str | None, float]] = {}


def clear_model_context_cache() -> None:
    with _lock:
        _windows.clear()
        _tokenizers.clear()


def _discovery_enabled() -> bool:
    return not os.environ.get("PYTEST_CURRENT_TEST")


def _key(settings: RuntimeSettings) -> tuple[str, str]:
    return (str(settings.model_path or "").strip(), str(settings.model_name or "").strip())


def _store(cache: dict, key: tuple[str, str], value: Any, ttl: float) -> None:
    with _lock:
        if len(cache) >= _MAX_CACHE_ENTRIES and key not in cache:
            cache.pop(next(iter(cache)))
        cache[key] = (value, time.monotonic() + ttl)


def _cached(cache: dict, key: tuple[str, str]) -> tuple[bool, Any]:
    with _lock:
        entry = cache.get(key)
        if entry is not None and entry[1] > time.monotonic():
            return True, entry[0]
    return False, None


def _positive_int(raw: Any) -> int | None:
    if isinstance(raw, bool):
        return None
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def server_root(base: str) -> str:
    """Return the server root for an OpenAI-compatible base URL ending in /v1."""
    parts = urlsplit(base.rstrip("/"))
    path = parts.path.rstrip("/")
    if path.endswith("/v1"):
        path = path[: -len("/v1")]
    return urlunsplit((parts.scheme, parts.netloc, path, "", "")).rstrip("/")


def _is_self_hosted(base: str) -> bool:
    host = (urlsplit(base).hostname or "").lower()
    if not host:
        return False
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return "." not in host or host.endswith((".local", ".lan", ".internal", ".home"))
    return address.is_private or address.is_loopback


def _base(settings: RuntimeSettings) -> str | None:
    path, name = _key(settings)
    if not path or not name:
        return None
    try:
        return provider._provider_base(settings)
    except _PROVIDER_ERRORS:
        return None


class _Unreachable(Exception):
    pass


def _get(url: str, settings: RuntimeSettings) -> Any:
    try:
        return provider._open(url, settings, timeout=_PROBE_TIMEOUT_SECONDS)
    except urllib.error.HTTPError:
        return None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise _Unreachable from exc
    except _PROVIDER_ERRORS:
        return None


def _props_window(payload: Any) -> int | None:
    if not isinstance(payload, dict):
        return None
    defaults = payload.get("default_generation_settings")
    if isinstance(defaults, dict):
        found = _positive_int(defaults.get("n_ctx"))
        if found is not None:
            return found
    return _positive_int(payload.get("n_ctx"))


_WINDOW_FIELDS = (
    "loaded_context_length",
    "n_ctx",
    "max_model_len",
    "context_length",
    "context_window",
)


def _model_window(rows: Any, name: str) -> int | None:
    if not isinstance(rows, list):
        return None
    for item in rows:
        if not isinstance(item, dict):
            continue
        model_id = str(item.get("id") or item.get("name") or "").strip()
        if model_id.lower() != name.lower():
            continue
        meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
        for source in (item, meta):
            for field in _WINDOW_FIELDS:
                found = _positive_int(source.get(field))
                if found is not None:
                    return found
    return None


def discover_server_window(settings: RuntimeSettings) -> int | None:
    """Ask the provider for the context size this model actually has."""
    base = _base(settings)
    if base is None:
        return None
    root = server_root(base)
    name = _key(settings)[1]
    try:
        if _is_self_hosted(base):
            found = _props_window(_get(f"{root}/props?model={quote(name)}", settings))
            if found is not None:
                return found
        urls = [f"{base}/models"]
        if _is_self_hosted(base):
            urls.append(f"{root}/api/v0/models")
        for url in urls:
            payload = _get(url, settings)
            rows = payload.get("data") if isinstance(payload, dict) else payload
            found = _model_window(rows, name)
            if found is not None:
                return found
    except _Unreachable:
        return None
    return None


def inspect_provider_model(
    settings: RuntimeSettings,
    model_name: str,
) -> tuple[bool, bool | None, int | None]:
    """Return whether the provider answered, whether the model is listed, and its context."""
    probe = replace(settings, model_name=model_name.strip())
    try:
        base = provider._provider_base(probe)
        payload = provider._open(
            f"{base}/models",
            probe,
            timeout=max(8.0, probe.model_health_timeout_seconds),
        )
    except _PROVIDER_ERRORS:
        return False, None, discover_server_window(probe)
    rows = payload.get("data") if isinstance(payload, dict) else payload
    if not isinstance(rows, list) or not rows:
        return True, None, discover_server_window(probe)
    found = False
    window = None
    needle = model_name.strip().lower()
    for item in rows:
        if isinstance(item, str):
            model_id = item.strip()
        elif isinstance(item, dict):
            model_id = str(item.get("id") or item.get("name") or "").strip()
        else:
            continue
        if model_id.lower() != needle:
            continue
        found = True
        window = _model_window([item] if isinstance(item, dict) else [], model_id)
        break
    if window is None:
        window = discover_server_window(probe)
    return True, found, window


def fill_missing_context_lengths(settings: RuntimeSettings, models: list[dict[str, Any]]) -> None:
    """Fill context_length for self-hosted servers that omit it from /v1/models."""
    missing = [row for row in models if not row.get("context_length")]
    if not missing or not _discovery_enabled():
        return
    try:
        base = provider._provider_base(settings)
    except _PROVIDER_ERRORS:
        return
    if not _is_self_hosted(base):
        return
    root = server_root(base)
    try:
        if len(models) == 1:
            found = _props_window(_get(f"{root}/props", settings))
            if found is not None:
                missing[0]["context_length"] = found
                return
        payload = _get(f"{root}/api/v0/models", settings)
        rows = payload.get("data") if isinstance(payload, dict) else payload
        for row in missing:
            row["context_length"] = _model_window(rows, str(row.get("id") or ""))
    except _Unreachable:
        return


def effective_context_window(settings: RuntimeSettings) -> int:
    """Return the configured window, clamped to what the model server actually allows."""
    configured = _positive_int(getattr(settings, "model_context_window", None)) or 40000
    key = _key(settings)
    hit, server = _cached(_windows, key)
    if not hit:
        if not _discovery_enabled():
            return configured
        server = discover_server_window(settings)
        _store(_windows, key, server, _CACHE_TTL_SECONDS)
    if server is None:
        return configured
    return min(configured, server)


def remember_server_window(settings: RuntimeSettings, window: int) -> None:
    """Record a context limit reported by the server in an overflow error."""
    if window > 0:
        _store(_windows, _key(settings), window, _LEARNED_TTL_SECONDS)


def _tokenize_request(kind: str, settings: RuntimeSettings, text: str) -> int | None:
    base = _base(settings)
    if base is None:
        return None
    name = _key(settings)[1]
    if kind == "llama":
        body: dict[str, Any] = {"content": text, "model": name, "add_special": False}
    else:
        body = {"prompt": text, "model": name, "add_special_tokens": False}
    try:
        payload = provider._open(
            f"{server_root(base)}/tokenize",
            settings,
            data=json.dumps(body).encode("utf-8"),
            timeout=_TOKENIZE_TIMEOUT_SECONDS,
        )
    except urllib.error.HTTPError:
        return None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise _Unreachable from exc
    except _PROVIDER_ERRORS:
        return None
    if not isinstance(payload, dict):
        return None
    count = _positive_int(payload.get("count"))
    if count is not None:
        return count
    tokens = payload.get("tokens")
    if isinstance(tokens, list) and tokens:
        return len(tokens)
    return None


def count_server_tokens(settings: RuntimeSettings, text: str) -> int | None:
    """Count tokens with the server tokenizer, or return None when it is unavailable."""
    if not text.strip():
        return 0
    key = _key(settings)
    hit, kind = _cached(_tokenizers, key)
    try:
        if hit:
            return _tokenize_request(kind, settings, text) if kind else None
        if not _discovery_enabled():
            return None
        base = _base(settings)
        if base is not None and _is_self_hosted(base):
            for candidate in ("llama", "vllm"):
                count = _tokenize_request(candidate, settings, text)
                if count is not None:
                    _store(_tokenizers, key, candidate, _CACHE_TTL_SECONDS)
                    return count
    except _Unreachable:
        pass
    _store(_tokenizers, key, None, _CACHE_TTL_SECONDS)
    return None


def reply_reserve_tokens(window: int) -> int:
    """Tokens kept free for the model's answer."""
    return max(0, min(4096, window // 10))


def prompt_overhead_tokens(message_count: int) -> int:
    """Allowance for the chat template around each message."""
    return 128 + 8 * (message_count + 2)


def turn_document_budget(configured_budget: int, window: int, used_tokens: int) -> int:
    """Shrink the document budget so history, documents and the reply share one window."""
    remaining = window - reply_reserve_tokens(window) - used_tokens
    return max(0, min(configured_budget, remaining))


def scaled_budget(current_budget: int, estimated: int, actual: int, limit: int) -> int:
    """Translate a real-token limit into the estimator units used for packing."""
    if actual <= 0 or estimated <= 0:
        return current_budget
    target = int(estimated * (limit / actual) * 0.95)
    return max(0, min(current_budget, target))


@dataclass(frozen=True)
class ContextOverflow:
    requested: int | None = None
    limit: int | None = None


_OVERFLOW_MARKERS = (
    "exceed_context_size",
    "exceeds the available context size",
    "context_length_exceeded",
    "maximum context length",
    "context length",
    "context window",
    "context size",
    "prompt is too long",
    "input is too long",
    "too many tokens",
    "n_keep",
)
_OVERFLOW_PATTERNS = (
    (
        re.compile(
            r"request \((\d+) tokens\) exceeds the available context size \((\d+) tokens\)"
        ),
        False,
    ),
    (re.compile(r"maximum context length is (\d+) tokens.*?resulted in (\d+) tokens"), True),
    (re.compile(r"maximum context length is (\d+) tokens.*?requested (\d+) tokens"), True),
    (re.compile(r"prompt is too long: (\d+) tokens > (\d+) maximum"), False),
    (
        re.compile(r"input length \((\d+) tokens\) exceeds the maximum allowed length \((\d+)"),
        False,
    ),
)


def detect_context_overflow(exc: BaseException) -> ContextOverflow | None:
    """Recognise provider errors caused by a prompt larger than the context window."""
    body = getattr(exc, "body", None)
    text = str(exc)
    if body is not None:
        text = f"{text} {body}"
    lowered = text.lower()
    if not any(marker in lowered for marker in _OVERFLOW_MARKERS):
        return None
    if isinstance(body, dict):
        error = body.get("error") if isinstance(body.get("error"), dict) else body
        requested = _positive_int(error.get("n_prompt_tokens"))
        limit = _positive_int(error.get("n_ctx"))
        if requested and limit:
            return ContextOverflow(requested, limit)
    for pattern, limit_first in _OVERFLOW_PATTERNS:
        match = pattern.search(lowered)
        if match:
            first, second = int(match.group(1)), int(match.group(2))
            return ContextOverflow(second, first) if limit_first else ContextOverflow(first, second)
    return ContextOverflow()


def overflow_retry_budget(
    current_budget: int,
    doc_tokens: int,
    other_tokens: int,
    overflow: ContextOverflow,
) -> int:
    """Pick a smaller document budget after the server rejected the prompt as too long."""
    base = min(current_budget, doc_tokens) if doc_tokens > 0 else current_budget
    if overflow.requested and overflow.limit and overflow.requested > 0:
        estimated_total = doc_tokens + other_tokens
        if estimated_total > 0:
            ratio = overflow.requested / estimated_total
            allowed = (overflow.limit - reply_reserve_tokens(overflow.limit)) / ratio
            target = int((allowed - other_tokens) * 0.9)
            return max(0, min(target, int(base * 0.9)))
    return int(base * 0.6)
