"""Pure safe-lxml DOCX extractor with style resolution, numbering, tables, OMML, and images."""

from __future__ import annotations

import asyncio
import posixpath
import re
import zipfile
from dataclasses import dataclass, field
from typing import Any, Literal

from lxml import etree

from .headings import heading_level, section_number, split_glued_heading
from .numbering import Numbering, list_bullet
from .omml import render_omml
from .security import open_safe_zip, safe_read_zip_member, safe_xml_frombytes, validate_image_bytes
from .symbols import decode_symbol_code
from .tables import TableCell, render_table
from .types import (
    DocumentCorruptError,
    EmptyDocumentError,
    ExtractedImage,
    PageContent,
    ParsedDocument,
    ParseLimits,
    ParseWarning,
    truncate_markdown,
)

_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"
_V = "urn:schemas-microsoft-com:vml"
_MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
_DC = "http://purl.org/dc/elements/1.1/"
_NS = {"w": _W, "r": _R, "a": _A, "wp": _WP, "pic": _PIC, "v": _V, "mc": _MC, "dc": _DC}

_MONO_FONT = re.compile(
    r"consolas|courier|menlo|monaco|mono|fira\s*code|jetbrains|source\s*code|inconsolata|lucida\s*console",
    re.IGNORECASE,
)
_HEADING_STYLE_NAME = re.compile(r"^(?:heading|заголовок)\s*([1-9])$", re.IGNORECASE)
_SAFE_URL_SCHEMES = ("http://", "https://", "mailto:")
_OFF_VALUES = frozenset(("0", "false", "none", "off"))
_SKIP_TAGS = frozenset(("del", "Fallback", "moveFrom"))
_INLINE_CONTAINERS = frozenset(("ins", "fldSimple", "smartTag", "customXml", "moveTo"))
_MAX_STYLE_DEPTH = 20
_MAX_TABLE_SPAN = 64


def _wq(name: str) -> str:
    return f"{{{_W}}}{name}"


def _rq(name: str) -> str:
    return f"{{{_R}}}{name}"


def _safe_int(raw: str | None, default: int) -> int:
    if raw is None:
        return default
    try:
        return int(raw.strip())
    except (ValueError, TypeError):
        return default


def _toggle_state(el: etree._Element | None) -> bool | None:
    if el is None:
        return None
    val = el.get(_wq("val"))
    return val is None or val.lower() not in _OFF_VALUES


def _local(tag: Any) -> str:
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _find_zip_member(zip_names_lower: dict[str, str], name: str) -> str | None:
    return zip_names_lower.get(name.lower())


def _read_optional_zip_member(
    zf: zipfile.ZipFile,
    zip_names_lower: dict[str, str],
    name: str,
    max_bytes: int = 10_000_000,
) -> bytes | None:
    actual = _find_zip_member(zip_names_lower, name)
    if actual is None:
        return None
    return safe_read_zip_member(zf, actual, max_bytes=max_bytes)


def _parse_rels(rels_xml: bytes | None) -> dict[str, tuple[str, str]]:
    """Return mapping rId -> (target, target_mode)."""
    if not rels_xml:
        return {}
    root = safe_xml_frombytes(rels_xml)
    rels: dict[str, tuple[str, str]] = {}
    for rel in root:
        if _local(rel.tag) != "Relationship":
            continue
        rid = rel.get("Id")
        target = rel.get("Target")
        if rid and target:
            rels[rid] = (target, rel.get("TargetMode", "Internal"))
    return rels


def _safe_internal_target(target: str) -> str | None:
    """Resolve an OOXML internal relationship target safely inside the archive."""
    if not target or "\\" in target:
        return None
    raw = target.lstrip("/") if target.startswith("/") else posixpath.join("word", target)
    norm = posixpath.normpath(raw)
    if norm.startswith("..") or norm.startswith("/") or "/../" in norm:
        return None
    return norm


def _parse_core_metadata(core_xml: bytes | None) -> dict[str, Any]:
    if not core_xml:
        return {}
    try:
        root = safe_xml_frombytes(core_xml)
    except DocumentCorruptError:
        return {}
    meta: dict[str, Any] = {}
    for key in ("title", "creator", "subject"):
        el = root.find(f"dc:{key}", _NS)
        if el is not None and el.text and el.text.strip():
            meta["author" if key == "creator" else key] = el.text.strip()
    return meta


@dataclass(frozen=True)
class _RunStyle:
    bold: bool = False
    italic: bool = False
    mono: bool = False
    vert: str | None = None


