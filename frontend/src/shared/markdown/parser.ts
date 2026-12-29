/** Marked-based GFM Markdown parser with code-block extraction and streaming stabilization. */

import { Marked, type Token, type Tokens } from "marked";
import { FEATURES } from "../../core/config";
import { escapeHtml, isSafeDocumentImageSrc } from "../../core/sanitize";
import { matchInlineMath, renderMathExpression } from "./math";

export type ParsedTableData = {
  headers: string[];
  align: Array<"left" | "center" | "right" | null>;
  rows: string[][];
  incomplete?: boolean;
};

export type MarkdownBlock =
  | {
      kind: "code";
      key: string;
      language: string;
      code: string;
      incomplete?: boolean;
    }
  | {
      kind: "html";
      key: string;
      html: string;
      table?: ParsedTableData;
      copyText?: string;
      mathLatex?: string;
    };

const HTML_ENTITY_MAP: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&nbsp;": " ",
  "&amp;": "&",
};

/** Convert rendered inline/block HTML into clean plain text without requiring a DOM. */
export function htmlToPlainText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<\/p>\s*<p\b[^>]*>/gi, "\n\n")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(
      /&(?:lt|gt|quot|#39|#x27|nbsp|amp);/gi,
      (entity) => HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity,
    )
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeTsvCell(html: string): string {
  const plain = htmlToPlainText(html);
  if (/[\t\n\r"]/.test(plain)) {
    return `"${plain.replace(/"/g, '""')}"`;
  }
  return plain;
}

/** Serialize parsed table cells as Excel-ready TSV, omitting all-empty header rows. */
export function tableDataToTsv(table: ParsedTableData): string {
  const lines: string[] = [];
  const headerCells = table.headers.map(escapeTsvCell);
  if (headerCells.some((cell) => cell.length > 0)) {
    lines.push(headerCells.join("\t"));
  }
  for (const row of table.rows) {
    lines.push(table.headers.map((_, idx) => escapeTsvCell(row[idx] ?? "")).join("\t"));
  }
  return lines.join("\n");
}

let activeTableCapture: ParsedTableData | null = null;

function alignClass(align: Tokens.TableCell["align"]): string {
  if (align === "center") return ' class="is-align-center"';
  if (align === "right") return ' class="is-align-right"';
  return "";
}

const SAFE_DOC_INLINE_TAG_RE = /^(?:<br\s*\/?>|<\/?(?:sup|sub|b|i)>)$/i;
const HTML_COMMENT_RE = /^<!--[\s\S]*?-->$/;
const CALLOUT_HEADER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([^\n]*))?(?:\n([\s\S]*))?$/i;

const CALLOUT_META: Record<string, { cls: string; label: string }> = {
  NOTE: { cls: "is-note", label: "Примечание" },
  TIP: { cls: "is-tip", label: "Совет" },
  IMPORTANT: { cls: "is-note", label: "Важно" },
  WARNING: { cls: "is-warn", label: "Внимание" },
  CAUTION: { cls: "is-danger", label: "Осторожно" },
};

function isSafeLinkUrl(href: string | null | undefined): href is string {
  return typeof href === "string" && /^(?:https?:\/\/|mailto:)/i.test(href.trim());
}

const docMarkerBlock = {
  name: "docMarker",
  level: "block" as const,
  start(src: string) {
    return src.match(/^ {0,3}<!--\s*(?:page|slide|sheet):/im)?.index;
  },
  tokenizer(src: string) {
    const match = src.match(
      /^ {0,3}<!--\s*(page|slide|sheet)\s*:\s*([^\n]*?)\s*-->[ \t]*(?:\n+|$)/i,
    );
    if (!match) return undefined;
    return {
      type: "docMarker",
      raw: match[0],
      kind: match[1].toLowerCase(),
      value: match[2].trim(),
    };
  },
  renderer(token: Tokens.Generic) {
    const value = escapeHtml(String(token.value || ""));
    if (!value) return "";
    if (token.kind === "slide") {
      return `<div class="doc-page-break" aria-label="Слайд ${value}"><span class="doc-page-label">Слайд ${value}</span></div>`;
    }
    if (token.kind === "sheet") {
      return `<div class="doc-page-break is-sheet" aria-label="Лист: ${value}"><span class="doc-page-label">Лист: ${value}</span></div>`;
    }
    return `<div class="doc-page-break" aria-label="Страница ${value}"><span class="doc-page-label">Стр. ${value}</span></div>`;
  },
};

const mathBlockExt = {
  name: "mathBlock",
  level: "block" as const,
  start(src: string) {
    return src.match(/^ {0,3}\$\$/m)?.index;
  },
  tokenizer(src: string) {
    const single = src.match(/^ {0,3}\$\$([^\n]+?)\$\$[ \t]*(?:\n+|$)/);
    if (single && single[1].trim()) {
      return { type: "mathBlock", raw: single[0], text: single[1] };
    }
    const multi = src.match(/^ {0,3}\$\$[ \t]*\n([\s\S]*?)\n {0,3}\$\$[ \t]*(?:\n+|$)/);
    if (multi && multi[1].trim()) {
      return { type: "mathBlock", raw: multi[0], text: multi[1] };
    }
    return undefined;
  },
  renderer(token: Tokens.Generic) {
    return renderMathExpression(String(token.text || ""), true);
  },
};

const mathInlineExt = {
  name: "mathInline",
  level: "inline" as const,
  start(src: string) {
    for (let i = 0; i < src.length; i += 1) {
      if (src[i] === "$" && src[i - 1] !== "\\") return i;
    }
    return undefined;
  },
  tokenizer(src: string) {
    const match = matchInlineMath(src);
    if (!match) return undefined;
    return { type: "mathInline", raw: match.raw, text: match.text };
  },
  renderer(token: Tokens.Generic) {
    return renderMathExpression(String(token.text || ""), false);
  },
};

function createMarkedInstance(allowDocumentImages: boolean, documentId?: string): Marked {
  const instance = new Marked({ gfm: true, breaks: true });
  instance.use({
    extensions: allowDocumentImages
      ? [docMarkerBlock, mathBlockExt, mathInlineExt]
      : [mathBlockExt, mathInlineExt],
  });
  instance.use({
    renderer: {
      heading(this, { tokens, depth }: Tokens.Heading) {
        const level = Math.min(depth + 1, 6);
        return `<h${level} class="src-h">${this.parser.parseInline(tokens)}</h${level}>`;
      },
      paragraph(this, { tokens }: Tokens.Paragraph) {
        if (allowDocumentImages) {
          const nonSpace = tokens.filter((t) => !(t.type === "text" && !t.raw.trim()));
          if (nonSpace.length === 1 && nonSpace[0].type === "image") {
            const rendered = this.image(nonSpace[0] as Tokens.Image);
            if (rendered.startsWith("<figure")) return rendered;
          }
        }
        return `<p class="src-p">${this.parser.parseInline(tokens)}</p>`;
      },
      blockquote(this, { tokens }: Tokens.Blockquote) {
        if (tokens.length > 0 && tokens[0].type === "paragraph") {
          const firstP = tokens[0] as Tokens.Paragraph;
          const match = firstP.text.match(CALLOUT_HEADER_RE);
          if (match) {
            const meta = CALLOUT_META[match[1].toUpperCase()];
            const title = match[2]?.trim() || meta.label;
            const inlineRest = match[3] ?? "";
            const firstBody = inlineRest ? this.parser.parse(instance.lexer(inlineRest)) : "";
            const restBody = tokens.length > 1 ? this.parser.parse(tokens.slice(1)) : "";
            return `<div class="doc-callout ${meta.cls}"><div class="doc-callout-title"><span>${escapeHtml(title)}</span></div><div class="doc-callout-body">${firstBody}${restBody}</div></div>`;
          }
        }
        return `<blockquote class="md-quote">${this.parser.parse(tokens)}</blockquote>`;
      },
      hr() {
        return '<hr class="md-hr" />';
      },
      list(this, token: Tokens.List) {
        const tag = token.ordered ? "ol" : "ul";
        const cls = token.ordered ? "src-ol" : "src-ul";
        const body = token.items.map((item) => this.listitem(item)).join("");
        return `<${tag} class="${cls}">${body}</${tag}>`;
      },
      listitem(this, item: Tokens.ListItem) {
        // Split nested lists out so task-list text wraps cleanly next to its checkbox.
        let inlineHtml = "";
        let nestedHtml = "";
        for (const t of item.tokens) {
          if (t.type === "list") {
            nestedHtml += this.parser.parse([t]);
          } else if (t.type === "text") {
            inlineHtml +=
              "tokens" in t && t.tokens
                ? this.parser.parseInline(t.tokens)
                : escapeHtml(t.text);
          } else if (t.type === "paragraph") {
            inlineHtml += this.parser.parseInline((t as Tokens.Paragraph).tokens);
          } else if (t.type !== "checkbox") {
            inlineHtml += this.parser.parse([t]);
          }
        }
        if (item.task) {
          const boxCls = item.checked ? "md-task-box is-checked" : "md-task-box";
          return `<li class="src-li is-task"><span class="${boxCls}" aria-hidden="true"></span><span>${inlineHtml}</span>${nestedHtml}</li>`;
        }
        return `<li class="src-li">${inlineHtml}${nestedHtml}</li>`;
      },
      table(this, token: Tokens.Table) {
        const align: Array<"left" | "center" | "right" | null> = token.header.map(
          (_, idx) => token.align[idx] ?? null,
        );
        const headers = token.header.map((cell) => this.parser.parseInline(cell.tokens));
        const rows = token.rows.map((row) =>
          token.header.map((_, idx) =>
            row[idx] ? this.parser.parseInline(row[idx].tokens) : "",
          ),
        );
        activeTableCapture = { headers, align, rows };
        const head = headers
          .map((cellHtml, idx) => `<th${alignClass(align[idx])}>${cellHtml}</th>`)
          .join("");
        const body = rows
          .map((rowCells) => {
            const cells = rowCells
              .map((cellHtml, idx) => `<td${alignClass(align[idx])}>${cellHtml}</td>`)
              .join("");
            return `<tr>${cells}</tr>`;
          })
          .join("");
        return `<div class="msg-table-wrap"><table class="msg-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
      },
      codespan({ text }: Tokens.Codespan) {
        return `<code class="md-inline-code">${escapeHtml(text)}</code>`;
      },
      del(this, { tokens }: Tokens.Del) {
        return `<s>${this.parser.parseInline(tokens)}</s>`;
      },
      link(this, { href, title, tokens }: Tokens.Link) {
        const label = this.parser.parseInline(tokens);
        if (!isSafeLinkUrl(href)) {
          return escapeHtml(`[${tokens.map((t) => t.raw).join("")}](${href || ""})`);
        }
        const safeHref = href.trim();
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        const externalAttrs = /^https?:\/\//i.test(safeHref)
          ? ' target="_blank" rel="noopener noreferrer"'
          : "";
        return `<a class="md-link" href="${escapeHtml(safeHref)}"${titleAttr}${externalAttrs}>${label}</a>`;
      },
      image({ href, text, title }: Tokens.Image) {
        if (allowDocumentImages && isSafeDocumentImageSrc(href, documentId)) {
          const trimmed = href.trim();
          const resolvedSrc =
            FEATURES.apiBaseUrl && trimmed.startsWith("/api/documents/")
              ? `${FEATURES.apiBaseUrl}${trimmed}`
              : trimmed;
          const safeSrc = escapeHtml(resolvedSrc);
          const safeAlt = escapeHtml(text || "");
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
          const caption = safeAlt ? `<figcaption class="md-doc-caption">${safeAlt}</figcaption>` : "";
          return `<figure class="md-doc-figure"><img class="md-doc-img" src="${safeSrc}" alt="${safeAlt}" loading="lazy"${titleAttr} />${caption}</figure>`;
        }
        return escapeHtml(text || "");
      },
      html({ text }: Tokens.HTML | Tokens.Tag) {
        if (allowDocumentImages) {
          const trimmed = text.trim();
          if (HTML_COMMENT_RE.test(trimmed)) return "";
          if (SAFE_DOC_INLINE_TAG_RE.test(trimmed)) return text;
        }
        return escapeHtml(text);
      },
    },
  });
  return instance;
}

const markedInstance = createMarkedInstance(false);
const documentMarkedInstance = createMarkedInstance(true);

function escapeInlineCodePipes(line: string): string {
  let out = "";
  let inCode = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      out += ch + line[i + 1];
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      out += ch;
      continue;
    }
    out += ch === "|" && inCode ? "\\|" : ch;
  }
  return out;
}

function isTableSepLine(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

/** Escape unescaped `|` inside backtick code spans on GFM table rows (common LLM output). */
function normalizeTableCodePipes(src: string): string {
  if (!src.includes("|") || !src.includes("`")) return src;
  const lines = src.split("\n");
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let inTable = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inFence) {
      const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (open && !(open[1][0] === "`" && line.slice(open[0].length).includes("`"))) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        inTable = false;
        continue;
      }
    } else {
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        inFence = false;
      }
      continue;
    }

    if (inTable) {
      if (line.includes("|") && line.trim()) {
        lines[i] = escapeInlineCodePipes(line);
      } else {
        inTable = false;
      }
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
      lines[i] = escapeInlineCodePipes(line);
      inTable = true;
      i += 1;
    }
  }
  return lines.join("\n");
}

function isUnclosedFence(token: Tokens.Code): boolean {
  if (token.codeBlockStyle === "indented") return false;
  const openMatch = token.raw.match(/^ {0,3}(`{3,}|~{3,})/);
  if (!openMatch) return false;
  const marker = openMatch[1];
  const lines = token.raw.replace(/\n+$/, "").split("\n");
  if (lines.length < 2) return true;
  const closeRe = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`);
  return !closeRe.test(lines[lines.length - 1]);
}

const PARTIAL_TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?(?:\s*\|\s*:?-{0,}:?)*\s*\|?\s*$/;
const MATH_FENCE_LINE_RE = /^ {0,3}\$\$[ \t]*$/;
const SINGLE_LINE_MATH_RE = /^ {0,3}\$\$([^\n]+?)\$\$[ \t]*$/;
const PARTIAL_CLOSING_DOLLAR_RE = /^ {0,3}\$[ \t]*$/;
const OPEN_SINGLE_LINE_MATH_RE = /^ {0,3}\$\$(.+)$/;
const UNESCAPED_DOUBLE_DOLLAR_RE = /(?:^|[^\\])(?:\\\\)*\$\$/;

function stabilizeUnclosedMathBlock(suffix: string): { handled: boolean; text: string } {
  const lines = suffix.split("\n");
  let openIdx = -1;
  let openInlineContent = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (MATH_FENCE_LINE_RE.test(line)) {
      if (openIdx === -1) {
        openIdx = i;
        openInlineContent = "";
      } else {
        openIdx = -1;
        openInlineContent = "";
      }
      continue;
    }
    if (openIdx === -1 && /^ {0,3}\$\$/.test(line)) {
      if (SINGLE_LINE_MATH_RE.test(line)) {
        continue;
      }
      const openMatch = line.match(OPEN_SINGLE_LINE_MATH_RE);
      if (openMatch && !UNESCAPED_DOUBLE_DOLLAR_RE.test(openMatch[1])) {
        openIdx = i;
        openInlineContent = openMatch[1];
      }
    }
  }

  if (openIdx === -1) {
    return { handled: false, text: suffix };
  }

  const before = lines.slice(0, openIdx).join("\n");
  const trailingLines = lines.slice(openIdx + 1);

  if (openInlineContent) {
    if (trailingLines.length === 0) {
      let body = openInlineContent;
      if (body.endsWith("$") && !body.endsWith("\\$")) {
        body = body.slice(0, -1);
      }
      if (!body.trim()) {
        return { handled: true, text: before.trimEnd() };
      }
      return {
        handled: true,
        text: `${before ? `${before}\n` : ""}$$${body}$$`,
      };
    }
    if (PARTIAL_CLOSING_DOLLAR_RE.test(trailingLines[trailingLines.length - 1])) {
      trailingLines.pop();
    }
    const body = [openInlineContent, ...trailingLines].join("\n");
    if (!body.trim()) {
      return { handled: true, text: before.trimEnd() };
    }
    return {
      handled: true,
      text: `${before ? `${before}\n` : ""}$$\n${body}\n$$`,
    };
  }

  if (
    trailingLines.length > 0 &&
    PARTIAL_CLOSING_DOLLAR_RE.test(trailingLines[trailingLines.length - 1])
  ) {
    trailingLines.pop();
  }
  const body = trailingLines.join("\n");
  if (!body.trim()) {
    return { handled: true, text: before.trimEnd() };
  }
  return {
    handled: true,
    text: `${before ? `${before}\n` : ""}$$\n${body}\n$$`,
  };
}

function stabilizeProseForStream(raw: string): string {
  let text = raw
    .replace(/!\[[^\]]*\]\([^)\n]*$/g, "")
    .replace(/!\[[^\]]*$/g, "")
    .replace(/(?:^|\n)#{1,6}[ \t]*$/, "")
    .replace(/(?:^|\n)[ \t]*(`{1,2}|~{1,2})[ \t]*$/, "")
    .replace(/(?:^|\n)[ \t]*\${1,2}[ \t]*$/, "");

  const hadTrailingNewline = /\n[ \t]*$/.test(text);
  const lines = text.split("\n");
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }

  let paraStart = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim() === "") {
      paraStart = i + 1;
      break;
    }
  }

  let sepIdx = -1;
  for (let i = paraStart + 1; i < lines.length; i += 1) {
    if (isTableSepLine(lines[i])) {
      sepIdx = i;
      break;
    }
  }

  if (sepIdx !== -1) {
    const lastIdx = lines.length - 1;
    if (lastIdx === sepIdx) {
      if (!hadTrailingNewline) {
        lines.length = sepIdx - 1;
      }
    } else if (!hadTrailingNewline) {
      const isPipedTable = lines[sepIdx - 1].trimStart().startsWith("|");
      const last = lines[lastIdx];
      if (isPipedTable ? last.trimStart().startsWith("|") : last.includes("|")) {
        lines.pop();
      }
    }
  } else {
    while (lines.length > paraStart) {
      const last = lines[lines.length - 1];
      if (last.trimStart().startsWith("|")) {
        lines.pop();
        continue;
      }
      if (
        !hadTrailingNewline &&
        lines.length - 1 > paraStart &&
        lines[lines.length - 2].includes("|") &&
        PARTIAL_TABLE_SEP_RE.test(last)
      ) {
        lines.pop();
        continue;
      }
      break;
    }
  }
  text = lines.join("\n");

  const lastBreak = text.lastIndexOf("\n\n");
  const head = lastBreak >= 0 ? text.slice(0, lastBreak + 2) : "";
  let tail = lastBreak >= 0 ? text.slice(lastBreak + 2) : text;

  tail = tail.replace(/\[([^\]\n]+)\]\([^)\n]*$/g, "$1");

  // Only auto-close single inline backtick when it sits on the current final line.
  const lastNl = tail.lastIndexOf("\n");
  const finalLine = lastNl >= 0 ? tail.slice(lastNl + 1) : tail;
  const singleTicks = (finalLine.match(/(?<!`)`(?!`)/g) || []).length;
  if (singleTicks % 2 === 1) {
    tail = tail.endsWith("`") ? tail.slice(0, -1) : `${tail}\``;
  }

  const strikes = (tail.match(/~~/g) || []).length;
  if (strikes % 2 === 1) {
    tail = tail.endsWith("~~") ? tail.slice(0, -2) : `${tail}~~`;
  }

  if (tail.endsWith("**")) {
    if ((tail.match(/\*\*/g) || []).length % 2 === 1) {
      tail = tail.slice(0, -2);
    }
  } else {
    if (tail.endsWith("*") && !tail.endsWith("**")) {
      const prevBold = (tail.slice(0, -1).match(/\*\*/g) || []).length;
      tail = prevBold % 2 === 0 ? tail.slice(0, -1) : `${tail}*`;
    }
    if ((tail.match(/\*\*/g) || []).length % 2 === 1) {
      tail = `${tail}**`;
    }
  }
  return `${head}${tail}`.trimEnd();
}

