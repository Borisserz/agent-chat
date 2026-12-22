/** Safe-ish markdown → HTML (escape first). Shared by Source + chat summary. */

import { memo } from "react";
import { sanitizeHtml } from "../../lib/sanitizeHtml";

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Light markdown for Liber chat / Source pane. */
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
      const th = head.map((cell) => `<th>${cell}</th>`).join("");
      const body = rows
        .map((row) => {
          const cells = head.map((_, idx) => `<td>${row[idx] || ""}</td>`).join("");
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

/** Drop markdown code quotes from a chat answer. The words stay. */
export function unwrapAnswerTicks(raw: string): string {
  let s = (raw || "").replace(/\r\n/g, "\n");
  s = s.replace(/```[^\n`]*\n?([\s\S]*?)```/g, (_m, body: string) => body);
  s = s.replace(/`([^`\n]+)`/g, "$1");
  s = s.replace(/`+/g, "");
  return s;
}

/** A "2. Вывод" glued to the previous sentence becomes its own paragraph. */
export function spaceAnswer(raw: string): string {
  let text = (raw || "").replace(/\r\n/g, "\n");
  text = text.replace(
    /([.!?…:%»"])[ \t]+(\d{1,2})\.\s+(?=\p{L})/gu,
    "$1\n\n$2. ",
  );
  text = text.replace(/([^\n])\n(?=\d{1,2}\.\s+\p{L})/gu, "$1\n\n");
  return text;
}

/** Stabilize incomplete trailing markdown constructs during live streaming. */
export function stabilizeStreamingMd(raw: string): string {
  let text = (raw || "").replace(/\r\n/g, "\n");
  text = text.replace(/!\[[^\]]*\]\([^)\n]*$/g, "");
  text = text.replace(/!\[[^\]]*$/g, "");
  // Avoid flashing bare heading hashes ("## ") before heading text arrives.
  text = text.replace(/(?:^|\n)#{1,3}[ \t]*$/, "");
  const fenceCount = (text.match(/```/g) || []).length;
  if (fenceCount % 2 === 1) {
    return `${text}\n\`\`\``;
  }
  // Hide incomplete trailing pipe rows or an unconfirmed header.
  // A trailing newline is its own empty line — ignore it, or the header
  // stays on screen as raw pipes and then becomes a table a moment later.
  // Once the separator is present, keep the header. Removing it again
  // while the first cell is still typing unmounts the grid and the
  // header row jumps.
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
    if (isTableRow(last) && !isTableSep(last) && !isTableSep(prev) && !isTableRow(prev)) {
      lines.pop();
      continue;
    }
    break;
  }
  text = lines.join("\n");
  // Close dangling bold/inline-code in the active trailing paragraph so lines don't snap later.
  const lastBreak = text.lastIndexOf("\n\n");
  const head = lastBreak >= 0 ? text.slice(0, lastBreak + 2) : "";
  let tail = lastBreak >= 0 ? text.slice(lastBreak + 2) : text;
  if (tail.endsWith("**")) {
    // Wait for content after opening "**"
    const boldMarkers = (tail.match(/\*\*/g) || []).length;
    if (boldMarkers % 2 === 1) {
      tail = tail.slice(0, -2);
    }
  } else {
    if (tail.endsWith("*") && !tail.endsWith("**")) {
      const prevBold = (tail.slice(0, -1).match(/\*\*/g) || []).length;
      if (prevBold % 2 === 0) {
        tail = tail.slice(0, -1);
      } else {
        tail = `${tail}*`;
      }
    }
    const boldMarkers = (tail.match(/\*\*/g) || []).length;
    if (boldMarkers % 2 === 1) {
      tail = `${tail}**`;
    }
  }
  return `${head}${tail}`.trimEnd();
}

function highlightQueryHtml(html: string, query: string): string {
  if (!query.trim()) return html;
  const q = escapeHtml(query.trim());
  const re = new RegExp(
    `(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
    "gi",
  );
  // Highlight text nodes between tags only so attribute/tag names are never mutated.
  return html
    .split(/(<[^>]+>)/g)
    .map((seg) =>
      seg.startsWith("<") ? seg : seg.replace(re, '<mark class="src-hit">$1</mark>'),
    )
    .join("");
}

const TABLE_BLOCK_RE =
  /(<div class="msg-table-wrap"><table[\s\S]*?<\/table><\/div>)/;

/**
 * Tables keep an ordinal key so a new row replaces inner HTML.
 * Other blocks keep their position. A content hash remounts the sentence
 * under the grid on every token and the header above it jumps.
 */
export function markdownBlockKey(
  html: string,
  index: number,
  tableOrdinal = 0,
): string {
  if (html.startsWith('<div class="msg-table-wrap">')) return `t${tableOrdinal}`;
  return `p${index}`;
}

function classifyChunkPart(part: string): string {
  const trimmed = part.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('<div class="msg-table-wrap">')) return trimmed;
  const codeMatch = trimmed.match(/^@@CODEBLOCK(\d+)@@$/);
  if (codeMatch) return trimmed;
  if (/^<(h[2-4]|ul|pre)/.test(trimmed)) return trimmed;
  return `<p class="src-p">${trimmed.replace(/\n/g, "<br/>")}</p>`;
}

export function renderLightMdBlocks(raw: string, query = ""): string[] {
  let s = escapeHtml(spaceAnswer(raw));
  const codePlaceholders: string[] = [];
  s = s.replace(/```([\s\S]*?)```/g, (_m, code: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<pre class="src-code"><code>${code.trim()}</code></pre>`);
    return `\n\n@@CODEBLOCK${idx}@@\n\n`;
  });
  s = s.replace(/^### (.+)$/gm, '<h4 class="src-h">$1</h4>');
  s = s.replace(/^## (.+)$/gm, '<h3 class="src-h">$1</h3>');
  s = s.replace(/^# (.+)$/gm, '<h2 class="src-h">$1</h2>');
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/_([^_\n]+)_/g, "<em>$1</em>");
  s = renderTables(s);
  s = s.replace(/^- (.+)$/gm, '<li class="src-li">$1</li>');
  s = s.replace(/(?:<li class="src-li">.*<\/li>\n?)+/g, (block) => {
    return `<ul class="src-ul">${block}</ul>`;
  });

  const blocks = s
    .split(/\n{2,}/)
    .flatMap((chunk) => {
      const trimmed = chunk.trim();
      if (!trimmed) return [];
      const codeMatch = trimmed.match(/^@@CODEBLOCK(\d+)@@$/);
      if (codeMatch) {
        return [codePlaceholders[Number(codeMatch[1])] || ""];
      }
      if (!chunk.includes('<div class="msg-table-wrap">')) {
        if (/^<(h[2-4]|ul|pre)/.test(trimmed)) return [chunk];
        return [`<p class="src-p">${chunk.replace(/\n/g, "<br/>")}</p>`];
      }
      // A table glued to the sentence before or after it must be its own node.
      // One shared node is rebuilt on every streamed character and the grid flashes.
      return chunk
        .split(TABLE_BLOCK_RE)
        .map((part) => {
          const piece = classifyChunkPart(part);
          const placeholder = piece.match(/^@@CODEBLOCK(\d+)@@$/);
          if (placeholder) return codePlaceholders[Number(placeholder[1])] || "";
          return piece;
        })
        .filter(Boolean);
    });

  if (!query.trim()) return blocks;
  return blocks.map((b) => highlightQueryHtml(b, query));
}

export function renderLightMd(raw: string, query = ""): string {
  return renderLightMdBlocks(raw, query).join("");
}

const MdBlock = memo(function MdBlock({ html }: { html: string }) {
  return (
    <div
      className="msg-md-block"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }}
    />
  );
});

export function MsgMarkdown({
  text,
  streaming = false,
  className = "",
}: {
  text: string;
  streaming?: boolean;
  className?: string;
}) {
  const source = unwrapAnswerTicks(
    streaming ? stabilizeStreamingMd(text || "") : text || "",
  );
  const blocks = renderLightMdBlocks(source);
  return (
    <div
      className={`msg-body msg-md${streaming ? " is-streaming" : ""}${className ? ` ${className}` : ""}`}
    >
      {(() => {
        let tableOrdinal = 0;
        return blocks.map((html, index) => {
          const isTable = html.startsWith('<div class="msg-table-wrap">');
          const key = markdownBlockKey(html, index, isTable ? tableOrdinal++ : 0);
          return <MdBlock key={key} html={html} />;
        });
      })()}
    </div>
  );
}