@dataclass(frozen=True)
class _RprOverrides:
    bold: bool | None = None
    italic: bool | None = None
    mono: bool | None = None
    vert: str | None = None


@dataclass(frozen=True)
class _StyleEntry:
    style_type: str
    outline: int | None
    name: str | None
    based_on: str | None
    rpr: _RprOverrides


def _parse_rpr_overrides(rpr: etree._Element | None) -> _RprOverrides:
    if rpr is None:
        return _RprOverrides()
    bold = _toggle_state(rpr.find("w:b", _NS))
    italic = _toggle_state(rpr.find("w:i", _NS))
    rfonts = rpr.find("w:rFonts", _NS)
    mono: bool | None = None
    if rfonts is not None:
        font_name = rfonts.get(_wq("ascii")) or rfonts.get(_wq("hAnsi")) or ""
        if font_name:
            mono = bool(_MONO_FONT.search(font_name))
    vert_el = rpr.find("w:vertAlign", _NS)
    vert = vert_el.get(_wq("val")) if vert_el is not None else None
    if vert not in ("superscript", "subscript"):
        vert = None
    return _RprOverrides(bold=bold, italic=italic, mono=mono, vert=vert)


def _apply_overrides(base: _RunStyle, ov: _RprOverrides) -> _RunStyle:
    return _RunStyle(
        bold=base.bold if ov.bold is None else ov.bold,
        italic=base.italic if ov.italic is None else ov.italic,
        mono=base.mono if ov.mono is None else ov.mono,
        vert=base.vert if ov.vert is None else ov.vert,
    )


class _StyleIndex:
    """Resolve heading levels and inherited rPr formatting along w:basedOn chains."""

    def __init__(self, styles_xml: bytes | None) -> None:
        self._styles: dict[str, _StyleEntry] = {}
        if not styles_xml:
            return
        root = safe_xml_frombytes(styles_xml)
        for style in root.findall("w:style", _NS):
            style_type = style.get(_wq("type")) or ""
            if style_type not in ("paragraph", "character"):
                continue
            sid = style.get(_wq("styleId"))
            if not sid:
                continue
            outline_el = style.find("w:pPr/w:outlineLvl", _NS)
            outline_val: int | None = None
            if outline_el is not None:
                parsed = _safe_int(outline_el.get(_wq("val")), 9)
                if 0 <= parsed <= 8:
                    outline_val = parsed
            name_el = style.find("w:name", _NS)
            based_el = style.find("w:basedOn", _NS)
            self._styles[sid] = _StyleEntry(
                style_type=style_type,
                outline=outline_val,
                name=name_el.get(_wq("val")) if name_el is not None else None,
                based_on=based_el.get(_wq("val")) if based_el is not None else None,
                rpr=_parse_rpr_overrides(style.find("w:rPr", _NS)),
            )

    def _chain(self, style_id: str | None, *, allowed_type: str) -> list[_StyleEntry]:
        """Return style inheritance chain ordered root -> leaf."""
        chain: list[_StyleEntry] = []
        current = style_id
        seen: set[str] = set()
        for _ in range(_MAX_STYLE_DEPTH):
            if not current or current in seen:
                break
            entry = self._styles.get(current)
            if entry is None or entry.style_type != allowed_type:
                break
            seen.add(current)
            chain.append(entry)
            current = entry.based_on
        chain.reverse()
        return chain

    def heading_level(self, style_id: str | None) -> int | None:
        for entry in reversed(self._chain(style_id, allowed_type="paragraph")):
            if entry.outline is not None:
                return min(entry.outline + 1, 6)
            if entry.name:
                cleaned = entry.name.strip()
                m = _HEADING_STYLE_NAME.match(cleaned)
                if m:
                    return min(int(m.group(1)), 6)
                low = cleaned.lower()
                if low in ("title", "заголовок документа"):
                    return 1
                if low in ("subtitle", "подзаголовок"):
                    return 2
        return None

    def resolve_run_style(
        self, para_style_id: str | None, run_rpr: etree._Element | None
    ) -> _RunStyle:
        style = _RunStyle()
        for entry in self._chain(para_style_id, allowed_type="paragraph"):
            style = _apply_overrides(style, entry.rpr)
        if run_rpr is not None:
            rstyle = run_rpr.find("w:rStyle", _NS)
            if rstyle is not None:
                for entry in self._chain(rstyle.get(_wq("val")), allowed_type="character"):
                    style = _apply_overrides(style, entry.rpr)
            style = _apply_overrides(style, _parse_rpr_overrides(run_rpr))
        return style


