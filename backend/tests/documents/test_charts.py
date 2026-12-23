"""Unit tests for the shared safe-lxml OOXML chart parser and Markdown renderer."""

from __future__ import annotations

import io
import zipfile

import openpyxl
import pytest

from app.services.documents.charts import (
    ChartData,
    ChartSeries,
    parse_chart_xml,
    render_chart_markdown,
)

_C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
_A = "http://schemas.openxmlformats.org/drawingml/2006/main"


def _wrap_chart(plot_body: str, *, title_xml: str = "") -> bytes:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<c:chartSpace xmlns:c="{_C}" xmlns:a="{_A}">'
        "<c:chart>"
        f"{title_xml}"
        f"<c:plotArea>{plot_body}</c:plotArea>"
        "</c:chart>"
        "</c:chartSpace>"
    ).encode("utf-8")


def _rich_title(text: str) -> str:
    return f"<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>{text}</a:t></a:r></a:p></c:rich></c:tx></c:title>"


def _make_xlsx(rows: list[list[object]], sheet_name: str = "Sheet1") -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_name
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    wb.close()
    return buf.getvalue()


def test_parse_bar_chart_with_rich_title_and_render_markdown() -> None:
    xml = _wrap_chart(
        """
        <c:barChart>
          <c:ser>
            <c:idx val="0"/>
            <c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Revenue</c:v></c:pt></c:strCache></c:strRef></c:tx>
            <c:cat><c:strRef><c:strCache><c:ptCount val="3"/>
              <c:pt idx="0"><c:v>Q1</c:v></c:pt>
              <c:pt idx="1"><c:v>Q2</c:v></c:pt>
              <c:pt idx="2"><c:v>Q3</c:v></c:pt>
            </c:strCache></c:strRef></c:cat>
            <c:val><c:numRef><c:numCache><c:ptCount val="3"/>
              <c:pt idx="0"><c:v>100</c:v></c:pt>
              <c:pt idx="1"><c:v>120.50000000000001</c:v></c:pt>
              <c:pt idx="2"><c:v>150.0</c:v></c:pt>
            </c:numCache></c:numRef></c:val>
          </c:ser>
          <c:ser>
            <c:idx val="1"/>
            <c:tx><c:v>Costs</c:v></c:tx>
            <c:val><c:numLit><c:ptCount val="3"/>
              <c:pt idx="0"><c:v>60</c:v></c:pt>
              <c:pt idx="1"><c:v>70</c:v></c:pt>
              <c:pt idx="2"><c:v>80</c:v></c:pt>
            </c:numLit></c:val>
          </c:ser>
        </c:barChart>
        """,
        title_xml=_rich_title("Quarterly Financials"),
    )

    chart = parse_chart_xml(xml)
    assert chart is not None
    assert chart.chart_type == "bar"
    assert chart.title == "Quarterly Financials"
    assert chart.categories == ("Q1", "Q2", "Q3")
    assert chart.series == (
        ChartSeries("Revenue", ("100", "120.5", "150")),
        ChartSeries("Costs", ("60", "70", "80")),
    )
    assert chart.truncated is False

    md = render_chart_markdown(chart)
    assert md.startswith("**Chart: Quarterly Financials (bar)**\n\n| Category | Revenue | Costs |")
    assert "| Q2 | 120.5 | 70 |" in md
    assert "| Q3 | 150 | 80 |" in md


def test_parse_all_supported_chart_types_and_percent_format() -> None:
    for tag, expected in (
        ("bar3DChart", "bar"),
        ("lineChart", "line"),
        ("line3DChart", "line"),
        ("pieChart", "pie"),
        ("pie3DChart", "pie"),
        ("ofPieChart", "pie"),
        ("areaChart", "area"),
        ("area3DChart", "area"),
        ("doughnutChart", "doughnut"),
        ("radarChart", "radar"),
    ):
        xml = _wrap_chart(
            f"""
            <c:{tag}>
              <c:ser>
                <c:tx><c:v>Share</c:v></c:tx>
                <c:cat><c:strLit><c:ptCount val="2"/>
                  <c:pt idx="0"><c:v>A</c:v></c:pt>
                  <c:pt idx="1"><c:v>B</c:v></c:pt>
                </c:strLit></c:cat>
                <c:val><c:numRef><c:numCache>
                  <c:formatCode>0%</c:formatCode>
                  <c:ptCount val="2"/>
                  <c:pt idx="0"><c:v>0.25</c:v></c:pt>
                  <c:pt idx="1"><c:v>0.75</c:v></c:pt>
                </c:numCache></c:numRef></c:val>
              </c:ser>
            </c:{tag}>
            """
        )
        chart = parse_chart_xml(xml)
        assert chart is not None
        assert chart.chart_type == expected
        assert chart.series[0].values == ("25%", "75%")


