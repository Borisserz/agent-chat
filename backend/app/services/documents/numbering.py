"""OOXML numbering.xml parser and list marker generator."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from lxml import etree

from .security import safe_xml_frombytes
from .utils import safe_int as _safe_int

_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_NS = {"w": _W}

_SIMPLE = re.compile(r"\d+[.)]")
_MAX_START = 100_000
_RU = "абвгдежзиклмнопрстуфхцчшщэюя"
_ROMAN = (
    (1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"),
    (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i"),
)


def _q(name: str) -> str:
    return f"{{{_W}}}{name}"


def _val(el: etree._Element | None, child: str) -> str | None:
    found = el.find(f"w:{child}", _NS) if el is not None else None
    return found.get(_q("val")) if found is not None else None


def list_bullet(marker: str | None) -> str:
    """Format list prefix: '3.' stays '3.', 'a)' / '1.2.' -> '- a)', bullet '' -> '-'."""
    if not marker:
        return "-"
    return marker if _SIMPLE.fullmatch(marker) else f"- {marker}"


@dataclass
class _Level:
    start: int = 1
    fmt: str = "decimal"
    text: str = "%1."
    restart: int | None = None
    legal: bool = False


@dataclass
class _Num:
    abstract: str
    starts: dict[int, int] = field(default_factory=dict)
    levels: dict[int, _Level] = field(default_factory=dict)


def _clamp_start(value: int) -> int:
    return max(0, min(value, _MAX_START))


def _parse_level(lvl: etree._Element, base: _Level | None = None) -> _Level:
    level = _Level(**vars(base)) if base else _Level()
    if (start := _safe_int(_val(lvl, "start"))) is not None:
        level.start = _clamp_start(start)
    if (v := _val(lvl, "numFmt")) is not None:
        level.fmt = v
    if (v := _val(lvl, "lvlText")) is not None:
        level.text = v
    if (restart := _safe_int(_val(lvl, "lvlRestart"))) is not None and 0 <= restart < 9:
        level.restart = restart
    if lvl.find("w:isLgl", _NS) is not None:
        level.legal = True
    return level


def _letters(n: int, alphabet: str) -> str:
    n = max(n, 1)
    if n > 10_000:
        return str(n)
    return alphabet[(n - 1) % len(alphabet)] * ((n - 1) // len(alphabet) + 1)


def _roman(n: int) -> str:
    if not (1 <= n <= 3999):
        return str(n)
    out = ""
    for value, sym in _ROMAN:
        while n >= value:
            out, n = out + sym, n - value
    return out


def _format(n: int, fmt: str) -> str:
    if fmt == "decimalZero":
        return f"{n:02d}"
    if fmt == "lowerLetter":
        return _letters(n, "abcdefghijklmnopqrstuvwxyz")
    if fmt == "upperLetter":
        return _letters(n, "ABCDEFGHIJKLMNOPQRSTUVWXYZ")
    if fmt == "lowerRoman":
        return _roman(n)
    if fmt == "upperRoman":
        return _roman(n).upper()
    if fmt == "russianLower":
        return _letters(n, _RU)
    if fmt == "russianUpper":
        return _letters(n, _RU.upper())
    if fmt == "none":
        return ""
    return str(n)


class Numbering:
    def __init__(
        self, numbering_xml: bytes | None, styles_xml: bytes | etree._Element | None
    ) -> None:
        self.abstract: dict[str, dict[int, _Level]] = {}
        self.links: dict[str, str] = {}
        self.nums: dict[str, _Num] = {}
        self.styles: dict[str, tuple[str | None, str | None, str | None]] = {}
        self.default_style: str | None = None
        self.counters: dict[str, list[int | None]] = {}
        self.seen: set[str] = set()

        if numbering_xml:
            root = safe_xml_frombytes(numbering_xml)
            for ab in root.findall("w:abstractNum", _NS):
                aid = ab.get(_q("abstractNumId"))
                if aid is None:
                    continue
                levels: dict[int, _Level] = {}
                for lvl in ab.findall("w:lvl", _NS):
                    ilvl = _safe_int(lvl.get(_q("ilvl")), 0)
                    if ilvl is not None and 0 <= ilvl < 9:
                        levels[ilvl] = _parse_level(lvl)
                self.abstract[aid] = levels
                if (link := _val(ab, "numStyleLink")) is not None:
                    self.links[aid] = link

            for num in root.findall("w:num", _NS):
                num_id = num.get(_q("numId"))
                if num_id is None:
                    continue
                entry = _Num(_val(num, "abstractNumId") or "")
                for override in num.findall("w:lvlOverride", _NS):
                    ilvl = _safe_int(override.get(_q("ilvl")), 0)
                    if ilvl is None or not (0 <= ilvl < 9):
                        continue
                    if (start_ov := _safe_int(_val(override, "startOverride"))) is not None:
                        entry.starts[ilvl] = _clamp_start(start_ov)
                    if (lvl := override.find("w:lvl", _NS)) is not None:
                        base_level = entry.levels.get(ilvl) or self.abstract.get(
                            entry.abstract, {}
                        ).get(ilvl)
                        entry.levels[ilvl] = _parse_level(lvl, base=base_level)
                self.nums[num_id] = entry

        if styles_xml is not None:
            styles_root = (
                safe_xml_frombytes(styles_xml)
                if isinstance(styles_xml, (bytes, bytearray))
                else styles_xml
            )
            for style in styles_root.findall("w:style", _NS):
                style_type = style.get(_q("type"))
                if style_type not in ("paragraph", "numbering"):
                    continue
                sid = style.get(_q("styleId"))
                if sid is None:
                    continue
                num_pr = style.find("w:pPr/w:numPr", _NS)
                self.styles[sid] = (
                    _val(num_pr, "numId"),
                    _val(num_pr, "ilvl"),
                    _val(style, "basedOn"),
                )
                if style_type == "paragraph" and style.get(_q("default")) in ("1", "true"):
                    self.default_style = sid

    def _style_num(self, sid: str | None) -> tuple[str | None, str | None]:
        num_id = ilvl = None
        seen_styles: set[str] = set()
        for _ in range(20):
            if sid is None or sid in seen_styles or sid not in self.styles:
                break
            seen_styles.add(sid)
            s_num, s_ilvl, based = self.styles[sid]
            num_id = num_id or s_num
            ilvl = ilvl or s_ilvl
            sid = based
        return num_id, ilvl

    def _levels(self, num: _Num) -> tuple[str, dict[int, _Level]]:
        aid = num.abstract
        if aid in self.links:
            linked, _ = self._style_num(self.links[aid])
            if linked is not None and linked in self.nums:
                aid = self.nums[linked].abstract
        levels = dict(self.abstract.get(aid, {}))
        levels.update(num.levels)
        return aid, levels

    def fresh_counters(self) -> Numbering:
        """Return a view sharing parsed numbering definitions with isolated counters."""
        clone = Numbering.__new__(Numbering)
        clone.abstract = self.abstract
        clone.links = self.links
        clone.nums = self.nums
        clone.styles = self.styles
        clone.default_style = self.default_style
        clone.counters = {}
        clone.seen = set()
        return clone

    def marker_with_level(self, p: etree._Element) -> tuple[str | None, int]:
        """Return (marker, ilvl) for a paragraph; ('', ilvl) for bullet; (None, 0) if unnumbered."""
        ppr = p.find("w:pPr", _NS)
        num_pr = ppr.find("w:numPr", _NS) if ppr is not None else None
        num_id, ilvl = _val(num_pr, "numId"), _val(num_pr, "ilvl")
        if num_id is None or ilvl is None:
            s_num, s_ilvl = self._style_num(_val(ppr, "pStyle") or self.default_style)
            num_id, ilvl = num_id or s_num, ilvl or s_ilvl
        if num_id in (None, "0") or num_id not in self.nums:
            return None, 0
        level_no = _safe_int(ilvl, 0)
        if level_no is None or not (0 <= level_no < 9):
            return None, 0
        num = self.nums[num_id]
        aid, levels = self._levels(num)
        level = levels.get(level_no)
        if level is None:
            return None, 0
        counters = self.counters.setdefault(aid, [None] * 9)
        if num_id not in self.seen:
            self.seen.add(num_id)
            for lvl_no, start in num.starts.items():
                if 0 <= lvl_no < 9:
                    counters[lvl_no] = start - 1
        current = counters[level_no]
        counters[level_no] = level.start if current is None else current + 1
        for deeper in range(level_no + 1, 9):
            restart = levels[deeper].restart if deeper in levels else None
            if restart is None or (restart and level_no < restart):
                counters[deeper] = None
        if level.fmt == "bullet":
            return "", level_no

        def sub(m: re.Match[str]) -> str:
            k = int(m.group(1)) - 1
            if not (0 <= k < 9):
                return ""
            src = levels.get(k, _Level())
            value = counters[k] if counters[k] is not None else src.start
            return _format(value, "decimal" if level.legal else src.fmt)

        return re.sub(r"%([1-9])", sub, level.text).strip(), level_no

    def marker(self, p: etree._Element) -> str | None:
        return self.marker_with_level(p)[0]
