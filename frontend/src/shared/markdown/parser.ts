/** Pure Markdown parser with fenced code block extraction and streaming stabilization. */

import { escapeHtml } from "../../core/sanitize";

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

function splitTableRow(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let buf = "";
  let inCode = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length && inner[i + 1] === "|") {
      buf += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      buf += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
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

type CellAlign = "left" | "center" | "right";

function parseTableAlignments(sepLine: string): CellAlign[] {
  return splitTableRow(sepLine).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(":");
    const right = t.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

function alignClass(align: CellAlign | undefined): string {
  if (align === "center") return ' class="is-align-center"';
  if (align === "right") return ' class="is-align-right"';
  return "";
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
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const th = head
        .map((cell, idx) => `<th${alignClass(aligns[idx])}>${renderInline(cell)}</th>`)
        .join("");
      const body = rows
        .map((row) => {
          const cells = head
            .map(
              (_, idx) =>
                `<td${alignClass(aligns[idx])}>${renderInline(row[idx] || "")}</td>`,
            )
            .join("");
          return `<tr>${cells}</tr>`;
        })
        .join("");
      out.push(
        `<div class="msg-table-wrap"><table class="msg-table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`,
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
  text = text.replace(/(?:^|\n)#{1,6}[ \t]*$/, "");
  text = text.replace(/(?:^|\n)[ \t]*(`{1,2}|~{1,2})[ \t]*$/, "");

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

  // Mask incomplete trailing markdown links: [label](https://... -> label
  tail = tail.replace(/\[([^\]\n]+)\]\([^)\n]*$/g, "$1");

  // Auto-close single trailing inline code backtick in tail
  const singleTicks = (tail.match(/(?<!`)`(?!`)/g) || []).length;
  if (singleTicks % 2 === 1) {
    tail = tail.endsWith("`") ? tail.slice(0, -1) : `${tail}\``;
  }

  // Auto-close trailing strikethrough
  const strikes = (tail.match(/~~/g) || []).length;
  if (strikes % 2 === 1) {
    tail = tail.endsWith("~~") ? tail.slice(0, -2) : `${tail}~~`;
  }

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

function renderInline(escaped: string): string {
  const placeholders: string[] = [];
  let tokenPrefix = "\u0000MD";
  while (escaped.includes(tokenPrefix)) {
    tokenPrefix += "_";
  }
  const stash = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `${tokenPrefix}${idx}\u0000`;
  };

  let s = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    stash(`<code class="md-inline-code">${code}</code>`),
  );

  // Extract links before emphasis so `_`, `*`, and `~~` never corrupt `href`.
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g,
    (_m, label: string, url: string) =>
      stash(
        `<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`,
      ),
  );
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/~~(.+?)~~/g, "<s>$1</s>");
  s = s.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "<em>$1</em>");
  s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");

  const restoreRe = new RegExp(
    `${tokenPrefix.replace(/\u0000/g, "\\u0000")}(\\d+)\\u0000`,
    "g",
  );
  return s.replace(restoreRe, (_m, idx: string) => placeholders[Number(idx)] ?? "");
}

const TABLE_BLOCK_RE =
  /(<div class="msg-table-wrap"><table[\s\S]*?<\/table><\/div>)/;

function renderProseSegment(rawSegment: string): string[] {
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

      // Headings (# .. ######)
      const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = Math.min(heading[1].length + 1, 6);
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

      // Unordered or ordered list (with nesting & task-list items)
      if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        type ListNode = {
          ordered: boolean;
          text: string;
          task: null | "open" | "done";
          children: ListNode[];
        };
        const parseLine = (rawLine: string) => {
          const indent = rawLine.match(/^(\s*)/)?.[1].replace(/\t/g, "  ").length ?? 0;
          const t = rawLine.trim();
          const ulMatch = t.match(/^[-*]\s+(.*)$/);
          if (ulMatch) {
            const taskMatch = ulMatch[1].match(/^\[( |x|X)\]\s+(.*)$/);
            return {
              indent,
              ordered: false,
              text: taskMatch ? taskMatch[2] : ulMatch[1],
              task: taskMatch
                ? taskMatch[1].toLowerCase() === "x"
                  ? ("done" as const)
                  : ("open" as const)
                : null,
            };
          }
          const olMatch = t.match(/^\d+\.\s+(.*)$/);
          if (olMatch) {
            return { indent, ordered: true, text: olMatch[1], task: null };
          }
          return null;
        };

        const renderNodes = (nodes: ListNode[]): string => {
          if (nodes.length === 0) return "";
          const ordered = nodes[0].ordered;
          const tag = ordered ? "ol" : "ul";
          const cls = ordered ? "src-ol" : "src-ul";
          const inner = nodes
            .map((node) => {
              const nested = node.children.length > 0 ? renderNodes(node.children) : "";
              if (node.task) {
                const boxCls =
                  node.task === "done" ? "md-task-box is-checked" : "md-task-box";
                return `<li class="src-li is-task"><span class="${boxCls}" aria-hidden="true"></span><span>${renderInline(node.text)}</span>${nested}</li>`;
              }
              return `<li class="src-li">${renderInline(node.text)}${nested}</li>`;
            })
            .join("");
          return `<${tag} class="${cls}">${inner}</${tag}>`;
        };

        const root: ListNode[] = [];
        const stack: Array<{ indent: number; list: ListNode[] }> = [
          { indent: parseLine(lines[i])?.indent ?? 0, list: root },
        ];

        while (i < lines.length) {
          const parsed = parseLine(lines[i]);
          if (!parsed) break;
          const node: ListNode = {
            ordered: parsed.ordered,
            text: parsed.text,
            task: parsed.task,
            children: [],
          };
          while (stack.length > 1 && parsed.indent < stack[stack.length - 1].indent) {
            stack.pop();
          }
          const top = stack[stack.length - 1];
          if (parsed.indent > top.indent + 1 && top.list.length > 0) {
            const parent = top.list[top.list.length - 1];
            parent.children.push(node);
            stack.push({ indent: parsed.indent, list: parent.children });
          } else {
            top.list.push(node);
          }
          i += 1;
        }
        htmlBlocks.push(renderNodes(root));
        continue;
      }

      // Paragraph until next blank line or structural line
      const paraLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (
          !cur ||
          /^(?:---+|\*\*\*+|___+)$/.test(cur) ||
          /^#{1,6}\s+/.test(cur) ||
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

  return htmlBlocks;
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
  opts: { streaming?: boolean } = {},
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

    const htmlParts = renderProseSegment(proseInput);
    for (const html of htmlParts) {
      const isTable = html.startsWith('<div class="msg-table-wrap">');
      blocks.push({
        kind: "html",
        key: isTable ? `t${tableOrdinal++}` : `p${htmlOrdinal++}`,
        html,
      });
    }
  });

  return blocks;
}
