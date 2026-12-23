"""Pure safe-lxml DOCX extractor with numbering, tables, OMML formulas, and image extraction."""

from __future__ import annotations

import asyncio
import posixpath
import re
import zipfile
from dataclasses import dataclass, field
from typing import Any

from lxml import etree

from .headings import heading_level, section_number, split_glued_heading
from .numbering import Numbering, list_bullet
from .security import open_safe_zip, safe_read_zip_member, safe_xml_frombytes, validate_image_bytes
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
_M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
_MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
_DC = "http://purl.org/dc/elements/1.1/"
_NS = {"w": _W, "r": _R, "a": _A, "wp": _WP, "pic": _PIC, "v": _V, "m": _M, "mc": _MC, "dc": _DC}

_MONO_FONT = re.compile(
    r"consolas|courier|menlo|monaco|mono|fira\s*code|jetbrains|source\s*code|inconsolata|lucida\s*console",
    re.IGNORECASE,
)
_HEADING_STYLE_NAME = re.compile(r"^(?:heading|заголовок)\s*([1-9])$", re.IGNORECASE)
_SAFE_URL_SCHEMES = ("http://", "https://", "mailto:")
_OFF_VALUES = frozenset(("0", "false", "none", "off"))
_NARY_CHARS = {"∑": r"\sum", "∏": r"\prod", "∫": r"\int", "∬": r"\iint", "∮": r"\oint"}


def _wq(name: str) -> str:
    return f"{{{_W}}}{name}"


def _rq(name: str) -> str:
    return f"{{{_R}}}{name}"


def _mq(name: str) -> str:
    return f"{{{_M}}}{name}"


def _mcq(name: str) -> str:
    return f"{{{_MC}}}{name}"


def _safe_int(raw: str | None, default: int) -> int:
    if raw is None:
        return default
    try:
        return int(raw.strip())
    except (ValueError, TypeError):
        return default


def _toggle_on(el: etree._Element | None) -> bool:
    if el is None:
        return False
    val = el.get(_wq("val"))
    return val is None or val.lower() not in _OFF_VALUES


def _local(tag: Any) -> str:
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _read_optional_zip_member(
    zf: zipfile.ZipFile, name: str, max_bytes: int = 10_000_000
) -> bytes | None:
    if name not in zf.namelist():
        return None
    return safe_read_zip_member(zf, name, max_bytes=max_bytes)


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
    if target.startswith("/"):
        norm = posixpath.normpath(target.lstrip("/"))
    else:
        norm = posixpath.normpath(posixpath.join("word", target))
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


class _StyleIndex:
    """Resolve heading levels via both w:outlineLvl and w:name following w:basedOn chains."""

    def __init__(self, styles_xml: bytes | None) -> None:
        self._styles: dict[str, tuple[int | None, str | None, str | None]] = {}
        if not styles_xml:
            return
        root = safe_xml_frombytes(styles_xml)
        for style in root.findall("w:style", _NS):
            if style.get(_wq("type")) != "paragraph":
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
            name = name_el.get(_wq("val")) if name_el is not None else None
            based_el = style.find("w:basedOn", _NS)
            based = based_el.get(_wq("val")) if based_el is not None else None
            self._styles[sid] = (outline_val, name, based)

    def heading_level(self, style_id: str | None) -> int | None:
        if not style_id:
            return None
        current = style_id
        seen: set[str] = set()
        for _ in range(20):
            if not current or current in seen or current not in self._styles:
                break
            seen.add(current)
            outline, name, based = self._styles[current]
            if outline is not None:
                return min(outline + 1, 6)
            if name:
                cleaned = name.strip()
                m = _HEADING_STYLE_NAME.match(cleaned)
                if m:
                    return min(int(m.group(1)), 6)
                low = cleaned.lower()
                if low in ("title", "заголовок документа"):
                    return 1
                if low in ("subtitle", "подзаголовок"):
                    return 2
            current = based
        return None


def _omml_fallback_text(node: etree._Element) -> str:
    return "".join(t.text or "" for t in node.iter(_mq("t")))