@dataclass(frozen=True)
class _TextSpan:
    text: str
    style: _RunStyle


@dataclass(frozen=True)
class _RawMd:
    md: str
    plain: str
    bold: bool


@dataclass(frozen=True)
class _PageBreak:
    pass


_Segment = _TextSpan | _RawMd | _PageBreak


@dataclass(frozen=True)
class _OutBlock:
    text: str
    kind: Literal["block", "list", "code"] = "block"


def _sanitize_alt(alt: str, fallback: str) -> str:
    cleaned = re.sub(r"[\r\n]+", " ", alt).replace("[", "(").replace("]", ")").strip()
    return cleaned or fallback


def _wrap_inline_code(code: str) -> str:
    """Wrap inline code using a backtick fence wider than any literal backtick run inside."""
    longest = max((len(m.group(0)) for m in re.finditer(r"`+", code)), default=0)
    fence = "`" * (longest + 1)
    pad = " " if (code.startswith("`") or code.endswith("`")) else ""
    return f"{fence}{pad}{code}{pad}{fence}"


_LIST_LINE_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")


def _is_list_block(text: str) -> bool:
    non_empty = [line for line in text.split("\n") if line.strip()]
    return bool(non_empty) and all(_LIST_LINE_RE.match(line) for line in non_empty)


def _format_inner_span(text: str, style: _RunStyle) -> str:
    if not text or not text.strip():
        return text
    if style.mono:
        lead_len = len(text) - len(text.lstrip(" \t"))
        trail_len = len(text) - len(text.rstrip(" \t"))
        lead = text[:lead_len]
        trail = text[len(text) - trail_len :] if trail_len else ""
        core = text[lead_len : len(text) - trail_len if trail_len else len(text)]
        return f"{lead}{_wrap_inline_code(core)}{trail}"
    if style.vert == "superscript":
        return f"<sup>{text}</sup>"
    if style.vert == "subscript":
        return f"<sub>{text}</sub>"
    return text


def _wrap_outer_style(core: str, bold: bool, italic: bool, *, use_html: bool) -> str:
    if use_html:
        if bold and italic:
            return f"<b><i>{core}</i></b>"
        if bold:
            return f"<b>{core}</b>"
        return f"<i>{core}</i>"
    if bold and italic:
        return f"***{core}***"
    if bold:
        return f"**{core}**"
    return f"*{core}*"


def _split_segments_into_lines(segments: list[_Segment]) -> list[list[_Segment]]:
    """Split text spans on literal newlines so bold/italic delimiters never cross line breaks."""
    lines: list[list[_Segment]] = [[]]
    for seg in segments:
        if isinstance(seg, _TextSpan) and "\n" in seg.text:
            parts = seg.text.split("\n")
            for idx, part in enumerate(parts):
                if part:
                    lines[-1].append(_TextSpan(part, seg.style))
                if idx < len(parts) - 1:
                    lines.append([])
        else:
            lines[-1].append(seg)
    return lines


def _render_line_segments(segments: list[_Segment]) -> str:
    """Group adjacent non-mono spans by outer (bold, italic), avoiding **** collisions."""
    # Each entry: (lead, core, trail, bold, italic, styled)
    # styled=False entries hold raw/mono/unwrapped content in core.
    chunks: list[tuple[str, str, str, bool, bool, bool]] = []
    i = 0
    n = len(segments)
    while i < n:
        seg = segments[i]
        if isinstance(seg, _RawMd):
            chunks.append(("", seg.md, "", False, False, False))
            i += 1
            continue
        if not isinstance(seg, _TextSpan):
            i += 1
            continue
        if seg.style.mono:
            chunks.append(("", _format_inner_span(seg.text, seg.style), "", False, False, False))
            i += 1
            continue

        bold, italic = seg.style.bold, seg.style.italic
        group_inner: list[str] = []
        raw_chars: list[str] = []
        while i < n:
            cur = segments[i]
            if (
                not isinstance(cur, _TextSpan)
                or cur.style.mono
                or cur.style.bold != bold
                or cur.style.italic != italic
            ):
                break
            group_inner.append(_format_inner_span(cur.text, cur.style))
            raw_chars.append(cur.text)
            i += 1

        joined = "".join(group_inner)
        raw_joined = "".join(raw_chars)
        if not joined:
            continue
        if not joined.strip():
            chunks.append(("", joined, "", False, False, False))
            continue

        lead_len = len(joined) - len(joined.lstrip(" \t"))
        trail_len = len(joined) - len(joined.rstrip(" \t"))
        lead = joined[:lead_len]
        trail = joined[len(joined) - trail_len :] if trail_len else ""
        core = joined[lead_len : len(joined) - trail_len if trail_len else len(joined)]
        is_styled = (bold or italic) and any(c.isalnum() for c in raw_joined)
        chunks.append((lead, core, trail, bold, italic, is_styled))

    use_html = [False] * len(chunks)
    for idx in range(len(chunks) - 1):
        _, _, trail_a, _, _, styled_a = chunks[idx]
        lead_b, _, _, _, _, styled_b = chunks[idx + 1]
        if styled_a and styled_b and not trail_a and not lead_b:
            use_html[idx] = True
            use_html[idx + 1] = True

    parts: list[str] = []
    for idx, (lead, core, trail, bold, italic, is_styled) in enumerate(chunks):
        if is_styled:
            core = _wrap_outer_style(core, bold, italic, use_html=use_html[idx])
        parts.append(f"{lead}{core}{trail}")
    return "".join(parts)


