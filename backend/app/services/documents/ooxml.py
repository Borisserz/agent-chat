"""Shared OOXML / ZIP archive helpers for DOCX, XLSX, and PPTX extractors."""

from __future__ import annotations

import posixpath
import re
import zipfile
from typing import Any
from urllib.parse import unquote

from .security import safe_read_zip_member, safe_xml_frombytes
from .types import DocumentCorruptError
from .utils import xml_local_name

_DC_NS = {"dc": "http://purl.org/dc/elements/1.1/"}
_DIAGRAM_NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "dgm": "http://schemas.openxmlformats.org/drawingml/2006/diagram",
}
_SKIP_DIAGRAM_PT_TYPES = frozenset(("pres", "sibTrans", "parTrans"))


def extract_smartart_lines(xml_bytes: bytes, *, dedupe: bool = False) -> list[str]:
    """Extract clean non-empty text lines from a SmartArt diagram data*.xml part."""
    root = safe_xml_frombytes(xml_bytes)
    lines: list[str] = []
    seen: set[str] = set()
    for pt in root.findall(".//dgm:pt", _DIAGRAM_NS):
        pt_type = (pt.get("type") or "node").strip()
        if pt_type in _SKIP_DIAGRAM_PT_TYPES:
            continue
        for p_el in pt.findall(".//a:p", _DIAGRAM_NS):
            text = re.sub(
                r"\s+", " ", "".join(t.text or "" for t in p_el.findall(".//a:t", _DIAGRAM_NS))
            ).strip()
            if not text:
                continue
            if dedupe:
                if text in seen:
                    continue
                seen.add(text)
            lines.append(text)
    if lines:
        return lines

    # Fallback: scan all a:p nodes deduplicated in order when pt types are non-standard.
    seen.clear()
    for p_el in root.findall(".//a:p", _DIAGRAM_NS):
        text = re.sub(
            r"\s+", " ", "".join(t.text or "" for t in p_el.findall(".//a:t", _DIAGRAM_NS))
        ).strip()
        if text and text not in seen:
            seen.add(text)
            lines.append(text)
    return lines


def sanitize_alt(alt: str, fallback: str) -> str:
    """Normalize image alt text for inline markdown links."""
    cleaned = re.sub(r"[\r\n]+", " ", alt or "").replace("[", "(").replace("]", ")").strip()
    return cleaned or fallback


def find_zip_member(zip_names_lower: dict[str, str], name: str) -> str | None:
    """Case-insensitive lookup of a ZIP archive member by path."""
    return zip_names_lower.get(name.lstrip("/").lower())


def read_optional_zip_member(
    zf: zipfile.ZipFile,
    zip_names_lower: dict[str, str],
    name: str,
    *,
    max_bytes: int = 10 * 1024 * 1024,
) -> bytes | None:
    """Read an optional ZIP member (case-insensitive) with a streaming byte cap."""
    actual = find_zip_member(zip_names_lower, name)
    if actual is None:
        return None
    return safe_read_zip_member(zf, actual, max_bytes=max_bytes)


def safe_zip_target(target: str, base_dir: str) -> str | None:
    """Resolve an internal OOXML relationship target safely relative to base_dir."""
    if not target or "\\" in target:
        return None
    clean_base = base_dir.lstrip("/")
    raw = target.lstrip("/") if target.startswith("/") else posixpath.join(clean_base, target)
    norm = posixpath.normpath(raw)
    if norm in ("", ".") or norm.startswith("/") or ".." in norm.split("/"):
        return None
    return norm


def resolve_ooxml_target(base_part: str, target: str) -> str | None:
    """Resolve an internal OOXML relationship target relative to a source part path."""
    base_dir = posixpath.dirname(base_part.lstrip("/"))
    return safe_zip_target(target, base_dir)


def lookup_zip_target(
    zip_names: set[str],
    zip_names_lower: dict[str, str],
    target: str,
    *,
    base_part: str | None = None,
    base_dir: str | None = None,
) -> str | None:
    """Find the actual ZIP member name for an OOXML relationship target."""
    if base_part is not None and base_dir is not None:
        raise ValueError("Specify at most one of base_part or base_dir.")
    resolved_base_dir = (
        posixpath.dirname(base_part.lstrip("/"))
        if base_part is not None
        else (base_dir or "")
    )
    candidates = [target]
    decoded = unquote(target)
    if decoded != target:
        candidates.append(decoded)
    for cand in candidates:
        zip_path = safe_zip_target(cand, resolved_base_dir)
        if not zip_path:
            continue
        if zip_path in zip_names:
            return zip_path
        actual = zip_names_lower.get(zip_path.lower())
        if actual is not None:
            return actual
    return None


def parse_rels_xml(rels_xml: bytes | None) -> dict[str, tuple[str, str, str]]:
    """Parse OOXML .rels XML bytes into {rId: (target, target_mode, rel_type)}."""
    if not rels_xml:
        return {}
    root = safe_xml_frombytes(rels_xml)
    rels: dict[str, tuple[str, str, str]] = {}
    for rel in root:
        if xml_local_name(rel.tag) != "Relationship":
            continue
        rid = rel.get("Id")
        target = rel.get("Target")
        if rid and target:
            rels[rid] = (target, rel.get("TargetMode", "Internal"), rel.get("Type", ""))
    return rels


def parse_part_rels(
    zf: zipfile.ZipFile,
    zip_names_lower: dict[str, str],
    part_or_rels_path: str,
) -> dict[str, tuple[str, str, str]]:
    """Parse relationships for either a part path or an explicit .rels member path."""
    clean = part_or_rels_path.lstrip("/")
    if clean.lower().endswith(".rels"):
        rels_path = clean
    else:
        rels_path = posixpath.join(
            posixpath.dirname(clean),
            "_rels",
            f"{posixpath.basename(clean)}.rels",
        )
    try:
        raw = read_optional_zip_member(zf, zip_names_lower, rels_path, max_bytes=2 * 1024 * 1024)
    except DocumentCorruptError:
        return {}
    if raw is None:
        return {}
    try:
        return parse_rels_xml(raw)
    except DocumentCorruptError:
        return {}


def parse_core_metadata_bytes(core_xml: bytes | None) -> dict[str, Any]:
    """Extract Dublin Core metadata (title, author, subject) from docProps/core.xml bytes."""
    if not core_xml:
        return {}
    try:
        root = safe_xml_frombytes(core_xml)
    except DocumentCorruptError:
        return {}
    meta: dict[str, Any] = {}
    for key in ("title", "creator", "subject"):
        el = root.find(f"dc:{key}", _DC_NS)
        if el is not None and el.text and el.text.strip():
            meta["author" if key == "creator" else key] = el.text.strip()
    return meta


def parse_core_metadata(zf: zipfile.ZipFile, zip_names_lower: dict[str, str]) -> dict[str, Any]:
    """Read and parse docProps/core.xml metadata from an OOXML ZIP archive."""
    try:
        raw = read_optional_zip_member(
            zf, zip_names_lower, "docProps/core.xml", max_bytes=2 * 1024 * 1024
        )
    except DocumentCorruptError:
        return {}
    return parse_core_metadata_bytes(raw)