def _omml_to_latex(node: etree._Element) -> str:
    """Recursive OMML -> LaTeX converter preserving all Unicode/Cyrillic m:t content."""
    tag = _local(node.tag)
    if tag == "t":
        return node.text or ""
    if tag in ("r", "e", "num", "den", "sup", "sub", "deg", "lim", "oMath", "oMathPara"):
        return "".join(_omml_to_latex(c) for c in node if _local(c.tag) not in ("rPr", "ctrlPr", "fPr", "dPr", "radPr", "naryPr", "mPr", "oMathParaPr"))
    if tag == "f":
        num = node.find("m:num", _NS)
        den = node.find("m:den", _NS)
        return f"\\frac{{{_omml_to_latex(num) if num is not None else ''}}}{{{_omml_to_latex(den) if den is not None else ''}}}"
    if tag == "sSup":
        e = node.find("m:e", _NS)
        sup = node.find("m:sup", _NS)
        return f"{{{_omml_to_latex(e) if e is not None else ''}}}^{{{_omml_to_latex(sup) if sup is not None else ''}}}"
    if tag == "sSub":
        e = node.find("m:e", _NS)
        sub = node.find("m:sub", _NS)
        return f"{{{_omml_to_latex(e) if e is not None else ''}}}_{{{_omml_to_latex(sub) if sub is not None else ''}}}"
    if tag == "sSubSup":
        e = node.find("m:e", _NS)
        sub = node.find("m:sub", _NS)
        sup = node.find("m:sup", _NS)
        return (
            f"{{{_omml_to_latex(e) if e is not None else ''}}}"
            f"_{{{_omml_to_latex(sub) if sub is not None else ''}}}"
            f"^{{{_omml_to_latex(sup) if sup is not None else ''}}}"
        )
    if tag == "rad":
        e = node.find("m:e", _NS)
        deg = node.find("m:deg", _NS)
        deg_txt = _omml_to_latex(deg).strip() if deg is not None else ""
        e_txt = _omml_to_latex(e) if e is not None else ""
        return f"\\sqrt[{deg_txt}]{{{e_txt}}}" if deg_txt else f"\\sqrt{{{e_txt}}}"
    if tag == "nary":
        chr_el = node.find("m:naryPr/m:chr", _NS)
        op_char = chr_el.get(_mq("val"), "∑") if chr_el is not None else "∑"
        op = _NARY_CHARS.get(op_char, op_char)
        sub = node.find("m:sub", _NS)
        sup = node.find("m:sup", _NS)
        e = node.find("m:e", _NS)
        parts = [op]
        if sub is not None and (s := _omml_to_latex(sub).strip()):
            parts.append(f"_{{{s}}}")
        if sup is not None and (sp := _omml_to_latex(sup).strip()):
            parts.append(f"^{{{sp}}}")
        if e is not None:
            parts.append(f" {_omml_to_latex(e)}")
        return "".join(parts)
    if tag == "d":
        beg_el = node.find("m:dPr/m:begChr", _NS)
        end_el = node.find("m:dPr/m:endChr", _NS)
        beg = beg_el.get(_mq("val"), "(") if beg_el is not None else "("
        end = end_el.get(_mq("val"), ")") if end_el is not None else ")"
        inner = ", ".join(_omml_to_latex(e) for e in node.findall("m:e", _NS))
        return f"{beg}{inner}{end}"
    if tag == "m":
        rows = []
        for mr in node.findall("m:mr", _NS):
            cells = [_omml_to_latex(e).strip() for e in mr.findall("m:e", _NS)]
            rows.append(" & ".join(cells))
        return r"\begin{matrix} " + r" \\ ".join(rows) + r" \end{matrix}"
    if tag in ("limLow", "limUpp"):
        e = node.find("m:e", _NS)
        lim = node.find("m:lim", _NS)
        sep = "_" if tag == "limLow" else "^"
        return f"{_omml_to_latex(e) if e is not None else ''}{sep}{{{_omml_to_latex(lim) if lim is not None else ''}}}"
    if tag in ("acc", "bar"):
        e = node.find("m:e", _NS)
        return _omml_to_latex(e) if e is not None else ""
    if tag == "box":
        e = node.find("m:e", _NS)
        return _omml_to_latex(e) if e is not None else ""
    if tag.endswith("Pr"):
        return ""
    child_text = "".join(_omml_to_latex(c) for c in node)
    return child_text if child_text else _omml_fallback_text(node)


def _render_omml(node: etree._Element) -> str:
    try:
        latex = _omml_to_latex(node).strip()
    except Exception:
        latex = ""
    if not latex:
        latex = _omml_fallback_text(node).strip()
    return latex


def _sanitize_alt(alt: str, fallback: str) -> str:
    cleaned = re.sub(r"[\r\n]+", " ", alt).replace("[", "(").replace("]", ")").strip()
    return cleaned or fallback