def _coalesce_spans(segments: list[_Segment]) -> list[_Segment]:
    """Merge adjacent text spans with identical styling before emitting Markdown delimiters."""
    merged: list[_Segment] = []
    for seg in segments:
        if isinstance(seg, _TextSpan) and merged and isinstance(merged[-1], _TextSpan):
            prev = merged[-1]
            if prev.style == seg.style:
                merged[-1] = _TextSpan(prev.text + seg.text, prev.style)
                continue
        merged.append(seg)
    return merged


def _render_segments(
    segments: list[_Segment],
) -> tuple[str, str, bool, bool, bool, str]:
    """Return (md_text, plain_text, whole_bold, has_block_math, is_mono, code_text)."""
    coalesced = _coalesce_spans(segments)
    plain_parts: list[str] = []
    any_text = False
    all_bold = True
    any_text_span = False
    all_mono = True
    has_raw = False
    has_block_math = False

    for seg in coalesced:
        if isinstance(seg, _TextSpan):
            plain_parts.append(seg.text)
            if seg.text.strip():
                any_text = True
                any_text_span = True
                if not seg.style.bold:
                    all_bold = False
                if not seg.style.mono:
                    all_mono = False
        elif isinstance(seg, _RawMd):
            has_raw = True
            if seg.plain:
                plain_parts.append(seg.plain)
            if seg.md.startswith("$$"):
                has_block_math = True
            if seg.plain.strip():
                any_text = True
                if not seg.bold:
                    all_bold = False

    raw_plain = "".join(plain_parts)
    is_mono = any_text_span and all_mono and not has_raw
    code_text = raw_plain.expandtabs(4).rstrip(" \t\r\n") if is_mono else ""

    rendered_lines = [_render_line_segments(ln) for ln in _split_segments_into_lines(coalesced)]
    md_text = re.sub(r"[ \t]{2,}", " ", "\n".join(rendered_lines)).strip()
    plain_text = re.sub(r"[ \t]{2,}", " ", raw_plain).strip()
    return md_text, plain_text, (any_text and all_bold), has_block_math, is_mono, code_text


def _split_on_page_breaks(segments: list[_Segment]) -> list[list[_Segment]]:
    chunks: list[list[_Segment]] = [[]]
    for seg in segments:
        if isinstance(seg, _PageBreak):
            chunks.append([])
        else:
            chunks[-1].append(seg)
    return chunks


