"""Optional limit/cursor helpers that keep list endpoints backward compatible."""

from __future__ import annotations

from typing import TypeVar

T = TypeVar("T")


def clamp_limit(limit: int | None, *, default_max: int = 200) -> int | None:
    if limit is None:
        return None
    return max(1, min(limit, default_max))


def page_by_cursor(items: list[T], *, limit: int | None, cursor: str | None, key) -> tuple[list[T], str | None]:
    start = 0
    if cursor:
        for index, item in enumerate(items):
            if str(key(item)) == cursor:
                start = index + 1
                break
    sliced = items[start:]
    if limit is None:
        return sliced, None
    page = sliced[:limit]
    next_cursor = str(key(page[-1])) if len(sliced) > limit and page else None
    return page, next_cursor