def _style_run_text(text: str, *, bold: bool, italic: bool, mono: bool, vert: str | None) -> str:
    if not text:
        return ""
    if not text.strip():
        return text
    lead_len = len(text) - len(text.lstrip(" \t"))
    trail_len = len(text) - len(text.rstrip(" \t"))
    lead = text[:lead_len]
    trail = text[len(text) - trail_len :] if trail_len else ""
    core = text[lead_len : len(text) - trail_len if trail_len else len(text)]

    if mono:
        core = f"`{core}`"
    elif vert == "superscript":
        core = f"<sup>{core}</sup>"
    elif vert == "subscript":
        core = f"<sub>{core}</sub>"

    if not mono and any(c.isalnum() for c in core):
        if bold and italic:
            core = f"***{core}***"
        elif bold:
            core = f"**{core}**"
        elif italic:
            core = f"*{core}*"
    return f"{lead}{core}{trail}"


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
                        message=f"Embedded image limit ({self.limits.max_images}) reached; extra images were skipped.",
                    )
                )
            return None

        info = self.zf.getinfo(zip_path)
        if info.file_size > self.limits.max_image_bytes:
            return None
        try:
            raw = safe_read_zip_member(
                self.zf, zip_path, max_bytes=self.limits.max_image_bytes
            )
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
    """Yield children flattening mc:AlternateContent/mc:Choice and w:sdt/w:sdtContent while skipping Fallback/w:del."""
    out: list[etree._Element] = []
    for child in node:
        tag = _local(child.tag)
        if tag in ("del", "Fallback", "moveFrom"):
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


def _run_style(run: etree._Element) -> tuple[bool, bool, bool, str | None]:
    rpr = run.find("w:rPr", _NS)
    if rpr is None:
        return False, False, False, None
    bold = _toggle_on(rpr.find("w:b", _NS))
    italic = _toggle_on(rpr.find("w:i", _NS))
    rfonts = rpr.find("w:rFonts", _NS)
    font_name = ""
    if rfonts is not None:
        font_name = rfonts.get(_wq("ascii")) or rfonts.get(_wq("hAnsi")) or ""
    mono = bool(_MONO_FONT.search(font_name))
    vert_el = rpr.find("w:vertAlign", _NS)
    vert = vert_el.get(_wq("val")) if vert_el is not None else None
    if vert not in ("superscript", "subscript"):
        vert = None
    return bold, italic, mono, vert


def _extract_run_inline(run: etree._Element, ctx: _DocxContext) -> tuple[str, str, bool, bool]:
    """Return (styled_md, plain_text, has_text, is_bold)."""
    bold, italic, mono, vert = _run_style(run)
    raw_parts: list[str] = []
    image_mds: list[str] = []
    for child in run:
        ctag = _local(child.tag)
        if ctag == "t":
            raw_parts.append(child.text or "")
        elif ctag == "tab":
            raw_parts.append("\t")
        elif ctag in ("br", "cr"):
            raw_parts.append("\n")
        elif ctag == "noBreakHyphen":
            raw_parts.append("-")
        elif ctag == "drawing":
            image_mds.extend(_extract_run_images_from_node(child, ctx))
        elif ctag == "pict":
            image_mds.extend(_extract_pict_images_from_node(child, ctx))

    raw_text = "".join(raw_parts)
    has_text = bool(raw_text.strip())
    styled = _style_run_text(raw_text, bold=bold, italic=italic, mono=mono, vert=vert) if raw_text else ""
    if image_mds:
        img_join = " ".join(image_mds)
        styled = f"{styled} {img_join}".strip() if styled else img_join
    return styled, raw_text, has_text, bold


def _extract_run_images_from_node(drawing: etree._Element, ctx: _DocxContext) -> list[str]:
    emitted: list[str] = []
    doc_pr = drawing.find(".//wp:docPr", _NS)
    alt_hint = ""
    if doc_pr is not None:
        alt_hint = (doc_pr.get("descr") or doc_pr.get("name") or "").strip()
    for blip in drawing.findall(".//a:blip", _NS):
        rid = blip.get(_rq("embed"))
        if rid:
            md_img = ctx.resolve_and_extract_image(rid, alt_hint)
            if md_img:
                emitted.append(md_img)
    return emitted


def _extract_pict_images_from_node(pict: etree._Element, ctx: _DocxContext) -> list[str]:
    emitted: list[str] = []
    for img_data in pict.findall(".//v:imagedata", _NS):
        rid = img_data.get(_rq("id"))
        if rid:
            alt_hint = (img_data.get("title") or "").strip()
            md_img = ctx.resolve_and_extract_image(rid, alt_hint)
            if md_img:
                emitted.append(md_img)
    return emitted