function stabilizeTrailingProse(normalized: string): string {
  const initialTokens = markedInstance.lexer(normalized);
  const last = initialTokens[initialTokens.length - 1];
  if (last && last.type === "code" && isUnclosedFence(last as Tokens.Code)) {
    return normalized;
  }

  // Stabilize only text after the last completed fenced code or display math block.
  let prefixLen = 0;
  for (let i = initialTokens.length - 1; i >= 0; i -= 1) {
    if (initialTokens[i].type === "code" || initialTokens[i].type === "mathBlock") {
      prefixLen = initialTokens
        .slice(0, i + 1)
        .reduce((acc, tok) => acc + tok.raw.length, 0);
      break;
    }
  }
  const prefix = normalized.slice(0, prefixLen);
  const suffix = normalized.slice(prefixLen);
  const unclosedMath = stabilizeUnclosedMathBlock(suffix);
  if (unclosedMath.handled) {
    return `${prefix}${unclosedMath.text}`;
  }
  return `${prefix}${stabilizeProseForStream(suffix)}`;
}

export function parseMarkdownBlocks(
  raw: string,
  opts: { streaming?: boolean; allowDocumentImages?: boolean; documentId?: string } = {},
): MarkdownBlock[] {
  const normalized = (raw || "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const renderer = opts.allowDocumentImages
    ? opts.documentId !== undefined
      ? createMarkedInstance(true, opts.documentId)
      : documentMarkedInstance
    : markedInstance;
  const stabilized = opts.streaming ? stabilizeTrailingProse(normalized) : normalized;
  const input = normalizeTableCodePipes(stabilized);
  const tokens: Token[] = renderer.lexer(input);
  const blocks: MarkdownBlock[] = [];
  let tableOrdinal = 0;
  let codeOrdinal = 0;
  let htmlOrdinal = 0;

  for (const token of tokens) {
    if (token.type === "space") continue;
    if (token.type === "code") {
      const codeTok = token as Tokens.Code;
      blocks.push({
        kind: "code",
        key: `c${codeOrdinal++}`,
        language: codeTok.lang || "",
        code: codeTok.text,
        incomplete: Boolean(opts.streaming && isUnclosedFence(codeTok)),
      });
      continue;
    }
    let html = "";
    let tableData: ParsedTableData | undefined;
    activeTableCapture = null;
    try {
      html = renderer.parser([token]).trim();
      if (token.type === "table" && activeTableCapture !== null) {
        tableData = activeTableCapture;
      }
    } finally {
      activeTableCapture = null;
    }
    if (!html) continue;
    const copyText = token.type === "blockquote" ? htmlToPlainText(html) : "";
    const mathLatex =
      token.type === "mathBlock" ? String((token as Tokens.Generic).text || "").trim() : "";
    blocks.push({
      kind: "html",
      key: token.type === "table" ? `t${tableOrdinal++}` : `p${htmlOrdinal++}`,
      html,
      ...(tableData ? { table: tableData } : {}),
      ...(copyText ? { copyText } : {}),
      ...(mathLatex ? { mathLatex } : {}),
    });
  }

  if (opts.streaming && blocks.length > 0 && !/\n[ \t]*\n[ \t]*$/.test(normalized)) {
    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock.kind === "html" && lastBlock.table) {
      lastBlock.table = { ...lastBlock.table, incomplete: true };
    }
  }

  return blocks;
}
