from urllib.parse import urlparse

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.config import get_settings

SAFE_METHODS = {b"GET", b"HEAD", b"OPTIONS"}


def _header_map(scope: Scope) -> dict[str, str]:
    headers: dict[str, str] = {}
    for key, value in scope.get("headers") or []:
        headers[key.decode("latin1").lower()] = value.decode("latin1")
    return headers


def _origin_allowed(origin: str, allowed: list[str]) -> bool:
    return origin.rstrip("/") in {item.rstrip("/") for item in allowed}


class OriginCSRFMiddleware:
    """Reject browser cross-site writes whose Origin is not allowed."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method", "GET").encode("ascii") in SAFE_METHODS:
            await self.app(scope, receive, send)
            return

        settings = get_settings()
        allowed = settings.cors_origins_list
        headers = _header_map(scope)
        origin = headers.get("origin")
        if origin and not _origin_allowed(origin, allowed):
            response = JSONResponse({"detail": "Недопустимый Origin"}, status_code=403)
            await response(scope, receive, send)
            return

        referer = headers.get("referer")
        if not origin and referer:
            parsed = urlparse(referer)
            referer_origin = f"{parsed.scheme}://{parsed.netloc}"
            if not _origin_allowed(referer_origin, allowed):
                response = JSONResponse({"detail": "Недопустимый Origin"}, status_code=403)
                await response(scope, receive, send)
                return

        await self.app(scope, receive, send)
