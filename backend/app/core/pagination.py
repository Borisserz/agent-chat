"""Optional limit helpers that keep list endpoints backward compatible."""

from __future__ import annotations


def clamp_limit(limit: int | None, *, default_max: int = 200) -> int | None:
    if limit is None:
        return None
    return max(1, min(limit, default_max))