@dataclass
class _DocxContext:
    zf: zipfile.ZipFile
    zip_names: set[str]
    rels: dict[str, tuple[str, str]]
    styles: _StyleIndex
    numbering: Numbering
    limits: ParseLimits
    images: list[ExtractedImage] = field(default_factory=list)
    image_by_target: dict[str, str] = field(default_factory=dict)
    warnings: list[ParseWarning] = field(default_factory=list)
    image_limit_warned: bool = False
    known_sections: set[str] = field(default_factory=set)
    seen_txbx: set[int] = field(default_factory=set)

    def resolve_and_extract_image(self, rid: str, alt_hint: str) -> str | None:
        rel = self.rels.get(rid)
        if rel is None:
            return None
        target, mode = rel
        if mode.lower() == "external":
            return None
        zip_path = _safe_internal_target(target)
        if not zip_path or zip_path not in self.zip_names:
            return None

        if zip_path in self.image_by_target:
            img_id = self.image_by_target[zip_path]
            alt = _sanitize_alt(alt_hint, f"Изображение {img_id.removeprefix('img-')}")
            return f"![{alt}](doc-image://{img_id})"

        if len(self.images) >= self.limits.max_images:
            if not self.image_limit_warned:
                self.image_limit_warned = True
                self.warnings.append(
                    ParseWarning(
                        code="images_limit_reached",
                        message=(
                            f"Embedded image limit ({self.limits.max_images}) reached; "
                            "extra images were skipped."
                        ),
                    )
                )
            return None

        if self.zf.getinfo(zip_path).file_size > self.limits.max_image_bytes:
            return None
        try:
            raw = safe_read_zip_member(self.zf, zip_path, max_bytes=self.limits.max_image_bytes)
        except Exception:
            return None

        validated = validate_image_bytes(raw, self.limits.max_image_bytes)
        if validated is None:
            return None
        mime_type, ext, width, height = validated

        idx = len(self.images) + 1
        img_id = f"img-{idx}"
        alt = _sanitize_alt(alt_hint, f"Изображение {idx}")
        self.images.append(
            ExtractedImage(
                id=img_id,
                filename=f"image-{idx}{ext}",
                mime_type=mime_type,
                data=raw,
                width=width,
                height=height,
                page=None,
                alt=alt,
            )
        )
        self.image_by_target[zip_path] = img_id
        return f"![{alt}](doc-image://{img_id})"


def _iter_effective_children(node: etree._Element) -> list[etree._Element]:
    """Flatten mc:AlternateContent/mc:Choice and w:sdt/w:sdtContent while skipping Fallback/w:del."""
    out: list[etree._Element] = []
    for child in node:
        tag = _local(child.tag)
        if tag in _SKIP_TAGS:
            continue
        if tag == "AlternateContent":
            choice = child.find("mc:Choice", _NS)
            if choice is not None:
                out.extend(_iter_effective_children(choice))
            continue
        if tag == "sdt":
            content = child.find("w:sdtContent", _NS)
            if content is not None:
                out.extend(_iter_effective_children(content))
            continue
        out.append(child)
    return out


def _find_txbx_contents(node: etree._Element, ctx: _DocxContext) -> list[etree._Element]:
    """Find w:txbxContent descendants without traversing mc:Fallback or w:del branches."""
    found: list[etree._Element] = []
    for child in _iter_effective_children(node):
        if _local(child.tag) == "txbxContent":
            key = id(child)
            if key not in ctx.seen_txbx:
                ctx.seen_txbx.add(key)
                found.append(child)
            continue
        found.extend(_find_txbx_contents(child, ctx))
    return found


def _extract_drawing_images(drawing: etree._Element, ctx: _DocxContext) -> list[str]:
    emitted: list[str] = []
    doc_pr = drawing.find(".//wp:docPr", _NS)
    alt_hint = (doc_pr.get("descr") or doc_pr.get("name") or "").strip() if doc_pr is not None else ""
    for blip in drawing.findall(".//a:blip", _NS):
        rid = blip.get(_rq("embed"))
        if rid and (md_img := ctx.resolve_and_extract_image(rid, alt_hint)):
            emitted.append(md_img)
    return emitted


def _extract_pict_images(pict: etree._Element, ctx: _DocxContext) -> list[str]:
    emitted: list[str] = []
    for img_data in pict.findall(".//v:imagedata", _NS):
        rid = img_data.get(_rq("id"))
        if rid:
            alt_hint = (img_data.get("title") or "").strip()
            if (md_img := ctx.resolve_and_extract_image(rid, alt_hint)):
                emitted.append(md_img)
    return emitted


