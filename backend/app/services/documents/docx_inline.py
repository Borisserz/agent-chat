"""DOCX inline parsing: styles index, AlternateContent flattening, runs, links, images, and OMML."""

from __future__ import annotations

import posixpath
import re
import zipfile
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import unquote

from lxml import etree

from .numbering import Numbering
from .omml import render_omml
from .security import safe_read_zip_member, safe_xml_frombytes, validate_image_bytes
from .symbols import decode_symbol_code
from .types import DocumentCorruptError, ExtractedImage, ParseLimits, ParseWarning
from .utils import MONO_FONT_RE, safe_int, xml_local_name

_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"
_V = "urn:schemas-microsoft-com:vml"
_MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
_DC = "http://purl.org/dc/elements/1.1/"
_NS = {"w": _W, "r": _R, "a": _A, "wp": _WP, "pic": _PIC, "v": _V, "mc": _MC, "dc": _DC}

_HEADING_STYLE_NAME = re.compile(r"^(?:heading|заголовок)\s*([1-9])$", re.IGNORECASE)
_SAFE_URL_SCHEMES = ("http://", "https://", "mailto:")
_OFF_VALUES = frozenset(("0", "false", "none", "off"))
_SKIP_TAGS = frozenset(("del", "Fallback", "moveFrom"))
_INLINE_CONTAINERS = frozenset(("ins", "fldSimple", "smartTag", "customXml", "moveTo"))
_MAX_STYLE_DEPTH = 20
_LIST_LINE_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")


def _wq(name: str) -> str:
    return f"{{{_W}}}{name}"


def _rq(name: str) -> str:
    return f"{{{_R}}}{name}"


def _toggle_state(el: etree._Element | None) -> bool | None:
    if el is None:
        return None
    val = el.get(_wq("val"))
    return val is None or val.lower() not in _OFF_VALUES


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
        if xml_local_name(rel.tag) != "Relationship":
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
            mono = bool(MONO_FONT_RE.search(font_name))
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

    def __init__(self, styles_xml: bytes | etree._Element | None) -> None:
        self._styles: dict[str, _StyleEntry] = {}
        if styles_xml is None:
            return
        root = (
            safe_xml_frombytes(styles_xml)
            if isinstance(styles_xml, (bytes, bytearray))
            else styles_xml
        )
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
                parsed = safe_int(outline_el.get(_wq("val")), 9)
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
    longest = max((len(m.group(0)) for m in re.finditer(r"`+", code)), default=0)
    fence = "`" * (longest + 1)
    pad = " " if (code.startswith("`") or code.endswith("`")) else ""
    return f"{fence}{pad}{code}{pad}{fence}"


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
    zip_names_lower: dict[str, str] = field(default_factory=dict)
    images: list[ExtractedImage] = field(default_factory=list)
    image_by_target: dict[str, str] = field(default_factory=dict)
    warnings: list[ParseWarning] = field(default_factory=list)
    image_limit_warned: bool = False
    known_sections: set[str] = field(default_factory=set)
    seen_txbx: set[int] = field(default_factory=set)

    def _lookup_zip_member(self, target: str) -> str | None:
        candidates = [target]
        decoded = unquote(target)
        if decoded != target:
            candidates.append(decoded)
        for cand in candidates:
            zip_path = _safe_internal_target(cand)
            if not zip_path:
                continue
            if zip_path in self.zip_names:
                return zip_path
            actual = self.zip_names_lower.get(zip_path.lower())
            if actual is not None:
                return actual
        return None

    def resolve_and_extract_image(self, rid: str, alt_hint: str) -> str | None:
        rel = self.rels.get(rid)
        if rel is None:
            return None
        target, mode = rel
        if mode.lower() == "external":
            return None
        zip_path = self._lookup_zip_member(target)
        if not zip_path:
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
        tag = xml_local_name(child.tag)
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
    found: list[etree._Element] = []
    for child in _iter_effective_children(node):
        if xml_local_name(child.tag) == "txbxContent":
            key = id(child)
            if key not in ctx.seen_txbx:
                ctx.seen_txbx.add(key)
                found.append(child)
            continue
        found.extend(_find_txbx_contents(child, ctx))
    return found


