"""Neutral TableCell grid to Markdown renderer (GFM grid, key-value list, or layout blocks)."""

from __future__ import annotations

import re
from dataclasses import dataclass

MAX_HEADER_ROWS = 3
MAX_SHORT_CELL = 40
_HEADER_STEMS = (
    "атрибут", "вариант", "действи", "значени", "единиц", "команд", "комментари", "критери",
    "метод", "наименовани", "названи", "назначени", "описани", "определени", "опци", "параметр",
    "показател", "поле", "пояснени", "пример", "примечани", "результат", "свойств", "содержани",
    "термин", "требовани", "тип", "формул", "функци", "характеристик", "что", "как", "зачем",
    "name", "value", "description", "type", "parameter", "option", "example", "field",
    "metric", "unit", "status", "date", "amount", "total", "notes", "item", "column",
)
_NUMERIC = re.compile(r"[-+−–]?\d[\d\s.,]*%?")
_YEAR_LABEL = re.compile(r"(?:19|20)\d{2}")


@dataclass(frozen=True)
class TableCell:
    lines: tuple[str, ...]
    bold: bool = False
    origin: tuple[int, int] = (0, 0)
    h_cont: bool = False
    v_cont: bool = False

    @property
    def text(self) -> str:
        return " ".join(self.lines)

    @property
    def empty(self) -> bool:
        return not self.lines


def _normalize_grid(grid: list[list[TableCell]]) -> list[list[TableCell]]:
    """Pad jagged rows to max column width so irregular tables never raise IndexError."""
    if not grid:
        return []
    max_cols = max((len(row) for row in grid), default=0)
    if max_cols == 0:
        return []
    normalized: list[list[TableCell]] = []
    for r, row in enumerate(grid):
        if len(row) < max_cols:
            padded = list(row) + [
                TableCell((), False, (r, c), False, False) for c in range(len(row), max_cols)
            ]
            normalized.append(padded)
        else:
            normalized.append(list(row))
    return normalized


def _drop_empty(grid: list[list[TableCell]]) -> list[list[TableCell]]:
    def own_empty(cell: TableCell) -> bool:
        return cell.empty or cell.h_cont

    grid = _normalize_grid(grid)
    grid = [row for row in grid if not all(cell.empty for cell in row)]
    if not grid:
        return []
    keep = [c for c in range(len(grid[0])) if not all(own_empty(row[c]) for row in grid)]
    if not keep:
        return []
    return [[row[c] for c in keep] for row in grid]


def _origins(grid: list[list[TableCell]]) -> list[TableCell]:
    seen: dict[tuple[int, int], TableCell] = {}
    for row in grid:
        for cell in row:
            seen.setdefault(cell.origin, cell)
    return list(seen.values())


def _is_numeric(text: str) -> bool:
    return bool(_NUMERIC.fullmatch(text.strip()))


def _full_width(row: list[TableCell]) -> bool:
    """Section row: a single cell merged across the full width."""
    return len(row) > 1 and len({cell.origin for cell in row}) == 1


_SIG_LINE = re.compile(r"(?<!\w)_{4,}(?!\w)")


def _is_signature(grid: list[list[TableCell]]) -> bool:
    if len(grid) > 4:
        return False
    origins = _origins(grid)
    if any(_SIG_LINE.search(cell.text) for cell in origins):
        return True
    labels = [cell.text.strip() for cell in grid[0] if not cell.empty and not cell.h_cont]
    return (
        len(labels) >= 2
        and all(t.endswith(":") for t in labels)
        and all(any(ch.isalpha() for ch in t) and not _is_numeric(t.rstrip(":")) for t in labels)
    )


_INLINE_BREAK = re.compile(r"\s*<br\s*/?>\s*|\s*\n\s*", re.IGNORECASE)


def _strip_bold_markers(text: str) -> str:
    """Strip inline Markdown bold delimiters so headers and section titles never double-wrap."""
    return text.replace("**", "").strip()


def _is_layout(grid: list[list[TableCell]], *, bordered: bool = True) -> bool:
    rows, cols = len(grid), len(grid[0])
    if cols == 1:
        return True
    if rows == 1:
        return True
    if _is_signature(grid):
        return True
    if cols >= 3:
        header_filled = [c for c in grid[0] if not c.empty]
        if len(header_filled) >= 2 and all(len(c.text) <= MAX_SHORT_CELL for c in header_filled):
            # Genuine cross-tab / matrix tables often leave corner cell (0,0) empty or have sparse data cells.
            return False
        if all(not cell.empty for cell in grid[0]):
            return False
    origins = _origins(grid)
    empty_ratio = sum(cell.empty for cell in origins) / len(origins)
    return empty_ratio >= (0.65 if bordered else 0.5)


def _is_key_value(grid: list[list[TableCell]]) -> bool:
    if len(grid[0]) != 2 or len(grid) < 2:
        return False
    rows = [row for row in grid if not _full_width(row)]
    if len(rows) < 2:
        return False
    if _header_by_bold(rows) or _header_by_words(rows[0]):
        return False
    left = [row[0].text for row in rows]
    right = [row[1].text for row in rows]
    filled = [t for t in left if t]
    if len(filled) < 0.8 * len(rows) or not filled:
        return False
    if max(map(len, filled)) > 80 or sum(map(len, filled)) / len(filled) > 40:
        return False
    if sum(map(_is_numeric, filled)) >= 0.5 * len(filled):
        return False
    if sum(t.endswith(":") for t in right if t) >= 0.5 * max(1, sum(map(bool, right))):
        return False
    return len(set(filled)) >= 0.8 * len(filled)


