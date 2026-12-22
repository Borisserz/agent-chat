/** Pure Markdown parser with fenced code block extraction and streaming stabilization. */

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
      isTable?: boolean;
    };

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Drop markdown code quotes when plain text preview is explicitly needed. */
export function unwrapAnswerTicks(raw: string): string {
  let s = (raw || "").replace(/\r\n/g, "\n");
  s = s.replace(/```[^\n`]*\n?([\s\S]*?)```/g, (_m, body: string) => body);
  s = s.replace(/`([^`\n]+)`/g, "$1");
  s = s.replace(/`+/g, "");
  return s;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function finishPipeRow(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || /\|\s*$/.test(trimmed)) return line;
  const pipes = trimmed.match(/\|/g);
  if (!pipes || pipes.length < 2) return line;
  return `${trimmed} |`;
}

function isTableRow(line: string): boolean {
  return /^\s*\|.+\|\s*$/.test(line);
}

function isTableSep(line: string): boolean {
  return /^\s*\|[\s:|-]+\|\s*$/.test(line) && line.includes("-");
}

function renderTables(src: string): string {
  const lines = src.split("\n").map(finishPipeRow);
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (
      isTableRow(lines[i]) &&
      i + 1 < lines.length &&
      isTableSep(lines[i + 1])
    ) {
      const head = splitTableRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const th = head.map((cell) => `<th>${renderInline(cell)}</th>`).join("");
      const body = rows
        .map((row) => {
          const cells = head
            .map((_, idx) => `<td>${renderInline(row[idx] || "")}</td>`)
            .join("");
          return `<tr>${cells}</tr>`;
        })
        .join("");
      out.push(
        `<div class="msg-table-wrap"><table class="msg-table" style="--msg-cols:${head.length}"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`,
      );
      continue;
    }
    out.push(lines[i]);
    i += 1;
  }
  return out.join("\n");
}

function stabilizeProseForStream(raw: string): string {
  let text = raw;
  text = text.replace(/!\[[^\]]*\]\([^)\n]*$/g, "");
  text = text.replace(/!\[[^\]]*$/g, "");
  text = text.replace(/(?:^|\n)#{1,4}[ \t]*$/, "");

  const lines = text.split("\n");
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  while (lines.length > 0) {
    const last = lines[lines.length - 1];
    const prev = lines.length >= 2 ? lines[lines.length - 2] : "";
    if (/^\s*\|/.test(last) && !isTableRow(last)) {
      lines.pop();
      continue;
    }
    if (
      isTableRow(last) &&
      !isTableSep(last) &&
      !isTableSep(prev) &&
      !isTableRow(prev)
    ) {
      lines.pop();
      continue;
    }
    break;
  }
  text = lines.join("\n");

  const lastBreak = text.lastIndexOf("\n\n");
  const head = lastBreak >= 0 ? text.slice(0, lastBreak + 2) : "";
  let tail = lastBreak >= 0 ? text.slice(lastBreak + 2) : text;

  if (tail.endsWith("**")) {
    const boldMarkers = (tail.match(/\*\*/g) || []).length;
    if (boldMarkers % 2 === 1) {
      tail = tail.slice(0, -2);
    }
  } else {
    if (tail.endsWith("*") && !tail.endsWith("**")) {
      const prevBold = (tail.slice(0, -1).match(/\*\*/g) || []).length;
      tail = prevBold % 2 === 0 ? tail.slice(0, -1) : `${tail}*`;
    }
    const boldMarkers = (tail.match(/\*\*/g) || []).length;
    if (boldMarkers % 2 === 1) {
      tail = `${tail}**`;
    }
  }
  return `${head}${tail}`.trimEnd();
}

export function stabilizeStreamingMd(raw: string): string {
  const normalized = (raw || "").replace(/\r\n/g, "\n");
  const fenceCount = (normalized.match(/```/g) || []).length;
  if (fenceCount % 2 === 1) {
    return `${normalized}\n\`\`\``;
  }
  return stabilizeProseForStream(normalized);
}

function renderInline(escaped: string): string {
  const inlineCode: string[] = [];
  let s = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = inlineCode.length;
    inlineCode.push(`<code class="md-inline-code">${code}</code>`);
    return `@@INLINECODE${idx}@@`;
  });

  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a class="md-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/~~(.+?)~~/g, "<s>$1</s>");
  s = s.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "<em>$1</em>");
  s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");

  return s.replace(
    /@@INLINECODE(\d+)@@/g,
    (_m, idx: string) => inlineCode[Number(idx)] ?? "",
  );
}

