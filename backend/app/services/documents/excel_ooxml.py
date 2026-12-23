"""XLSX OOXML helpers: worksheet path mapping, merged cells, uncached formulas, charts, and images."""

from __future__ import annotations

import hashlib
import re
import zipfile
from collections.abc import Sequence
from dataclasses import dataclass, field

from lxml import etree
from openpyxl.utils import column_index_from_string

from .charts import _EmbeddedWorkbookReader, parse_chart_xml, render_chart_markdown
from .ooxml import lookup_zip_target, parse_part_rels, sanitize_alt
from .security import safe_read_zip_member, safe_xml_frombytes, validate_image_bytes
from .types import DocumentCorruptError, ExtractedImage, ParseLimits
from .utils import xml_local_name

_MERGE_REF_RE = re.compile(r"^([A-Za-z]{1,3})(\d+):([A-Za-z]{1,3})(\d+)$")
_R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_R_ID_ATTR = f"{{{_R_NS}}}id"
_R_EMBED_ATTR = f"{{{_R_NS}}}embed"
_MAX_MERGE_RANGES = 10_000


@dataclass(frozen=True)
class _SheetExtras:
    merges: tuple[tuple[int, int, int, int], ...] = ()
    has_uncached_formula: bool = False
    drawing_paths: tuple[str, ...] = ()


@dataclass
class _XlsxImageCollector:
    limits: ParseLimits
    images: list[ExtractedImage] = field(default_factory=list)
    id_by_digest: dict[str, str] = field(default_factory=dict)
    limit_warned: bool = False

    def add_image(self, raw: bytes, *, page: int, alt_hint: str) -> str | None:
        validated = validate_image_bytes(raw, self.limits.max_image_bytes)
        if validated is None:
            return None
        mime_type, ext, width, height = validated
        digest = hashlib.sha256(raw).hexdigest()
        existing = self.id_by_digest.get(digest)
        if existing is not None:
            alt = sanitize_alt(alt_hint, f"Изображение {existing.removeprefix('img-')}")
            return f"![{alt}](doc-image://{existing})"

        if len(self.images) >= self.limits.max_images:
            self.limit_warned = True
            return None

        idx = len(self.images) + 1
        img_id = f"img-{idx}"
        alt = sanitize_alt(alt_hint, f"Изображение {idx}")
        self.images.append(
            ExtractedImage(
                id=img_id,
                filename=f"image-{idx}{ext}",
                mime_type=mime_type,
                data=raw,
                width=width,
                height=height,
                page=page,
                alt=alt,
                role="embedded",
            )
        )
        self.id_by_digest[digest] = img_id
        return f"![{alt}](doc-image://{img_id})"


def _map_xlsx_sheet_paths(
    zf: zipfile.ZipFile, zip_names: set[str], zip_names_lower: dict[str, str]
) -> dict[str, str]:
    """Map worksheet title -> archive member path via xl/workbook.xml and its rels."""
    wb_member = zip_names_lower.get("xl/workbook.xml")
    if wb_member is None:
        return {}
    try:
        wb_root = safe_xml_frombytes(safe_read_zip_member(zf, wb_member, max_bytes=5_000_000))
    except DocumentCorruptError:
        return {}
    wb_rels = parse_part_rels(zf, zip_names_lower, "xl/workbook.xml")
    mapping: dict[str, str] = {}
    for el in wb_root.iter():
        if xml_local_name(el.tag) != "sheet":
            continue
        name = el.get("name")
        rid = el.get(_R_ID_ATTR)
        if not name or not rid or rid not in wb_rels:
            continue
        target, mode, _ = wb_rels[rid]
        if mode.lower() == "external":
            continue
        member = lookup_zip_target(zip_names, zip_names_lower, target, base_dir="xl")
        if member:
            mapping[name] = member
    return mapping


def _parse_merge_ref(ref: str) -> tuple[int, int, int, int] | None:
    match = _MERGE_REF_RE.match((ref or "").strip())
    if not match:
        return None
    c1_s, r1_s, c2_s, r2_s = match.groups()
    try:
        c1, c2 = column_index_from_string(c1_s.upper()), column_index_from_string(c2_s.upper())
        r1, r2 = int(r1_s), int(r2_s)
    except ValueError:
        return None
    if r1 <= 0 or r2 <= 0 or c1 <= 0 or c2 <= 0:
        return None
    return min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2)