def test_parse_combo_chart_bar_and_line() -> None:
    xml = _wrap_chart(
        """
        <c:barChart>
          <c:ser>
            <c:tx><c:v>Units</c:v></c:tx>
            <c:cat><c:strLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>Jan</c:v></c:pt>
              <c:pt idx="1"><c:v>Feb</c:v></c:pt>
            </c:strLit></c:cat>
            <c:val><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>10</c:v></c:pt>
              <c:pt idx="1"><c:v>20</c:v></c:pt>
            </c:numLit></c:val>
          </c:ser>
        </c:barChart>
        <c:lineChart>
          <c:ser>
            <c:tx><c:v>Target</c:v></c:tx>
            <c:val><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>15</c:v></c:pt>
              <c:pt idx="1"><c:v>18</c:v></c:pt>
            </c:numLit></c:val>
          </c:ser>
        </c:lineChart>
        """,
        title_xml=_rich_title("Sales vs Target"),
    )
    chart = parse_chart_xml(xml)
    assert chart is not None
    assert chart.chart_type == "bar+line"
    assert [s.name for s in chart.series] == ["Units", "Target"]
    assert chart.categories == ("Jan", "Feb")


def test_parse_scatter_and_bubble_charts() -> None:
    scatter_xml = _wrap_chart(
        """
        <c:scatterChart>
          <c:ser>
            <c:tx><c:v>Run A</c:v></c:tx>
            <c:xVal><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>1</c:v></c:pt>
              <c:pt idx="1"><c:v>2</c:v></c:pt>
            </c:numLit></c:xVal>
            <c:yVal><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>10</c:v></c:pt>
              <c:pt idx="1"><c:v>20</c:v></c:pt>
            </c:numLit></c:yVal>
          </c:ser>
          <c:ser>
            <c:tx><c:v>Run B</c:v></c:tx>
            <c:xVal><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>2</c:v></c:pt>
              <c:pt idx="1"><c:v>3</c:v></c:pt>
            </c:numLit></c:xVal>
            <c:yVal><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>25</c:v></c:pt>
              <c:pt idx="1"><c:v>35</c:v></c:pt>
            </c:numLit></c:yVal>
          </c:ser>
        </c:scatterChart>
        """
    )
    scatter = parse_chart_xml(scatter_xml)
    assert scatter is not None
    assert scatter.chart_type == "scatter"
    assert scatter.categories == ("1", "2", "3")
    assert scatter.series[0].values == ("10", "20", "")
    assert scatter.series[1].values == ("", "25", "35")
    md = render_chart_markdown(scatter)
    assert md.startswith("**Chart (scatter)**\n\n| X | Run A | Run B |")

    bubble_xml = _wrap_chart(
        """
        <c:bubbleChart>
          <c:ser>
            <c:tx><c:v>Markets</c:v></c:tx>
            <c:xVal><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>5</c:v></c:pt>
              <c:pt idx="1"><c:v>10</c:v></c:pt>
            </c:numLit></c:xVal>
            <c:yVal><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>50</c:v></c:pt>
              <c:pt idx="1"><c:v>80</c:v></c:pt>
            </c:numLit></c:yVal>
            <c:bubbleSize><c:numLit><c:ptCount val="2"/>
              <c:pt idx="0"><c:v>12</c:v></c:pt>
              <c:pt idx="1"><c:v>30</c:v></c:pt>
            </c:numLit></c:bubbleSize>
          </c:ser>
        </c:bubbleChart>
        """
    )
    bubble = parse_chart_xml(bubble_xml)
    assert bubble is not None
    assert bubble.chart_type == "bubble"
    assert [s.name for s in bubble.series] == ["Markets", "Markets (size)"]
    assert bubble.series[1].values == ("12", "30")