function highlightQueryHtml(html: string, query: string): string {
  if (!query.trim()) return html;
  const q = escapeHtml(query.trim());
  const re = new RegExp(
    `(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
    "gi",
  );
  return html
    .split(/(<[^>]+>)/g)
    .map((seg) =>
      seg.startsWith("<") ? seg : seg.replace(re, '<mark class="src-hit">$1</mark>'),
    )
    .join("");
}

const TABLE_BLOCK_RE =
  /(<div class="msg-table-wrap"><table[\s\S]*?<\/table><\/div>)/;

function renderProseSegment(rawSegment: string, query = ""): string[] {
  let s = escapeHtml(rawSegment);
  s = renderTables(s);

  // Split out table blocks before running line-level prose transforms.
  const parts = s.split(TABLE_BLOCK_RE);
  const htmlBlocks: string[] = [];

  for (const part of parts) {
    const trimmedPart = part.trim();
    if (!trimmedPart) continue;
    if (trimmedPart.startsWith('<div class="msg-table-wrap">')) {
      htmlBlocks.push(trimmedPart);
      continue;
    }

    const lines = trimmedPart.split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        htmlBlocks.push('<hr class="md-hr" />');
        i += 1;
        continue;
      }

      // Headings (# .. ####)
      const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        const level = Math.min(heading[1].length + 1, 5);
        const tag = `h${level}`;
        const content = renderInline(heading[2]);
        htmlBlocks.push(`<${tag} class="src-h">${content}</${tag}>`);
        i += 1;
        continue;
      }

      // Blockquote (escaped '&gt;')
      if (trimmed.startsWith("&gt;")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith("&gt;")) {
          quoteLines.push(lines[i].trim().replace(/^&gt;\s?/, ""));
          i += 1;
        }
        const inner = renderInline(quoteLines.join("<br/>"));
        htmlBlocks.push(`<blockquote class="md-quote">${inner}</blockquote>`);
        continue;
      }

      // Unordered list (- or *)
      if (/^[-*]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^[-*]\s+/, "");
          items.push(`<li class="src-li">${renderInline(itemText)}</li>`);
          i += 1;
        }
        htmlBlocks.push(`<ul class="src-ul">${items.join("")}</ul>`);
        continue;
      }

      // Ordered list (1. )
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^\d+\.\s+/, "");
          items.push(`<li class="src-li">${renderInline(itemText)}</li>`);
          i += 1;
        }
        htmlBlocks.push(`<ol class="src-ol">${items.join("")}</ol>`);
        continue;
      }

      // Paragraph until next blank line or structural line
      const paraLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (
          !cur ||
          /^(?:---+|\*\*\*+|___+)$/.test(cur) ||
          /^#{1,4}\s+/.test(cur) ||
          cur.startsWith("&gt;") ||
          /^[-*]\s+/.test(cur) ||
          /^\d+\.\s+/.test(cur)
        ) {
          break;
        }
        paraLines.push(lines[i]);
        i += 1;
      }
      if (paraLines.length > 0) {
        const content = renderInline(paraLines.join("\n")).replace(/\n/g, "<br/>");
        htmlBlocks.push(`<p class="src-p">${content}</p>`);
      }
    }
  }

  return query ? htmlBlocks.map((b) => highlightQueryHtml(b, query)) : htmlBlocks;
}

type RawSegment =
  | { kind: "prose"; text: string }
  | { kind: "code"; language: string; code: string; incomplete: boolean };

function splitFencedSegments(text: string): RawSegment[] {
  const lines = text.split("\n");
  const segments: RawSegment[] = [];
  let proseBuf: string[] = [];
  let inCode = false;
  let fenceChar = "`";
  let fenceLen = 3;
  let codeLang = "";
  let codeBuf: string[] = [];

  const flushProse = () => {
    if (proseBuf.length > 0) {
      segments.push({ kind: "prose", text: proseBuf.join("\n") });
      proseBuf = [];
    }
  };

  for (const line of lines) {
    if (!inCode) {
      const openMatch = line.match(/^\s*(`{3,}|~{3,})([^\n]*)$/);
      if (openMatch) {
        flushProse();
        inCode = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        codeLang = openMatch[2].trim();
        codeBuf = [];
        continue;
      }
      proseBuf.push(line);
    } else {
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        segments.push({
          kind: "code",
          language: codeLang,
          code: codeBuf.join("\n"),
          incomplete: false,
        });
        inCode = false;
        codeLang = "";
        codeBuf = [];
        continue;
      }
      codeBuf.push(line);
    }
  }

  if (inCode) {
    segments.push({
      kind: "code",
      language: codeLang,
      code: codeBuf.join("\n"),
      incomplete: true,
    });
  } else {
    flushProse();
  }

  return segments;
}

export function parseMarkdownBlocks(
  raw: string,
  opts: { streaming?: boolean; query?: string } = {},
): MarkdownBlock[] {
  const normalized = (raw || "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const segments = splitFencedSegments(normalized);
  const blocks: MarkdownBlock[] = [];
  let tableOrdinal = 0;
  let codeOrdinal = 0;
  let htmlOrdinal = 0;

  segments.forEach((segment, segIdx) => {
    if (segment.kind === "code") {
      blocks.push({
        kind: "code",
        key: `c${codeOrdinal++}`,
        language: segment.language,
        code: segment.code,
        incomplete: Boolean(opts.streaming && segment.incomplete),
      });
      return;
    }

    const isLastSegment = segIdx === segments.length - 1;
    const proseInput =
      opts.streaming && isLastSegment
        ? stabilizeProseForStream(segment.text)
        : segment.text;

    const htmlParts = renderProseSegment(proseInput, opts.query);
    for (const html of htmlParts) {
      const isTable = html.startsWith('<div class="msg-table-wrap">');
      blocks.push({
        kind: "html",
        key: isTable ? `t${tableOrdinal++}` : `p${htmlOrdinal++}`,
        html,
        isTable,
      });
    }
  });

  return blocks;
}