class _MergeRowTracker:
    """O(M) memory sweep-line tracker for XLSX merge ranges sorted by starting row."""

    def __init__(
        self,
        merges: tuple[tuple[int, int, int, int], ...],
        *,
        max_row: int,
    ) -> None:
        self._sorted = sorted(
            dict.fromkeys(m for m in merges if m[0] <= max_row),
            key=lambda m: m[0],
        )
        self._cursor = 0
        self._active: list[tuple[int, int, int, int]] = []
        self._last_row = 0

    @property
    def merge_count(self) -> int:
        return len(self._sorted)

    def active_for_row(self, row_idx: int) -> list[tuple[int, int, int, int]]:
        """Return merge ranges covering row_idx without expanding rows into memory."""
        if row_idx < self._last_row:
            self._cursor = 0
            self._active = []
        self._last_row = row_idx
        while self._cursor < len(self._sorted) and self._sorted[self._cursor][0] <= row_idx:
            entry = self._sorted[self._cursor]
            if entry[2] >= row_idx:
                self._active.append(entry)
            self._cursor += 1
        if self._active:
            self._active = [m for m in self._active if m[2] >= row_idx]
        return self._active


def _is_merged_non_origin(
    row_idx: int, col_idx: int, row_merges: Sequence[tuple[int, int, int, int]]
) -> bool:
    for r1, c1, _r2, c2 in row_merges:
        if c1 <= col_idx <= c2:
            return (row_idx, col_idx) != (r1, c1)
    return False


def _inspect_xlsx_sheet_xml(
    zf: zipfile.ZipFile,
    zip_names: set[str],
    zip_names_lower: dict[str, str],
    sheet_path: str | None,
) -> _SheetExtras:
    """Safely inspect a worksheet XML for merged cells, uncached formulas, and drawing links."""
    if not sheet_path:
        return _SheetExtras()
    try:
        sheet_root = safe_xml_frombytes(safe_read_zip_member(zf, sheet_path))
    except DocumentCorruptError:
        return _SheetExtras()

    merges: list[tuple[int, int, int, int]] = []
    has_uncached_formula = False
    drawing_rids: list[str] = []

    for el in sheet_root:
        local = xml_local_name(el.tag)
        if local == "sheetData":
            if has_uncached_formula:
                continue
            for row_el in el:
                if has_uncached_formula:
                    break
                if xml_local_name(row_el.tag) != "row":
                    continue
                for cell_el in row_el:
                    if xml_local_name(cell_el.tag) != "c":
                        continue
                    has_f = False
                    v_el: etree._Element | None = None
                    for child in cell_el:
                        cname = xml_local_name(child.tag)
                        if cname == "f":
                            has_f = True
                        elif cname == "v":
                            v_el = child
                    if has_f:
                        ctype = cell_el.get("t") or ""
                        if v_el is None or (v_el.text is None and ctype != "str"):
                            has_uncached_formula = True
                            break
        elif local == "mergeCells":
            for mc in el:
                if len(merges) >= _MAX_MERGE_RANGES:
                    break
                if xml_local_name(mc.tag) != "mergeCell":
                    continue
                parsed = _parse_merge_ref(mc.get("ref") or "")
                if parsed is not None:
                    merges.append(parsed)
        elif local == "drawing":
            rid = el.get(_R_ID_ATTR)
            if rid:
                drawing_rids.append(rid)

    drawing_paths: list[str] = []
    if drawing_rids:
        sheet_rels = parse_part_rels(zf, zip_names_lower, sheet_path)
        seen_drawings: set[str] = set()
        for rid in drawing_rids:
            rel = sheet_rels.get(rid)
            if rel is None or rel[1].lower() == "external":
                continue
            dpath = lookup_zip_target(zip_names, zip_names_lower, rel[0], base_part=sheet_path)
            if dpath and dpath not in seen_drawings:
                seen_drawings.add(dpath)
                drawing_paths.append(dpath)

    return _SheetExtras(
        merges=tuple(merges),
        has_uncached_formula=has_uncached_formula,
        drawing_paths=tuple(drawing_paths),
    )