def _extract_run_segments(
    run: etree._Element,
    para_style_id: str | None,
    ctx: _DocxContext,
    txbx_nodes: list[etree._Element],
) -> list[_Segment]:
    style = ctx.styles.resolve_run_style(para_style_id, run.find("w:rPr", _NS))
    segments: list[_Segment] = []
    buf: list[str] = []

    def flush_text() -> None:
        if buf:
            segments.append(_TextSpan("".join(buf), style))
            buf.clear()

    for child in run:
        ctag = _local(child.tag)
        if ctag == "t":
            buf.append(child.text or "")
        elif ctag == "tab":
            buf.append("\t")
        elif ctag == "br":
            if child.get(_wq("type")) == "page":
                flush_text()
                segments.append(_PageBreak())
            else:
                buf.append("\n")
        elif ctag == "cr":
            buf.append("\n")
        elif ctag == "noBreakHyphen":
            buf.append("-")
        elif ctag == "sym":
            font_name = child.get(_wq("font")) or ""
            hex_char = child.get(_wq("char")) or ""
            if hex_char:
                buf.append(decode_symbol_code(hex_char, font_name))
        elif ctag in ("drawing", "pict"):
            flush_text()
            imgs = (
                _extract_drawing_images(child, ctx)
                if ctag == "drawing"
                else _extract_pict_images(child, ctx)
            )
            for md_img in imgs:
                segments.append(_RawMd(md_img, "", False))
            txbx_nodes.extend(_find_txbx_contents(child, ctx))
    flush_text()
    return segments


def _collect_inline_segments(
    node: etree._Element,
    para_style_id: str | None,
    ctx: _DocxContext,
    txbx_nodes: list[etree._Element],
) -> list[_Segment]:
    segments: list[_Segment] = []
    for child in _iter_effective_children(node):
        tag = _local(child.tag)
        if tag == "r":
            segments.extend(_extract_run_segments(child, para_style_id, ctx, txbx_nodes))
        elif tag == "hyperlink":
            sub = _collect_inline_segments(child, para_style_id, ctx, txbx_nodes)
            rid = child.get(_rq("id"))
            url: str | None = None
            if rid and rid in ctx.rels:
                target, mode = ctx.rels[rid]
                if mode.lower() == "external" and target.strip().lower().startswith(_SAFE_URL_SCHEMES):
                    url = target.strip()
            h_md, h_plain, h_bold, _, _, _ = _render_segments(sub)
            if url and h_plain:
                segments.append(_RawMd(f"[{h_plain}]({url})", h_plain, h_bold))
            else:
                segments.extend(sub)
        elif tag in _INLINE_CONTAINERS:
            segments.extend(_collect_inline_segments(child, para_style_id, ctx, txbx_nodes))
        elif tag == "oMathPara":
            if (latex := render_omml(child)):
                segments.append(_RawMd(f"$${latex}$$", latex, False))
        elif tag == "oMath":
            if (latex := render_omml(child)):
                segments.append(_RawMd(f"${latex}$", latex, False))
    return segments


def _paragraph_style_id(p: etree._Element) -> str | None:
    pstyle = p.find("w:pPr/w:pStyle", _NS)
    return pstyle.get(_wq("val")) if pstyle is not None else None


def _paragraph_heading_level(p: etree._Element, para_style_id: str | None, ctx: _DocxContext) -> int | None:
    outline_el = p.find("w:pPr/w:outlineLvl", _NS)
    if outline_el is not None:
        val = _safe_int(outline_el.get(_wq("val")), 9)
        if 0 <= val <= 8:
            return min(val + 1, 6)
    return ctx.styles.heading_level(para_style_id)


def _process_paragraph(p: etree._Element, ctx: _DocxContext) -> list[_OutBlock]:
    para_style_id = _paragraph_style_id(p)
    txbx_nodes: list[etree._Element] = []
    segments = _collect_inline_segments(p, para_style_id, ctx, txbx_nodes)
    chunks = _split_on_page_breaks(segments)
    style_level = _paragraph_heading_level(p, para_style_id, ctx)

    blocks: list[_OutBlock] = []
    marker: str | None = None
    ilvl = 0
    marker_resolved = False

    for chunk in chunks:
        md_text, plain_text, whole_bold, has_block_math, is_mono, code_text = _render_segments(chunk)
        if not md_text and not code_text:
            continue

        # Resolve numbering only once we know the paragraph actually has visible content.
        if not marker_resolved:
            marker, ilvl = ctx.numbering.marker_with_level(p)
            marker_resolved = True

        if style_level is not None and plain_text:
            clean_heading = re.sub(r"\s+", " ", plain_text).strip()
            if marker:
                clean_heading = f"{marker} {clean_heading}"
            if sec := section_number(clean_heading):
                ctx.known_sections.add(sec)
            blocks.append(_OutBlock(f"{'#' * style_level} {clean_heading}"))
            continue

        if marker is not None:
            indent = "  " * min(ilvl, 6)
            blocks.append(_OutBlock(f"{indent}{list_bullet(marker)} {md_text}", kind="list"))
            continue

        if is_mono and code_text.strip():
            blocks.append(_OutBlock(code_text, kind="code"))
            continue

        if not has_block_math and plain_text and not md_text.startswith("!["):
            glued = split_glued_heading(plain_text, known=ctx.known_sections)
            if glued is not None:
                lvl, heading_txt, body_txt = glued
                if sec := section_number(heading_txt):
                    ctx.known_sections.add(sec)
                blocks.append(_OutBlock(f"{'#' * lvl} {heading_txt}"))
                blocks.append(_OutBlock(body_txt))
                continue

            detected = heading_level(
                plain_text, bold=whole_bold, in_list=False, known=ctx.known_sections
            )
            if detected is not None:
                if sec := section_number(plain_text):
                    ctx.known_sections.add(sec)
                blocks.append(_OutBlock(f"{'#' * detected} {plain_text}"))
                continue

        blocks.append(_OutBlock(md_text))

    for txbx in txbx_nodes:
        _walk_body(txbx, ctx, blocks)
    return blocks


