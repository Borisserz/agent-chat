/** Pure Markdown blockquote and composer draft append helpers. */

export function formatAsBlockquote(rawText: string): string {
  const normalized = rawText.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  const lines = normalized.split("\n");
  const quoted = lines.map((line) => (line.trim().length === 0 ? ">" : `> ${line}`)).join("\n");
  return `${quoted}\n\n`;
}

export function appendQuoteToDraft(currentDraft: string, rawSelection: string): string {
  const block = formatAsBlockquote(rawSelection);
  if (!block) return currentDraft;
  if (currentDraft.trim().length === 0) return block;
  const base = currentDraft.replace(/\s+$/, "");
  return `${base}\n\n${block}`;
}

export function composeMessageWithQuote(quote: string, draft: string): string {
  const block = formatAsBlockquote(quote);
  if (!block) return draft;
  const trimmedDraft = draft.trim();
  if (!trimmedDraft) return block.trimEnd();
  return `${block}${trimmedDraft}`;
}

export function appendReusePrompt(currentDraft: string, promptText: string): string {
  const next = promptText.replace(/^\r?\n+/, "");
  if (!next.trim()) return currentDraft;
  if (currentDraft.trim().length === 0) return promptText;
  if (currentDraft.trim() === promptText.trim()) return currentDraft;
  const base = currentDraft.replace(/\s+$/, "");
  return `${base}\n\n${next}`;
}

export function mergeQueuedIntoDraft(
  existingDraft: string,
  existingQuote: string,
  queued: { draft: string; quote: string },
): { draft: string; quote: string } {
  if (existingDraft.trim() === "" && existingQuote.trim() === "") {
    return { draft: queued.draft, quote: queued.quote };
  }
  const queuedComposed = composeMessageWithQuote(queued.quote, queued.draft);
  return {
    draft: appendReusePrompt(existingDraft, queuedComposed),
    quote: existingQuote,
  };
}

export type UserMessageSegment =
  | { kind: "quote"; text: string }
  | { kind: "text"; text: string };

const BLOCKQUOTE_LINE_RE = /^>[ \t]?(.*)$/;

function trimBlankEdgeLines(lines: string[], start: boolean, end: boolean): string[] {
  let lo = 0;
  let hi = lines.length;
  if (start) {
    while (lo < hi && lines[lo].trim().length === 0) lo += 1;
  }
  if (end) {
    while (hi > lo && lines[hi - 1].trim().length === 0) hi -= 1;
  }
  return lines.slice(lo, hi);
}

export function parseUserMessageSegments(rawText: string): UserMessageSegment[] {
  const normalized = rawText.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (!lines.some((line) => BLOCKQUOTE_LINE_RE.test(line))) {
    return [{ kind: "text", text: normalized }];
  }

  type RawSegment = { kind: "quote" | "text"; lines: string[] };
  const raw: RawSegment[] = [];

  for (const line of lines) {
    const quoteMatch = BLOCKQUOTE_LINE_RE.exec(line);
    const kind: "quote" | "text" = quoteMatch ? "quote" : "text";
    const content = quoteMatch ? quoteMatch[1] : line;
    const prev = raw[raw.length - 1];
    if (prev && prev.kind === kind) {
      prev.lines.push(content);
    } else {
      raw.push({ kind, lines: [content] });
    }
  }

  // Drop empty/bare blockquote runs first and merge adjacent text runs so internal spacing holds.
  type MergedSegment = RawSegment & { trimStart?: boolean; trimEnd?: boolean };
  const merged: MergedSegment[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const seg = raw[i];
    if (seg.kind === "quote") {
      const trimmed = trimBlankEdgeLines(seg.lines, true, true);
      if (trimmed.length === 0) continue;
      merged.push({ kind: "quote", lines: trimmed });
      continue;
    }
    const adjPrevQuote = i > 0 && raw[i - 1].kind === "quote";
    const adjNextQuote = i < raw.length - 1 && raw[i + 1].kind === "quote";
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === "text") {
      prev.lines.push(...seg.lines);
      prev.trimEnd = adjNextQuote;
    } else {
      merged.push({ kind: "text", lines: [...seg.lines], trimStart: adjPrevQuote, trimEnd: adjNextQuote });
    }
  }

  const segments: UserMessageSegment[] = [];
  for (const seg of merged) {
    if (seg.kind === "quote") {
      segments.push({ kind: "quote", text: seg.lines.join("\n") });
      continue;
    }
    const trimmed = trimBlankEdgeLines(seg.lines, Boolean(seg.trimStart), Boolean(seg.trimEnd));
    const text = trimmed.join("\n");
    if (text.trim().length === 0) continue;
    segments.push({ kind: "text", text });
  }

  return segments.length > 0 ? segments : [{ kind: "text", text: normalized }];
}

export function formatUserFoldPreview(rawText: string, maxChars = 140): string {
  const cleaned = rawText
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const match = BLOCKQUOTE_LINE_RE.exec(line);
      return match ? match[1] : line;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars)).trimEnd()}…`;
}

export type PopoverBounds = {
  selectionRect: { top: number; bottom: number; left: number; width: number };
  containerRect: { top: number; bottom: number; left: number; right: number };
  viewport: { width: number; height: number };
  popoverSize: { width: number; height: number };
  gap?: number;
  margin?: number;
  preferBelow?: boolean;
};

export type PopoverCoords = {
  top: number;
  left: number;
  placement: "above" | "below";
};

export function computeQuotePopoverCoords({
  selectionRect,
  containerRect,
  viewport,
  popoverSize,
  gap = 8,
  margin = 8,
  preferBelow = false,
}: PopoverBounds): PopoverCoords {
  const minTop = Math.max(containerRect.top + margin, margin);
  const maxTop = Math.max(minTop, viewport.height - popoverSize.height - margin);
  const aboveTop = selectionRect.top - popoverSize.height - gap;
  const belowTop = selectionRect.bottom + gap;

  let placement: "above" | "below";
  let top: number;
  if (preferBelow) {
    if (belowTop <= maxTop) {
      placement = "below";
      top = belowTop;
    } else {
      placement = "above";
      top = aboveTop;
    }
  } else if (aboveTop < minTop) {
    placement = "below";
    top = belowTop;
  } else {
    placement = "above";
    top = aboveTop;
  }
  top = Math.min(Math.max(top, margin), maxTop);

  const centerX = selectionRect.left + selectionRect.width / 2;
  const minLeft = Math.max(containerRect.left + margin, margin);
  const maxLeft = Math.max(
    minLeft,
    Math.min(containerRect.right, viewport.width) - popoverSize.width - margin,
  );
  const left = Math.min(Math.max(centerX - popoverSize.width / 2, minLeft), maxLeft);

  return { top, left, placement };
}