def _extract_xlsx_drawing_assets(
    zf: zipfile.ZipFile,
    zip_names: set[str],
    zip_names_lower: dict[str, str],
    drawing_paths: tuple[str, ...],
    *,
    workbook_bytes: bytes,
    workbook_reader: _EmbeddedWorkbookReader | None = None,
    sheet_page: int,
    limits: ParseLimits,
    img_collector: _XlsxImageCollector,
    seen_charts: set[str],
) -> tuple[list[str], list[str], bool, bool]:
    """Extract native charts and embedded images from worksheet drawing XMLs."""
    chart_blocks: list[str] = []
    image_blocks: list[str] = []
    any_chart_truncated = False
    any_chart_unparsed = False

    def _try_extract_blip(
        blip_el: etree._Element,
        drawing_path: str,
        drawing_rels: dict[str, tuple[str, str, str]],
        alt_hint: str,
    ) -> None:
        rid = blip_el.get(_R_EMBED_ATTR)
        rel = drawing_rels.get(rid) if rid else None
        if rel is None or rel[1].lower() == "external":
            return
        media_path = lookup_zip_target(zip_names, zip_names_lower, rel[0], base_part=drawing_path)
        if not media_path or zf.getinfo(media_path).file_size > limits.max_image_bytes:
            return
        try:
            raw_img = safe_read_zip_member(zf, media_path, max_bytes=limits.max_image_bytes)
        except DocumentCorruptError:
            return
        if (md_img := img_collector.add_image(raw_img, page=sheet_page, alt_hint=alt_hint)):
            image_blocks.append(md_img)

    for drawing_path in drawing_paths:
        try:
            drawing_root = safe_xml_frombytes(
                safe_read_zip_member(zf, drawing_path, max_bytes=10_000_000)
            )
        except DocumentCorruptError:
            continue
        drawing_rels = parse_part_rels(zf, zip_names_lower, drawing_path)
        handled_blips: set[int] = set()

        for el in drawing_root.iter():
            local = xml_local_name(el.tag)
            if local == "chart":
                rid = el.get(_R_ID_ATTR)
                rel = drawing_rels.get(rid) if rid else None
                chart_path = (
                    lookup_zip_target(zip_names, zip_names_lower, rel[0], base_part=drawing_path)
                    if rel is not None and rel[1].lower() != "external"
                    else None
                )
                if not chart_path:
                    any_chart_unparsed = True
                    continue
                if chart_path in seen_charts:
                    continue
                seen_charts.add(chart_path)
                try:
                    chart_bytes = safe_read_zip_member(zf, chart_path, max_bytes=10_000_000)
                except DocumentCorruptError:
                    any_chart_unparsed = True
                    continue
                chart = parse_chart_xml(
                    chart_bytes,
                    max_series=limits.max_chart_series,
                    max_points=limits.max_chart_points,
                    embedded_xlsx=None if workbook_reader is not None else workbook_bytes,
                    workbook_reader=workbook_reader,
                )
                if chart is None:
                    any_chart_unparsed = True
                    continue
                if chart.truncated:
                    any_chart_truncated = True
                if (md_chart := render_chart_markdown(chart)):
                    chart_blocks.append(md_chart)

            elif local == "pic":
                alt_hint = ""
                for sub in el.iter():
                    slocal = xml_local_name(sub.tag)
                    if slocal == "cNvPr" and not alt_hint:
                        alt_hint = (sub.get("descr") or sub.get("name") or "").strip()
                    elif slocal == "blip":
                        handled_blips.add(id(sub))
                        _try_extract_blip(sub, drawing_path, drawing_rels, alt_hint)

            elif local == "blip" and id(el) not in handled_blips:
                _try_extract_blip(el, drawing_path, drawing_rels, "")

    return chart_blocks, image_blocks, any_chart_truncated, any_chart_unparsed