def _header_by_words(row: list[TableCell]) -> bool:
    def header_like(cell: TableCell) -> bool:
        text = cell.text.lower()
        return (
            0 < len(text) <= MAX_SHORT_CELL
            and not re.search(r"\d|:$", text)
            and any(word.startswith(_HEADER_STEMS) for word in re.findall(r"\w+", text))
        )

    return all(header_like(cell) for cell in row)


def _header_by_bold(grid: list[list[TableCell]]) -> bool:
    first = [cell for cell in grid[0] if not cell.empty]
    if not first or not all(cell.bold for cell in first):
        return False
    body = [cell for row in grid[1:] for cell in row if not cell.empty]
    return bool(body) and not all(cell.bold for cell in body)


def _header_depth(grid: list[list[TableCell]]) -> int:
    rows = len(grid)
    first = [cell for cell in grid[0] if not cell.empty]
    is_year_header = (
        rows > 1
        and bool(first)
        and all(_YEAR_LABEL.fullmatch(c.text.strip()) for c in first)
        and not all(_YEAR_LABEL.fullmatch(c.text.strip()) for c in grid[1] if not c.empty)
    )
    if (
        not _header_by_bold(grid)
        and not is_year_header
        and first
        and sum(_is_numeric(c.text) for c in first) >= 0.5 * len(first)
    ):
        return 0
    depth, changed = 1, True
    max_depth = min(rows, MAX_HEADER_ROWS)
    while changed and depth < max_depth:
        changed = False
        for r in range(depth):
            for c, cell in enumerate(grid[r]):
                if cell.empty or cell.v_cont or cell.h_cont:
                    continue
                end = max(rr for rr in range(rows) if grid[rr][c].origin == cell.origin) + 1
                wide = any(other.origin == cell.origin for other in grid[r][c + 1 :])
                need = end + 1 if wide and not _full_width(grid[r]) else end
                if need > depth:
                    depth, changed = need, True
    while (
        depth < rows
        and all(cell.bold for cell in grid[depth] if not cell.empty)
        and any(not cell.empty for cell in grid[depth])
        and _header_by_bold(grid)
        and depth < MAX_HEADER_ROWS
    ):
        depth += 1
    return min(depth, MAX_HEADER_ROWS, rows - 1) if rows > 1 else 0


def md_cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\r", " ").replace("\n", "<br>")


_md_cell = md_cell


def _render_grid(grid: list[list[TableCell]]) -> str:
    depth = _header_depth(grid) if len(grid) > 1 else 1
    cols = len(grid[0])
    header: list[str] = []
    for c in range(cols):
        parts: list[str] = []
        for r in range(depth):
            text = _strip_bold_markers(grid[r][c].text)
            if text and (not parts or parts[-1] != text):
                parts.append(text)
        header.append(" / ".join(parts))

    body: list[list[str]] = []
    for row in grid[depth:]:
        if _full_width(row):
            body.append([f"**{_strip_bold_markers(row[0].text)}**"] + [""] * (cols - 1))
            continue
        cells = ["" if cell.h_cont else "<br>".join(cell.lines) for cell in row]
        if [_strip_bold_markers(cell.text) for cell in row] == header:
            continue
        body.append(cells)

    lines = [
        "| " + " | ".join(map(_md_cell, header)) + " |",
        "|" + "|".join(["---"] * cols) + "|",
    ]
    lines += ["| " + " | ".join(map(_md_cell, row)) + " |" for row in body]
    return "\n".join(lines)


def _render_key_value(grid: list[list[TableCell]]) -> list[str]:
    blocks: list[str] = []
    items: list[str] = []
    for row in grid:
        if _full_width(row):
            if items:
                blocks.append("\n".join(items))
                items = []
            blocks.append(f"**{_strip_bold_markers(row[0].text)}**")
            continue
        key = _strip_bold_markers(row[0].text).rstrip(":").strip()
        raw_parts = [_INLINE_BREAK.sub("; ", part).strip() for part in row[1].lines]
        value = "; ".join(p for p in raw_parts if p)
        if key and value:
            items.append(f"- **{key}:** {value}")
        elif key:
            items.append(f"- **{key}**")
        elif value:
            items.append(f"- {value}")
    if items:
        blocks.append("\n".join(items))
    return blocks


def _render_layout(grid: list[list[TableCell]]) -> list[str]:
    if _is_signature(grid):
        cells = [row[c] for c in range(len(grid[0])) for row in grid]
    else:
        cells = [cell for row in grid for cell in row]
    seen: set[tuple[int, int]] = set()
    blocks: list[str] = []
    for cell in cells:
        if cell.origin in seen or cell.empty:
            continue
        seen.add(cell.origin)
        blocks.append("\n".join(cell.lines))
    return blocks


def render_table(grid: list[list[TableCell]], *, bordered: bool = True) -> list[str]:
    """Render a normalized TableCell grid to Markdown blocks."""
    grid = _drop_empty(grid)
    if not grid:
        return []
    caption: list[str] = []
    if len(grid) >= 3 and _full_width(grid[0]):
        caption = [f"**{_strip_bold_markers(grid[0][0].text)}**"]
        grid = _drop_empty(grid[1:])
        if not grid:
            return caption
    if _is_layout(grid, bordered=bordered):
        return caption + _render_layout(grid)
    if _is_key_value(grid):
        return caption + _render_key_value(grid)
    return caption + [_render_grid(grid)]