def test_parse_multi_level_categories() -> None:
    xml = _wrap_chart(
        """
        <c:barChart>
          <c:ser>
            <c:tx><c:v>Sales</c:v></c:tx>
            <c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:ptCount val="4"/>
              <c:lvl>
                <c:pt idx="0"><c:v>Q1</c:v></c:pt>
                <c:pt idx="1"><c:v>Q2</c:v></c:pt>
                <c:pt idx="2"><c:v>Q1</c:v></c:pt>
                <c:pt idx="3"><c:v>Q2</c:v></c:pt>
              </c:lvl>
              <c:lvl>
                <c:pt idx="0"><c:v>2024</c:v></c:pt>
                <c:pt idx="2"><c:v>2025</c:v></c:pt>
              </c:lvl>
            </c:multiLvlStrCache></c:multiLvlStrRef></c:cat>
            <c:val><c:numLit><c:ptCount val="4"/>
              <c:pt idx="0"><c:v>10</c:v></c:pt>
              <c:pt idx="1"><c:v>20</c:v></c:pt>
              <c:pt idx="2"><c:v>30</c:v></c:pt>
              <c:pt idx="3"><c:v>40</c:v></c:pt>
            </c:numLit></c:val>
          </c:ser>
        </c:barChart>
        """
    )
    chart = parse_chart_xml(xml)
    assert chart is not None
    assert chart.categories == ("2024 / Q1", "2024 / Q2", "2025 / Q1", "2025 / Q2")


def test_embedded_xlsx_fallback_when_cache_missing() -> None:
    xlsx = _make_xlsx(
        [
            ["Period", "ARR", "Churn"],
            ["2023", 1200, 50],
            ["2024", 2400, 40],
        ],
        sheet_name="Sales '24",
    )
    xml = _wrap_chart(
        """
        <c:lineChart>
          <c:ser>
            <c:tx><c:strRef><c:f>'Sales ''24'!$B$1</c:f></c:strRef></c:tx>
            <c:cat><c:strRef><c:f>'Sales ''24'!$A$2:$A$3</c:f></c:strRef></c:cat>
            <c:val><c:numRef><c:f>'Sales ''24'!$B$2:$B$3</c:f></c:numRef></c:val>
          </c:ser>
          <c:ser>
            <c:tx><c:strRef><c:f>'Sales ''24'!$C$1</c:f></c:strRef></c:tx>
            <c:val><c:numRef><c:f>'Sales ''24'!$C$2:$C$3</c:f></c:numRef></c:val>
          </c:ser>
        </c:lineChart>
        """,
        title_xml="<c:title><c:tx><c:strRef><c:f>'Sales ''24'!$B$1</c:f></c:strRef></c:tx></c:title>",
    )

    # Without embedded_xlsx, missing caches yield None
    assert parse_chart_xml(xml) is None

    # With embedded_xlsx, ranges resolve cleanly
    chart = parse_chart_xml(xml, embedded_xlsx=xlsx)
    assert chart is not None
    assert chart.title == "ARR"
    assert chart.categories == ("2023", "2024")
    assert chart.series == (
        ChartSeries("ARR", ("1200", "2400")),
        ChartSeries("Churn", ("50", "40")),
    )


