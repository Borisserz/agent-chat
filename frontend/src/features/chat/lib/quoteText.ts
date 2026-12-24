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

export function appendReusePrompt(currentDraft: string, promptText: string): string {
  const next = promptText.replace(/^\r?\n+/, "");
  if (!next.trim()) return currentDraft;
  if (currentDraft.trim().length === 0) return promptText;
  if (currentDraft.trim() === promptText.trim()) return currentDraft;
  const base = currentDraft.replace(/\s+$/, "");
  return `${base}\n\n${next}`;
}

export type PopoverBounds = {
  selectionRect: { top: number; bottom: number; left: number; width: number };
  containerRect: { top: number; bottom: number; left: number; right: number };
  viewport: { width: number; height: number };
  popoverSize: { width: number; height: number };
  gap?: number;
  margin?: number;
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
}: PopoverBounds): PopoverCoords {
  const minTop = Math.max(containerRect.top + margin, margin);
  const maxTop = Math.max(minTop, viewport.height - popoverSize.height - margin);
  const aboveTop = selectionRect.top - popoverSize.height - gap;

  let placement: "above" | "below" = "above";
  let top = aboveTop;
  if (aboveTop < minTop) {
    placement = "below";
    top = selectionRect.bottom + gap;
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