def _extract_inline_nodes(node: etree._Element, ctx: _DocxContext) -> tuple[str, str, bool, bool]:
    """Extract inline markdown, plain text, whole_bold, and has_block_math from a paragraph or inline container."""
    md_parts: list[str] = []
    plain_parts: list[str] = []
    any_text = False
    all_bold = True
    has_block_math = False

    for child in _iter_effective_children(node):
        tag = _local(child.tag)
        if tag == "r":
            s_md, s_plain, has_t, is_b = _extract_run_inline(child, ctx)
            if s_md:
                md_parts.append(s_md)
            if s_plain:
                plain_parts.append(s_plain)
            if has_t:
                any_text = True
                if not is_b:
                    all_bold = False
        elif tag == "hyperlink":
            h_md, h_plain, h_bold, _ = _extract_inline_nodes(child, ctx)
            rid = child.get(_rq("id"))
            url: str | None = None
            if rid and rid in ctx.rels:
                target, mode = ctx.rels[rid]
                if mode.lower() == "external" and target.strip().lower().startswith(_SAFE_URL_SCHEMES):
                    url = target.strip()
            if url and h_plain.strip():
                md_parts.append(f"[{h_plain.strip()}]({url})")
            elif h_md:
                md_parts.append(h_md)
            if h_plain:
                plain_parts.append(h_plain)
            if h_plain.strip():
                any_text = True
                if not h_bold:
                    all_bold = False
        elif tag in ("ins", "fldSimple", "smartTag", "customXml", "moveTo"):
            sub_md, sub_plain, sub_bold, sub_bmath = _extract_inline_nodes(child, ctx)
            if sub_md:
                md_parts.append(sub_md)
            if sub_plain:
                plain_parts.append(sub_plain)
            if sub_plain.strip():
                any_text = True
                if not sub_bold:
                    all_bold = False
            if sub_bmath:
                has_block_math = True
        elif tag == "oMathPara":
            latex = _render_omml(child)
            if latex:
                md_parts.append(f"$${latex}$$")
                plain_parts.append(latex)
                has_block_math = True
        elif tag == "oMath":
            latex = _render_omml(child)
            if latex:
                md_parts.append(f"${latex}$")
                plain_parts.append(latex)

    md_text = re.sub(r"[ \t]{2,}", " ", "".join(md_parts)).strip()
    plain_text = re.sub(r"[ \t]{2,}", " ", "".join(plain_parts)).strip()
    # Collapse adjacent bold/italic markers like **foo** **bar** -> **foo bar**
    md_text = re.sub(r"\*\*([ \t]+)\*\*", r"\1", md_text)
    md_text = re.sub(r"(?<!\*)\*([ \t]+)\*(?!\*)", r"\1", md_text)
    return md_text, plain_text, (any_text and all_bold), has_block_math


def _paragraph_heading_level(p: etree._Element, ctx: _DocxContext) -> int | None:
    ppr = p.find("w:pPr", _NS)
    if ppr is None:
        return None
    outline_el = ppr.find("w:outlineLvl", _NS)
    if outline_el is not None:
        val = _safe_int(outline_el.get(_wq("val")), 9)
        if 0 <= val <= 8:
            return min(val + 1, 6)
    pstyle = ppr.find("w:pStyle", _NS)
    if pstyle is not None:
        return ctx.styles.heading_level(pstyle.get(_wq("val")))
    return None


def _process_paragraph(p: etree._Element, ctx: _DocxContext) -> list[str]:
    md_text, plain_text, whole_bold, has_block_math = _extract_inline_nodes(p, ctx)
    marker, ilvl = ctx.numbering.marker_with_level(p)
    if not md_text:
        return []

    style_level = _paragraph_heading_level(p, ctx)
    if style_level is not None and plain_text:
        clean_heading = re.sub(r"\s+", " ", plain_text).strip()
        if marker:
            clean_heading = f"{marker} {clean_heading}"
        if sec := section_number(clean_heading):
            ctx.known_sections.add(sec)
        return [f"{'#' * style_level} {clean_heading}"]

    if marker is not None:
        indent = "  " * min(ilvl, 6)
        bullet = list_bullet(marker)
        return [f"{indent}{bullet} {md_text}"]

    if not has_block_math and plain_text and not md_text.startswith("!["):
        glued = split_glued_heading(plain_text, known=ctx.known_sections)
        if glued is not None:
            lvl, heading_txt, body_txt = glued
            if sec := section_number(heading_txt):
                ctx.known_sections.add(sec)
            return [f"{'#' * lvl} {heading_txt}", body_txt]

        detected = heading_level(
            plain_text, bold=whole_bold, in_list=False, known=ctx.known_sections
        )
        if detected is not None:
            if sec := section_number(plain_text):
                ctx.known_sections.add(sec)
            return [f"{'#' * detected} {plain_text}"]

    return [md_text]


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
                    md_t, _, _, _ = _extract_inline_nodes(item, ctx)
                    if md_t:
                        cell_parts.append(md_t)
                elif itag == "tbl":
                    cell_parts.extend(_flatten_nested_table(item, ctx))
            joined = " ".join(cell_parts).strip()
            if joined:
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
            md_text, plain_text, p_bold, _ = _extract_inline_nodes(child, ctx)
            marker, _ = ctx.numbering.marker_with_level(child)
            if md_text:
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