def test_shared_embedded_workbook_reader_validates_and_loads_once(monkeypatch) -> None:
    import openpyxl

    from app.services.documents.charts import _EmbeddedWorkbookReader

    xlsx = _make_xlsx(
        [
            ["Period", "ARR", "Churn"],
            ["2023", 1200, 50],
            ["2024", 2400, 40],
        ],
        sheet_name="Sales '24",
    )
    xml = _wrap_chart(
        """
        <c:lineChart>
          <c:ser>
            <c:tx><c:strRef><c:f>'Sales ''24'!$B$1</c:f></c:strRef></c:tx>
            <c:cat><c:strRef><c:f>'Sales ''24'!$A$2:$A$3</c:f></c:strRef></c:cat>
            <c:val><c:numRef><c:f>'Sales ''24'!$B$2:$B$3</c:f></c:numRef></c:val>
          </c:ser>
        </c:lineChart>
        """
    )

    validate_calls = 0
    load_calls = 0
    orig_validate = _EmbeddedWorkbookReader._validate_embedded_xlsx
    orig_load = openpyxl.load_workbook

    def _counting_validate(raw: bytes) -> None:
        nonlocal validate_calls
        validate_calls += 1
        orig_validate(raw)

    def _counting_load(*args, **kwargs):
        nonlocal load_calls
        load_calls += 1
        return orig_load(*args, **kwargs)

    monkeypatch.setattr(
        _EmbeddedWorkbookReader, "_validate_embedded_xlsx", staticmethod(_counting_validate)
    )
    monkeypatch.setattr(openpyxl, "load_workbook", _counting_load)

    reader = _EmbeddedWorkbookReader(xlsx)
    try:
        for _ in range(3):
            parsed = parse_chart_xml(xml, workbook_reader=reader)
            assert parsed is not None
            assert parsed.series == (ChartSeries("ARR", ("1200", "2400")),)
    finally:
        reader.close()

    assert validate_calls == 1
    assert load_calls == 1


def test_truncation_limits_series_and_points() -> None:
    pts = "".join(f'<c:pt idx="{i}"><c:v>{i * 10}</c:v></c:pt>' for i in range(6))
    cats = "".join(f'<c:pt idx="{i}"><c:v>C{i}</c:v></c:pt>' for i in range(6))
    sers = "".join(
        f"""
        <c:ser>
          <c:tx><c:v>S{s}</c:v></c:tx>
          <c:cat><c:strLit><c:ptCount val="6"/>{cats}</c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="6"/>{pts}</c:numLit></c:val>
        </c:ser>
        """
        for s in range(5)
    )
    xml = _wrap_chart(f"<c:barChart>{sers}</c:barChart>")

    chart = parse_chart_xml(xml, max_series=2, max_points=3)
    assert chart is not None
    assert chart.truncated is True
    assert len(chart.series) == 2
    assert len(chart.categories) == 3
    assert all(len(s.values) == 3 for s in chart.series)


def test_security_rejects_xxe_dtd_and_malicious_embedded_xlsx() -> None:
    from app.services.documents.types import ZipBombError

    xxe_xml = (
        b'<?xml version="1.0"?>'
        b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
        b'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">'
        b"<c:chart><c:plotArea><c:barChart/></c:plotArea></c:chart>"
        b"</c:chartSpace>"
    )
    with pytest.raises(ZipBombError):
        parse_chart_xml(xxe_xml)

    # Malicious embedded xlsx containing DOCTYPE in workbook.xml must raise ZipBombError
    bad_xlsx_buf = io.BytesIO()
    with zipfile.ZipFile(bad_xlsx_buf, "w") as zf:
        zf.writestr("xl/workbook.xml", b"<!DOCTYPE foo><workbook/>")
    xml = _wrap_chart(
        """
        <c:barChart>
          <c:ser>
            <c:val><c:numRef><c:f>Sheet1!$A$1:$A$2</c:f></c:numRef></c:val>
          </c:ser>
        </c:barChart>
        """
    )
    with pytest.raises(ZipBombError):
        parse_chart_xml(xml, embedded_xlsx=bad_xlsx_buf.getvalue())


def test_unsupported_or_empty_chart_returns_none_and_markdown_escapes_pipes() -> None:
    assert parse_chart_xml(b"<not-a-chart/>") is None
    assert parse_chart_xml(_wrap_chart("<c:surfaceChart/>")) is None
    assert parse_chart_xml(_wrap_chart("<c:barChart/>")) is None

    chart = ChartData(
        chart_type="bar",
        title="A | B",
        categories=("Cat | 1",),
        series=(ChartSeries("Col | 1", ("Val | 1",)),),
    )
    md = render_chart_markdown(chart)
    assert "| Category | Col \\| 1 |" in md
    assert "| Cat \\| 1 | Val \\| 1 |" in md