def _iter_effective_descendants(
    node: etree._Element, *, stop_at: str = "txbxContent"
) -> list[etree._Element]:
    found: list[etree._Element] = []
    for child in _iter_effective_children(node):
        if xml_local_name(child.tag) == stop_at:
            continue
        found.append(child)
        found.extend(_iter_effective_descendants(child, stop_at=stop_at))
    return found


def _extract_drawing_images(drawing: etree._Element, ctx: _DocxContext) -> list[str]:
    emitted: list[str] = []
    descendants = _iter_effective_descendants(drawing)
    doc_pr = next((el for el in descendants if xml_local_name(el.tag) == "docPr"), None)
    alt_hint = (doc_pr.get("descr") or doc_pr.get("name") or "").strip() if doc_pr is not None else ""
    for el in descendants:
        if xml_local_name(el.tag) == "blip":
            rid = el.get(_rq("embed"))
            if rid and (md_img := ctx.resolve_and_extract_image(rid, alt_hint)):
                emitted.append(md_img)
    return emitted


def _extract_pict_images(pict: etree._Element, ctx: _DocxContext) -> list[str]:
    emitted: list[str] = []
    for el in _iter_effective_descendants(pict):
        if xml_local_name(el.tag) == "imagedata":
            rid = el.get(_rq("id"))
            if rid:
                alt_hint = (el.get("title") or "").strip()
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

    for child in _iter_effective_children(run):
        ctag = xml_local_name(child.tag)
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
        tag = xml_local_name(child.tag)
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
            _, h_plain, h_bold, _, _, _ = _render_segments(sub)
            if url and h_plain:
                safe_label = h_plain.replace("]", r"\]")
                safe_url = url.replace("(", "%28").replace(")", "%29")
                segments.append(_RawMd(f"[{safe_label}]({safe_url})", h_plain, h_bold))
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


def _paragraph_heading_level(
    p: etree._Element, para_style_id: str | None, ctx: _DocxContext
) -> int | None:
    outline_el = p.find("w:pPr/w:outlineLvl", _NS)
    if outline_el is not None:
        val = safe_int(outline_el.get(_wq("val")), 9)
        if 0 <= val <= 8:
            return min(val + 1, 6)
    return ctx.styles.heading_level(para_style_id)


def _split_segments_at_plain_offset(
    segments: list[_Segment], offset: int
) -> tuple[list[_Segment], list[_Segment]]:
    left: list[_Segment] = []
    right: list[_Segment] = []
    pos = 0
    for seg in segments:
        if isinstance(seg, _TextSpan):
            end = pos + len(seg.text)
            if end <= offset:
                left.append(seg)
            elif pos >= offset:
                right.append(seg)
            else:
                cut = offset - pos
                if seg.text[:cut]:
                    left.append(_TextSpan(seg.text[:cut], seg.style))
                if seg.text[cut:]:
                    right.append(_TextSpan(seg.text[cut:], seg.style))
            pos = end
        elif isinstance(seg, _RawMd):
            end = pos + len(seg.plain)
            if end <= offset or (pos < offset and (offset - pos) >= len(seg.plain) / 2):
                left.append(seg)
            else:
                right.append(seg)
            pos = end
    return left, right


def _heading_markdown(chunk: list[_Segment], plain_text: str, *, whole_bold: bool) -> str:
    has_rich = any(
        isinstance(seg, _RawMd)
        or (
            isinstance(seg, _TextSpan)
            and (seg.style.mono or seg.style.vert is not None or (seg.style.italic and not whole_bold))
        )
        for seg in chunk
    )
    if not has_rich:
        return re.sub(r"\s+", " ", plain_text).strip()
    normalized_segs: list[_Segment] = []
    for seg in chunk:
        if isinstance(seg, _TextSpan) and whole_bold:
            normalized_segs.append(
                _TextSpan(
                    seg.text,
                    _RunStyle(bold=False, italic=seg.style.italic, mono=seg.style.mono, vert=seg.style.vert),
                )
            )
        else:
            normalized_segs.append(seg)
    md_heading, _, _, _, _, _ = _render_segments(normalized_segs)
    return re.sub(r"\s+", " ", md_heading).strip()
