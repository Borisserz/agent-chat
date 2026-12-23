"""Unit tests for shared OOXML / ZIP helper utilities."""

from __future__ import annotations

import io
import zipfile

import pytest

from app.services.documents.ooxml import (
    find_zip_member,
    lookup_zip_target,
    parse_core_metadata,
    parse_core_metadata_bytes,
    parse_part_rels,
    parse_rels_xml,
    read_optional_zip_member,
    resolve_ooxml_target,
    safe_zip_target,
    sanitize_alt,
)
from app.services.documents.types import ZipBombError


def _make_zip(entries: dict[str, bytes]) -> zipfile.ZipFile:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in entries.items():
            zf.writestr(name, content)
    buf.seek(0)
    return zipfile.ZipFile(buf, "r")


def test_sanitize_alt() -> None:
    assert sanitize_alt("Line 1\n[chart]\r\nLine 2", "fallback") == "Line 1 (chart) Line 2"
    assert sanitize_alt("   \n\t  ", "Изображение 1") == "Изображение 1"
    assert sanitize_alt("", "fallback") == "fallback"


def test_find_and_read_optional_zip_member() -> None:
    with _make_zip({"docProps/Core.xml": b"<core/>", "word/media/Img1.PNG": b"png"}) as zf:
        lower_map = {name.lower(): name for name in zf.namelist()}
        assert find_zip_member(lower_map, "docprops/core.xml") == "docProps/Core.xml"
        assert find_zip_member(lower_map, "/docprops/core.xml") == "docProps/Core.xml"
        assert find_zip_member(lower_map, "missing.xml") is None

        assert read_optional_zip_member(zf, lower_map, "word/media/img1.png") == b"png"
        assert read_optional_zip_member(zf, lower_map, "word/media/missing.png") is None
        with pytest.raises(ZipBombError):
            read_optional_zip_member(zf, lower_map, "docProps/core.xml", max_bytes=2)


def test_safe_zip_target_and_resolve_ooxml_target() -> None:
    assert safe_zip_target("media/img1.png", "word") == "word/media/img1.png"
    assert safe_zip_target("/ppt/charts/chart1.xml", "ppt/slides") == "ppt/charts/chart1.xml"
    assert safe_zip_target("../charts/chart1.xml", "ppt/slides") == "ppt/charts/chart1.xml"
    assert safe_zip_target("../../../etc/passwd", "ppt/slides") is None
    assert safe_zip_target("../../etc/passwd", "word") is None
    assert safe_zip_target("..\\secret.xml", "word") is None
    assert safe_zip_target("", "word") is None
    assert safe_zip_target("/", "word") is None
    # Legitimate filenames starting with '..' must not be falsely rejected as traversal
    assert safe_zip_target("..notes.xml", "word") == "word/..notes.xml"
    assert safe_zip_target("..notes.xml", "") == "..notes.xml"
    assert safe_zip_target("foo/..", "word") == "word"
    assert safe_zip_target("foo/../..", "word") is None

    assert resolve_ooxml_target("ppt/slides/slide1.xml", "../media/image1.png") == "ppt/media/image1.png"
    assert resolve_ooxml_target("/xl/worksheets/sheet1.xml", "../drawings/drawing1.xml") == "xl/drawings/drawing1.xml"
    assert resolve_ooxml_target("ppt/slides/slide1.xml", "../../../etc/passwd") is None


def test_lookup_zip_target_exact_case_insensitive_and_url_decoded() -> None:
    entries = {
        "ppt/media/My Image.PNG": b"img",
        "word/charts/chart1.xml": b"<chart/>",
    }
    zip_names = set(entries)
    zip_names_lower = {name.lower(): name for name in zip_names}

    assert (
        lookup_zip_target(
            zip_names, zip_names_lower, "../media/My%20Image.png", base_part="ppt/slides/slide1.xml"
        )
        == "ppt/media/My Image.PNG"
    )
    assert (
        lookup_zip_target(zip_names, zip_names_lower, "charts/CHART1.xml", base_dir="word")
        == "word/charts/chart1.xml"
    )
    assert (
        lookup_zip_target(zip_names, zip_names_lower, "../../etc/passwd", base_dir="word") is None
    )
    with pytest.raises(ValueError):
        lookup_zip_target(
            zip_names,
            zip_names_lower,
            "charts/chart1.xml",
            base_part="word/document.xml",
            base_dir="word",
        )


def test_parse_rels_xml_and_parse_part_rels() -> None:
    rels_bytes = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        b'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>'
        b'<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>'
        b"</Relationships>"
    )
    parsed = parse_rels_xml(rels_bytes)
    assert parsed == {
        "rId1": (
            "../charts/chart1.xml",
            "Internal",
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
        ),
        "rId2": (
            "https://example.com",
            "External",
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
        ),
    }
    assert parse_rels_xml(None) == {}

    xxe_rels = b'<!DOCTYPE foo [<!ENTITY x "y">]><Relationships/>'
    with pytest.raises(ZipBombError):
        parse_rels_xml(xxe_rels)

    with _make_zip(
        {
            "ppt/slides/_rels/slide1.xml.rels": rels_bytes,
            "xl/worksheets/_rels/sheet1.xml.rels": rels_bytes,
            "word/_rels/broken.xml.rels": b"<Relationships><unclosed>",
            "word/_rels/xxe.xml.rels": xxe_rels,
        }
    ) as zf:
        lower_map = {name.lower(): name for name in zf.namelist()}
        assert parse_part_rels(zf, lower_map, "ppt/slides/slide1.xml") == parsed
        assert parse_part_rels(zf, lower_map, "xl/worksheets/_rels/sheet1.xml.rels") == parsed
        assert parse_part_rels(zf, lower_map, "ppt/slides/slide99.xml") == {}
        assert parse_part_rels(zf, lower_map, "word/broken.xml") == {}
        with pytest.raises(ZipBombError):
            parse_part_rels(zf, lower_map, "word/xxe.xml")


def test_parse_core_metadata() -> None:
    core_xml = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        b'xmlns:dc="http://purl.org/dc/elements/1.1/">'
        b"<dc:title>  Q3 Deck  </dc:title>"
        b"<dc:creator>Alice</dc:creator>"
        b"<dc:subject>Board Update</dc:subject>"
        b"</cp:coreProperties>"
    )
    assert parse_core_metadata_bytes(core_xml) == {
        "title": "Q3 Deck",
        "author": "Alice",
        "subject": "Board Update",
    }
    assert parse_core_metadata_bytes(None) == {}
    assert parse_core_metadata_bytes(b"<broken") == {}

    with _make_zip({"docProps/core.xml": core_xml}) as zf:
        lower_map = {name.lower(): name for name in zf.namelist()}
        assert parse_core_metadata(zf, lower_map) == {
            "title": "Q3 Deck",
            "author": "Alice",
            "subject": "Board Update",
        }