def _flatten_nested_table(tbl: etree._Element, ctx: _DocxContext) -> list[str]:
    lines: list[str] = []
    for child in _iter_effective_children(tbl):
        if _local(child.tag) != "tr":
            continue
        row_texts: list[str] = []
        for tc in _iter_effective_children(child):
            if _local(tc.tag) != "tc":
                continue
            cell_parts: list[str] = []
            for item in _iter_effective_children(tc):
                itag = _local(item.tag)
                if itag == "p":
                    segs = _collect_inline_segments(item, _paragraph_style_id(item), ctx, [])
                    md_t, _, _, _, _, _ = _render_segments(segs)
                    if md_t:
                        cell_parts.append(md_t)
                elif itag == "tbl":
                    cell_parts.extend(_flatten_nested_table(item, ctx))
            if (joined := " ".join(cell_parts).strip()):
                row_texts.append(joined)
        if row_texts:
            lines.append("; ".join(dict.fromkeys(row_texts)))
    return lines


def _extract_cell_content(tc: etree._Element, ctx: _DocxContext) -> tuple[tuple[str, ...], bool]:
    lines: list[str] = []
    all_bold = True
    any_text = False
    for child in _iter_effective_children(tc):
        tag = _local(child.tag)
        if tag == "p":
            segs = _collect_inline_segments(child, _paragraph_style_id(child), ctx, [])
            md_text, plain_text, p_bold, _, _, _ = _render_segments(segs)
            if not md_text:
                continue
            marker, _ = ctx.numbering.marker_with_level(child)
            if marker is not None:
                md_text = f"{list_bullet(marker)} {md_text}"
            lines.append(md_text)
            if plain_text:
                any_text = True
                if not p_bold:
                    all_bold = False
        elif tag == "tbl":
            lines.extend(_flatten_nested_table(child, ctx))
    return tuple(lines), (any_text and all_bold)


def _process_table(tbl: etree._Element, ctx: _DocxContext) -> list[_OutBlock]:
    grid: list[list[TableCell]] = []
    row_elements = [c for c in _iter_effective_children(tbl) if _local(c.tag) == "tr"]

    for r_idx, tr in enumerate(row_elements):
        row_cells: list[TableCell] = []
        trpr = tr.find("w:trPr", _NS)
        gb_el = trpr.find("w:gridBefore", _NS) if trpr is not None else None
        grid_before = min(max(_safe_int(gb_el.get(_wq("val")) if gb_el is not None else None, 0), 0), _MAX_TABLE_SPAN)
        for _ in range(grid_before):
            row_cells.append(TableCell((), False, (r_idx, len(row_cells)), False, False))

        for tc in _iter_effective_children(tr):
            if _local(tc.tag) != "tc":
                continue
            tcpr = tc.find("w:tcPr", _NS)
            span_el = tcpr.find("w:gridSpan", _NS) if tcpr is not None else None
            col_span = min(max(_safe_int(span_el.get(_wq("val")) if span_el is not None else None, 1), 1), _MAX_TABLE_SPAN)
            vmerge_el = tcpr.find("w:vMerge", _NS) if tcpr is not None else None
            vmerge_val = (vmerge_el.get(_wq("val")) or "continue").lower() if vmerge_el is not None else None

            start_col = len(row_cells)
            if vmerge_val == "continue" and r_idx > 0 and start_col < len(grid[r_idx - 1]):
                above = grid[r_idx - 1][start_col]
                for offset in range(col_span):
                    row_cells.append(
                        TableCell(above.lines, above.bold, above.origin, offset > 0, True)
                    )
            else:
                lines, bold = _extract_cell_content(tc, ctx)
                origin = (r_idx, start_col)
                for offset in range(col_span):
                    row_cells.append(TableCell(lines, bold, origin, offset > 0, False))
        grid.append(row_cells)

    return [
        _OutBlock(part, kind="list" if _is_list_block(part) else "block")
        for part in render_table(grid, bordered=True)
    ]


