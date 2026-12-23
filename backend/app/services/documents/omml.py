"""OMML (Office Math Markup Language) to LaTeX converter."""

from __future__ import annotations

from lxml import etree

from .utils import xml_local_name as _local

_M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
_NS = {"m": _M}
_NARY_CHARS = {"∑": r"\sum", "∏": r"\prod", "∫": r"\int", "∬": r"\iint", "∮": r"\oint"}
_CONTAINER_TAGS = frozenset(
    ("r", "e", "num", "den", "sup", "sub", "deg", "lim", "oMath", "oMathPara")
)
_SKIP_PROPS = frozenset(
    ("rPr", "ctrlPr", "fPr", "dPr", "radPr", "naryPr", "mPr", "oMathParaPr", "accPr", "barPr", "boxPr")
)
_ACC_COMMANDS = {
    "^": r"\hat",
    "\u0302": r"\hat",
    "\u02c6": r"\hat",
    "¯": r"\overline",
    "\u0304": r"\overline",
    "\u203e": r"\overline",
    "~": r"\tilde",
    "\u0303": r"\tilde",
    "\u02dc": r"\tilde",
    "˙": r"\dot",
    "\u0307": r"\dot",
    "¨": r"\ddot",
    "\u0308": r"\ddot",
    "\u20d7": r"\vec",
    "→": r"\vec",
}


def _mq(name: str) -> str:
    return f"{{{_M}}}{name}"


def omml_fallback_text(node: etree._Element) -> str:
    """Extract concatenated m:t text as a safe fallback for unsupported OMML constructs."""
    return "".join(t.text or "" for t in node.iter(_mq("t")))


def _escape_delim(ch: str) -> str:
    return ch.replace("{", r"\{").replace("}", r"\}")


def _child_latex(node: etree._Element, path: str) -> str:
    child = node.find(path, _NS)
    return omml_to_latex(child) if child is not None else ""


def omml_to_latex(node: etree._Element) -> str:
    """Recursively convert an OMML element to LaTeX while preserving Unicode/Cyrillic text."""
    tag = _local(node.tag)
    if tag == "t":
        return node.text or ""
    if tag in _CONTAINER_TAGS:
        return "".join(omml_to_latex(c) for c in node if _local(c.tag) not in _SKIP_PROPS)
    if tag == "f":
        return f"\\frac{{{_child_latex(node, 'm:num')}}}{{{_child_latex(node, 'm:den')}}}"
    if tag == "sSup":
        return f"{{{_child_latex(node, 'm:e')}}}^{{{_child_latex(node, 'm:sup')}}}"
    if tag == "sSub":
        return f"{{{_child_latex(node, 'm:e')}}}_{{{_child_latex(node, 'm:sub')}}}"
    if tag == "sSubSup":
        return (
            f"{{{_child_latex(node, 'm:e')}}}"
            f"_{{{_child_latex(node, 'm:sub')}}}"
            f"^{{{_child_latex(node, 'm:sup')}}}"
        )
    if tag == "rad":
        deg_txt = _child_latex(node, "m:deg").strip()
        e_txt = _child_latex(node, "m:e")
        return f"\\sqrt[{deg_txt}]{{{e_txt}}}" if deg_txt else f"\\sqrt{{{e_txt}}}"
    if tag == "nary":
        chr_el = node.find("m:naryPr/m:chr", _NS)
        op_char = chr_el.get(_mq("val"), "∫") if chr_el is not None else "∫"
        parts = [_NARY_CHARS.get(op_char, op_char)]
        if (sub := _child_latex(node, "m:sub").strip()):
            parts.append(f"_{{{sub}}}")
        if (sup := _child_latex(node, "m:sup").strip()):
            parts.append(f"^{{{sup}}}")
        if node.find("m:e", _NS) is not None:
            parts.append(f" {_child_latex(node, 'm:e')}")
        return "".join(parts)
    if tag == "d":
        beg_el = node.find("m:dPr/m:begChr", _NS)
        end_el = node.find("m:dPr/m:endChr", _NS)
        sep_el = node.find("m:dPr/m:sepChr", _NS)
        beg = _escape_delim(beg_el.get(_mq("val"), "(") if beg_el is not None else "(")
        end = _escape_delim(end_el.get(_mq("val"), ")") if end_el is not None else ")")
        sep_raw = sep_el.get(_mq("val"), "|") if sep_el is not None else "|"
        sep_escaped = _escape_delim(sep_raw)
        if sep_escaped == "":
            joiner = ""
        elif sep_escaped == ",":
            joiner = ", "
        else:
            joiner = f" {sep_escaped} "
        inner = joiner.join(omml_to_latex(e) for e in node.findall("m:e", _NS))
        return f"{beg}{inner}{end}"
    if tag == "m":
        rows = [
            " & ".join(omml_to_latex(e).strip() for e in mr.findall("m:e", _NS))
            for mr in node.findall("m:mr", _NS)
        ]
        return r"\begin{matrix} " + r" \\ ".join(rows) + r" \end{matrix}"
    if tag in ("limLow", "limUpp"):
        sep = "_" if tag == "limLow" else "^"
        return f"{_child_latex(node, 'm:e')}{sep}{{{_child_latex(node, 'm:lim')}}}"
    if tag == "acc":
        chr_el = node.find("m:accPr/m:chr", _NS)
        acc_char = (chr_el.get(_mq("val")) if chr_el is not None else None) or "\u0302"
        cmd = _ACC_COMMANDS.get(acc_char, r"\hat")
        return f"{cmd}{{{_child_latex(node, 'm:e')}}}"
    if tag == "bar":
        pos_el = node.find("m:barPr/m:pos", _NS)
        pos = pos_el.get(_mq("val"), "top") if pos_el is not None else "top"
        cmd = r"\underline" if pos == "bot" else r"\overline"
        return f"{cmd}{{{_child_latex(node, 'm:e')}}}"
    if tag == "box":
        return _child_latex(node, "m:e")
    if tag.endswith("Pr"):
        return ""
    child_text = "".join(omml_to_latex(c) for c in node)
    return child_text if child_text else omml_fallback_text(node)


def render_omml(node: etree._Element) -> str:
    """Safely render an OMML node to LaTeX, falling back to plain m:t text on error."""
    try:
        latex = omml_to_latex(node).strip()
    except Exception:
        latex = ""
    return latex or omml_fallback_text(node).strip()
