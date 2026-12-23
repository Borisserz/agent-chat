"""Font-scoped mapping from Symbol, Wingdings, and MT-Extra PUA/sym codes to Unicode."""

from __future__ import annotations

import re

_SYMBOL_MAP: dict[int, str] = {
    0x20: " ",
    0x2A: "*",
    0x2D: "-",
    0x3D: "=",
    # Uppercase Greek (0x41..0x5A)
    0x41: "Α",
    0x42: "Β",
    0x43: "Χ",
    0x44: "Δ",
    0x45: "Ε",
    0x46: "Φ",
    0x47: "Γ",
    0x48: "Η",
    0x49: "Ι",
    0x4A: "ϑ",
    0x4B: "Κ",
    0x4C: "Λ",
    0x4D: "Μ",
    0x4E: "Ν",
    0x4F: "Ο",
    0x50: "Π",
    0x51: "Θ",
    0x52: "Ρ",
    0x53: "Σ",
    0x54: "Τ",
    0x55: "Υ",
    0x56: "ς",
    0x57: "Ω",
    0x58: "Ξ",
    0x59: "Ψ",
    0x5A: "Ζ",
    # Lowercase Greek (0x61..0x7A)
    0x61: "α",
    0x62: "β",
    0x63: "χ",
    0x64: "δ",
    0x65: "ε",
    0x66: "φ",
    0x67: "γ",
    0x68: "η",
    0x69: "ι",
    0x6A: "ϕ",
    0x6B: "κ",
    0x6C: "λ",
    0x6D: "μ",
    0x6E: "ν",
    0x6F: "ο",
    0x70: "π",
    0x71: "θ",
    0x72: "ρ",
    0x73: "σ",
    0x74: "τ",
    0x75: "υ",
    0x76: "ϖ",
    0x77: "ω",
    0x78: "ξ",
    0x79: "ψ",
    0x7A: "ζ",
    # Math, arrows, punctuation, and brace pieces
    0xA2: "′",
    0xA3: "≤",
    0xA5: "∞",
    0xAC: "←",
    0xAD: "↑",
    0xAE: "→",
    0xAF: "↓",
    0xB0: "°",
    0xB1: "±",
    0xB2: "″",
    0xB3: "≥",
    0xB4: "×",
    0xB6: "∂",
    0xB7: "•",
    0xB8: "÷",
    0xB9: "≠",
    0xBA: "≡",
    0xBB: "≈",
    0xC7: "∩",
    0xC8: "∪",
    0xCC: "⊂",
    0xCE: "∈",
    0xCF: "∉",
    0xD5: "∏",
    0xD6: "√",
    0xD7: "⋅",
    0xDB: "⇔",
    0xDC: "⇐",
    0xDE: "⇒",
    0xE3: "©",
    0xE5: "∑",
    0xEC: "{",
    0xED: "{",
    0xEE: "{",
    0xEF: "|",
    0xF2: "∫",
}

_WINGDINGS_MAP: dict[int, str] = {
    0x6C: "•",
    0x6E: "•",
    0xA7: "▪",
    0xB7: "•",
    0xD8: "→",
    0xE0: "→",
    0xE8: "→",
    0xFB: "✗",
    0xFC: "✓",
}

_MT_EXTRA_MAP: dict[int, str] = {
    0x29: "…",
    0x6C: "ℓ",
}

_WINGDINGS_RE = re.compile(r"wingdings", re.IGNORECASE)
_MT_EXTRA_RE = re.compile(r"mt[-_\s]?extra", re.IGNORECASE)
_SYMBOL_RE = re.compile(r"symbol", re.IGNORECASE)
_PUA_RE = re.compile(r"[\uf000-\uf0ff]")


def _lookup_code(low: int, font_name: str) -> str | None:
    if _WINGDINGS_RE.search(font_name):
        return _WINGDINGS_MAP.get(low)
    if _MT_EXTRA_RE.search(font_name):
        return _MT_EXTRA_MAP.get(low)
    if _SYMBOL_RE.search(font_name):
        return _SYMBOL_MAP.get(low)
    # Unknown or empty font: prefer Symbol, then Wingdings / MT-Extra for disjoint glyphs.
    return _SYMBOL_MAP.get(low) or _WINGDINGS_MAP.get(low) or _MT_EXTRA_MAP.get(low)


def decode_symbol_char(ch: str, font_name: str = "") -> str:
    """Decode a single PUA character (0xF000..0xF0FF) to Unicode using font-scoped tables."""
    if len(ch) != 1:
        return ch
    cp = ord(ch)
    if not (0xF000 <= cp <= 0xF0FF):
        return ch
    low = cp & 0xFF
    mapped = _lookup_code(low, font_name)
    if mapped is not None:
        return mapped
    return chr(low) if 0x20 <= low <= 0x7E else ch


def decode_symbol_code(hex_code: str, font_name: str = "") -> str:
    """Decode a Word w:sym hex code (e.g. 'F0BB' or 'BB') to Unicode."""
    cleaned = hex_code.strip()
    if not cleaned:
        return ""
    try:
        code = int(cleaned, 16)
    except ValueError:
        return ""
    low = code & 0xFF if 0xF000 <= code <= 0xF0FF else code
    if not (0x20 <= low <= 0xFF):
        return ""
    mapped = _lookup_code(low, font_name)
    if mapped is not None:
        return mapped
    return chr(low) if 0x20 <= low <= 0x7E else ""


def clean_pua_text(text: str) -> str:
    """Replace remaining 0xF000..0xF0FF PUA glyphs using default font fallback tables."""
    if not _PUA_RE.search(text):
        return text
    return _PUA_RE.sub(lambda m: decode_symbol_char(m.group(0)), text)