def _walk_body(container: etree._Element, ctx: _DocxContext, blocks: list[_OutBlock]) -> None:
    for child in _iter_effective_children(container):
        tag = _local(child.tag)
        if tag == "p":
            blocks.extend(_process_paragraph(child, ctx))
        elif tag == "tbl":
            blocks.extend(_process_table(child, ctx))


def _format_code_fence(lines: list[str]) -> str:
    joined = "\n".join(lines)
    longest = max((len(m.group(0)) for m in re.finditer(r"`+", joined)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}\n{joined}\n{fence}"


def _join_blocks(blocks: list[_OutBlock]) -> str:
    """Join blocks using tight newlines for lists and fenced blocks for consecutive monospace lines."""
    out: list[str] = []
    list_buf: list[str] = []
    code_buf: list[str] = []

    def flush() -> None:
        if list_buf:
            out.append("\n".join(list_buf))
            list_buf.clear()
        if code_buf:
            out.append(_format_code_fence(code_buf))
            code_buf.clear()

    for blk in blocks:
        if not blk.text.strip():
            continue
        is_list_like = blk.kind == "list" or (
            blk.kind == "block" and _is_list_block(blk.text)
        )
        if is_list_like:
            if code_buf:
                flush()
            list_buf.append(blk.text)
        elif blk.kind == "code":
            if list_buf:
                flush()
            code_buf.append(blk.text)
        else:
            flush()
            out.append(blk.text)
    flush()
    return "\n\n".join(out)


def parse_docx_sync(data: bytes, *, limits: ParseLimits) -> ParsedDocument:
    with open_safe_zip(data) as zf:
        zip_names = set(zf.namelist())
        zip_names_lower = {name.lower(): name for name in zip_names}
        doc_member = _find_zip_member(zip_names_lower, "word/document.xml")
        if doc_member is None:
            raise DocumentCorruptError("DOCX archive is missing word/document.xml.")

        doc_root = safe_xml_frombytes(safe_read_zip_member(zf, doc_member))
        numbering_xml = _read_optional_zip_member(zf, zip_names_lower, "word/numbering.xml")
        styles_xml = _read_optional_zip_member(zf, zip_names_lower, "word/styles.xml")
        rels_xml = _read_optional_zip_member(zf, zip_names_lower, "word/_rels/document.xml.rels")
        core_xml = _read_optional_zip_member(
            zf, zip_names_lower, "docProps/core.xml", max_bytes=2 * 1024 * 1024
        )

        body = doc_root.find("w:body", _NS)
        if body is None:
            raise DocumentCorruptError("DOCX document.xml is missing w:body.")

        ctx = _DocxContext(
            zf=zf,
            zip_names=zip_names,
            rels=_parse_rels(rels_xml),
            styles=_StyleIndex(styles_xml),
            numbering=Numbering(numbering_xml, styles_xml),
            limits=limits,
        )
        blocks: list[_OutBlock] = []
        _walk_body(body, ctx, blocks)
        metadata = _parse_core_metadata(core_xml)
        metadata["image_count"] = len(ctx.images)

    raw_markdown = _join_blocks(blocks)
    if not raw_markdown.strip() and not ctx.images:
        raise EmptyDocumentError("DOCX document contains no readable text or images.")

    markdown = truncate_markdown(raw_markdown, limits, ctx.warnings)
    page = PageContent(page_number=1, markdown=markdown, status="ok")
    return ParsedDocument(
        format="docx",
        markdown=markdown,
        pages=(page,),
        page_count=1,
        char_count=len(markdown),
        warnings=tuple(ctx.warnings),
        images=tuple(ctx.images),
        metadata=metadata,
    )


class DocxExtractor:
    async def extract(
        self, data: bytes, *, filename: str, limits: ParseLimits
    ) -> ParsedDocument:
        return await asyncio.to_thread(parse_docx_sync, data, limits=limits)
