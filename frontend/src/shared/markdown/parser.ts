/** Marked-based GFM Markdown parser with code-block extraction and streaming stabilization. */

import { Marked, type Token, type Tokens } from "marked";
import { escapeHtml, isSafeDocumentImageSrc } from "../../core/sanitize";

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
    };

function alignClass(align: Tokens.TableCell["align"]): string {
  if (align === "center") return ' class="is-align-center"';
  if (align === "right") return ' class="is-align-right"';
  return "";
}

const SAFE_DOC_INLINE_TAG_RE = /^(?:<br\s*\/?>|<\/?(?:sup|sub)>)$/i;

function isSafeHttpUrl(href: string | null | undefined): href is string {
  return typeof href === "string" && /^https?:\/\//i.test(href.trim());
}

function createMarkedInstance(allowDocumentImages: boolean): Marked {
  const instance = new Marked({ gfm: true, breaks: true });
  instance.use({
    renderer: {
      heading(this, { tokens, depth }: Tokens.Heading) {
        const level = Math.min(depth + 1, 6);
        return `<h${level} class="src-h">${this.parser.parseInline(tokens)}</h${level}>`;
      },
      paragraph(this, { tokens }: Tokens.Paragraph) {
        return `<p class="src-p">${this.parser.parseInline(tokens)}</p>`;
      },
      blockquote(this, { tokens }: Tokens.Blockquote) {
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
        const head = token.header
          .map(
            (cell, idx) =>
              `<th${alignClass(token.align[idx])}>${this.parser.parseInline(cell.tokens)}</th>`,
          )
          .join("");
        const body = token.rows
          .map((row) => {
            const cells = token.header
              .map(
                (_, idx) =>
                  `<td${alignClass(token.align[idx])}>${
                    row[idx] ? this.parser.parseInline(row[idx].tokens) : ""
                  }</td>`,
              )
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
        if (!isSafeHttpUrl(href)) {
          return escapeHtml(`[${tokens.map((t) => t.raw).join("")}](${href || ""})`);
        }
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        return `<a class="md-link" href="${escapeHtml(href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`;
      },
      image({ href, text, title }: Tokens.Image) {
        if (allowDocumentImages && isSafeDocumentImageSrc(href)) {
          const safeSrc = escapeHtml(href.trim());
          const safeAlt = escapeHtml(text || "");
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
          const caption = safeAlt ? `<figcaption class="md-doc-caption">${safeAlt}</figcaption>` : "";
          return `<figure class="md-doc-figure"><img class="md-doc-img" src="${safeSrc}" alt="${safeAlt}" loading="lazy"${titleAttr} />${caption}</figure>`;
        }
        return escapeHtml(text || "");
      },
      html({ text }: Tokens.HTML | Tokens.Tag) {
        if (allowDocumentImages && SAFE_DOC_INLINE_TAG_RE.test(text.trim())) {
          return text;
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

function isPipeRow(line: string): boolean {
  return /^\s*\|.+\|\s*$/.test(line);
}

function isPipeSep(line: string): boolean {
  return /^\s*\|[\s:|-]+\|\s*$/.test(line) && line.includes("-");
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

function stabilizeProseForStream(raw: string): string {
  let text = raw
    .replace(/!\[[^\]]*\]\([^)\n]*$/g, "")
    .replace(/!\[[^\]]*$/g, "")
    .replace(/(?:^|\n)#{1,6}[ \t]*$/, "")
    .replace(/(?:^|\n)[ \t]*(`{1,2}|~{1,2})[ \t]*$/, "");

  const lines = text.split("\n");
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  while (lines.length > 0) {
    const last = lines[lines.length - 1];
    const prev = lines.length >= 2 ? lines[lines.length - 2] : "";
    if (/^\s*\|/.test(last) && !isPipeRow(last)) {
      lines.pop();
      continue;
    }
    if (isPipeRow(last) && !isPipeSep(last) && !isPipeSep(prev) && !isPipeRow(prev)) {
      lines.pop();
      continue;
    }
    break;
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

  // Stabilize only text after the last completed fenced code block.
  let prefixLen = 0;
  for (let i = initialTokens.length - 1; i >= 0; i -= 1) {
    if (initialTokens[i].type === "code") {
      prefixLen = initialTokens
        .slice(0, i + 1)
        .reduce((acc, tok) => acc + tok.raw.length, 0);
      break;
    }
  }
  const prefix = normalized.slice(0, prefixLen);
  const suffix = normalized.slice(prefixLen);
  return `${prefix}${stabilizeProseForStream(suffix)}`;
}

export function parseMarkdownBlocks(
  raw: string,
  opts: { streaming?: boolean; allowDocumentImages?: boolean } = {},
): MarkdownBlock[] {
  const normalized = (raw || "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const renderer = opts.allowDocumentImages ? documentMarkedInstance : markedInstance;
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
    const html = renderer.parser([token]).trim();
    if (!html) continue;
    blocks.push({
      kind: "html",
      key: token.type === "table" ? `t${tableOrdinal++}` : `p${htmlOrdinal++}`,
      html,
    });
  }

  return blocks;
}