def _process_table(tbl: etree._Element, ctx: _DocxContext) -> list[str]:
    grid: list[list[TableCell]] = []
    row_elements = [c for c in _iter_effective_children(tbl) if _local(c.tag) == "tr"]

    for r_idx, tr in enumerate(row_elements):
        row_cells: list[TableCell] = []
        trpr = tr.find("w:trPr", _NS)
        grid_before_el = trpr.find("w:gridBefore", _NS) if trpr is not None else None
        grid_before = max(_safe_int(grid_before_el.get(_wq("val")) if grid_before_el is not None else None, 0), 0)
        for _ in range(min(grid_before, 64)):
            row_cells.append(TableCell((), False, (r_idx, len(row_cells)), False, False))

        for tc in _iter_effective_children(tr):
            if _local(tc.tag) != "tc":
                continue
            tcpr = tc.find("w:tcPr", _NS)
            span_el = tcpr.find("w:gridSpan", _NS) if tcpr is not None else None
            col_span = max(_safe_int(span_el.get(_wq("val")) if span_el is not None else None, 1), 1)
            col_span = min(col_span, 64)

            vmerge_el = tcpr.find("w:vMerge", _NS) if tcpr is not None else None
            vmerge_val: str | None = None
            if vmerge_el is not None:
                vmerge_val = (vmerge_el.get(_wq("val")) or "continue").lower()

            start_col = len(row_cells)
            # Safe guard: vMerge continue on row 0 (or missing column above) cannot merge upward.
            if vmerge_val == "continue" and r_idx > 0 and start_col < len(grid[r_idx - 1]):
                above = grid[r_idx - 1][start_col]
                for offset in range(col_span):
                    row_cells.append(
                        TableCell(
                            lines=above.lines,
                            bold=above.bold,
                            origin=above.origin,
                            h_cont=offset > 0,
                            v_cont=True,
                        )
                    )
            else:
                lines, bold = _extract_cell_content(tc, ctx)
                origin = (r_idx, start_col)
                for offset in range(col_span):
                    row_cells.append(
                        TableCell(
                            lines=lines,
                            bold=bold,
                            origin=origin,
                            h_cont=offset > 0,
                            v_cont=False,
                        )
                    )
        grid.append(row_cells)

    return render_table(grid)


def _walk_body(container: etree._Element, ctx: _DocxContext, blocks: list[str]) -> None:
    for child in _iter_effective_children(container):
        tag = _local(child.tag)
        if tag == "p":
            blocks.extend(_process_paragraph(child, ctx))
        elif tag == "tbl":
            blocks.extend(_process_table(child, ctx))


def parse_docx_sync(data: bytes, *, limits: ParseLimits) -> ParsedDocument:
    with open_safe_zip(data) as zf:
        zip_names = set(zf.namelist())
        if "word/document.xml" not in zip_names:
            raise DocumentCorruptError("DOCX archive is missing word/document.xml.")

        doc_xml = safe_read_zip_member(zf, "word/document.xml")
        doc_root = safe_xml_frombytes(doc_xml)

        numbering_xml = _read_optional_zip_member(zf, "word/numbering.xml")
        styles_xml = _read_optional_zip_member(zf, "word/styles.xml")
        rels_xml = _read_optional_zip_member(zf, "word/_rels/document.xml.rels")
        core_xml = _read_optional_zip_member(zf, "docProps/core.xml", max_bytes=2 * 1024 * 1024)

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

        blocks: list[str] = []
        _walk_body(body, ctx, blocks)
        metadata = _parse_core_metadata(core_xml)
        metadata["image_count"] = len(ctx.images)

    raw_markdown = "\n\n".join(b for b in blocks if b.strip())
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
