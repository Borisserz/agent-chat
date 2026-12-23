"""Resolve and validate OpenAI-compatible model URLs."""

from __future__ import annotations

import ipaddress
import socket
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from app.core.config import get_settings

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
DOCKER_HOST_ALIASES = LOCAL_HOSTS | {"host.docker.internal"}
BLOCKED_NETWORKS = (
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("ff00::/8"),
)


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
    """Return a URL the current process can use to reach the provider."""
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


def _is_blocked_address(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    for network in BLOCKED_NETWORKS:
        if address.version == network.version and address in network:
            return True
    return False


def validate_model_url(url: str) -> str:
    """Reject unsafe provider URLs while keeping local model servers reachable."""
    raw = url.strip().rstrip("/")
    parts = urlsplit(raw)
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        raise ValueError("Адрес API должен начинаться с http:// или https://")

    host = parts.hostname.lower()
    if host in DOCKER_HOST_ALIASES:
        return raw

    allow_private = get_settings().model_allow_private_urls
    for address in _resolve_host(host):
        mapped = getattr(address, "ipv4_mapped", None)
        target = mapped if mapped is not None else address
        if _is_blocked_address(address) or (mapped is not None and _is_blocked_address(mapped)):
            raise ValueError("Этот адрес API запрещён")
        if target.is_loopback:
            continue
        if target.is_unspecified:
            raise ValueError("Этот адрес API запрещён")
        if (target.is_private or target.is_link_local) and not allow_private:
            raise ValueError("Приватный адрес API разрешён только при MODEL_ALLOW_PRIVATE_URLS")
    return raw


def _resolve_host(host: str) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    try:
        return [ipaddress.ip_address(host)]
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError("Не удалось разрешить адрес API") from exc
    addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    for info in infos:
        addresses.append(ipaddress.ip_address(info[4][0]))
    if not addresses:
        raise ValueError("Не удалось разрешить адрес API")
    return addresses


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
