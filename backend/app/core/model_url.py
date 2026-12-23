"""Resolve OpenAI-compatible model URLs so Docker can reach host providers."""

from __future__ import annotations

import socket
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "0.0.0.0"}
DOCKER_HOST_ALIASES = LOCAL_HOSTS | {"host.docker.internal"}


def in_docker() -> bool:
    return Path("/.dockerenv").exists()


def host_gateway_ipv4() -> str | None:
    try:
        infos = socket.getaddrinfo(
            "host.docker.internal",
            None,
            socket.AF_INET,
            socket.SOCK_STREAM,
        )
    except socket.gaierror:
        return None
    for info in infos:
        ip = info[4][0]
        if ip:
            return str(ip)
    return None


def reachable_model_url(url: str) -> str:
    """Return a URL the current process can use to reach the provider.

    In Docker, localhost points at the container itself, and
    ``host.docker.internal`` may resolve to an unreachable IPv6 address.
    Local and host-gateway URLs are rewritten to the host IPv4 address.
    """
    raw = url.strip()
    if not raw or not in_docker():
        return raw

    parts = urlsplit(raw)
    host = (parts.hostname or "").lower()
    if host not in DOCKER_HOST_ALIASES:
        return raw

    ipv4 = host_gateway_ipv4()
    if not ipv4:
        if host in LOCAL_HOSTS:
            return _replace_host(parts, "host.docker.internal")
        return raw
    return _replace_host(parts, ipv4)


def _replace_host(parts, host: str) -> str:
    userinfo = ""
    if parts.username:
        userinfo = parts.username
        if parts.password:
            userinfo += f":{parts.password}"
        userinfo += "@"
    port = f":{parts.port}" if parts.port else ""
    netloc = f"{userinfo}{host}{port}"
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))
