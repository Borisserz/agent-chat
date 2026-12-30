/** In-thread find engine: pure match finder + non-mutating CSS Custom Highlight API bridge. */

export const FIND_HIGHLIGHT_NAME = "thread-find";
export const FIND_ACTIVE_HIGHLIGHT_NAME = "thread-find-active";

const SKIP_ANCESTOR_SELECTOR = [
  "button",
  "script",
  "style",
  "noscript",
  "svg",
  "input",
  "textarea",
  ".msg-actions",
  ".md-code-head",
  ".msg-intent-summary",
  ".empty-hero",
].join(", ");

export type TextMatchSpan = {
  start: number;
  end: number;
};

export type ThreadFindDomMatch = {
  node: Text;
  start: number;
  end: number;
  messageId: string | null;
  detailsEl: HTMLDetailsElement | null;
};

export function findTextMatches(text: string, query: string): TextMatchSpan[] {
  if (!text || !query || query.trim().length === 0) return [];
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase();
  const needleLen = needle.length;
  if (needleLen === 0) return [];

  const spans: TextMatchSpan[] = [];
  let offset = 0;
  while (offset <= haystack.length - needleLen) {
    const idx = haystack.indexOf(needle, offset);
    if (idx === -1) break;
    const start = Math.min(idx, text.length);
    const end = Math.min(idx + needleLen, text.length);
    if (end > start) {
      spans.push({ start, end });
    }
    offset = idx + needleLen;
  }
  return spans;
}

export function indexOfMatchInMessage(
  matches: Array<{ messageId: string | null }>,
  messageId: string | null,
): number {
  if (!messageId) return -1;
  return matches.findIndex((match) => match.messageId === messageId);
}

export function stepMatchIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) {
    return delta > 0 ? 0 : total - 1;
  }
  return (current + delta + total) % total;
}

export function formatMatchCounter(activeIndex: number, total: number, hasQuery: boolean): string {
  if (!hasQuery) return "";
  if (total <= 0) return "Нет совпадений";
  const clamped = Math.min(Math.max(activeIndex, 0), total - 1);
  return `${clamped + 1} / ${total}`;
}

export function collectDomMatches(root: HTMLElement, query: string): ThreadFindDomMatch[] {
  if (!query || query.trim().length === 0) return [];
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const value = node.nodeValue;
      if (!value || value.length === 0) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest(SKIP_ANCESTOR_SELECTOR)) return NodeFilter.FILTER_REJECT;
      if (!parent.closest("[data-msg-row]")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const matches: ThreadFindDomMatch[] = [];
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const spans = findTextMatches(textNode.data, query);
    if (spans.length > 0) {
      const parent = textNode.parentElement;
      const rowEl = parent?.closest<HTMLElement>("[data-msg-id]") ?? null;
      const detailsEl = parent?.closest<HTMLDetailsElement>("details.msg-intent-fold") ?? null;
      const messageId = rowEl?.getAttribute("data-msg-id") ?? null;
      for (const span of spans) {
        matches.push({
          node: textNode,
          start: span.start,
          end: span.end,
          messageId,
          detailsEl,
        });
      }
    }
    current = walker.nextNode();
  }
  return matches;
}

type HighlightRegistryLike = {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => boolean;
};

type HighlightCtorLike = new (...ranges: AbstractRange[]) => unknown;

function getHighlightApi(): {
  registry: HighlightRegistryLike;
  HighlightCtor: HighlightCtorLike;
} | null {
  if (typeof CSS === "undefined") return null;
  const cssAny = CSS as unknown as { highlights?: HighlightRegistryLike };
  const highlightCtor = (globalThis as unknown as { Highlight?: HighlightCtorLike }).Highlight;
  if (!cssAny.highlights || typeof highlightCtor !== "function") return null;
  return { registry: cssAny.highlights, HighlightCtor: highlightCtor };
}

export function isCssHighlightSupported(): boolean {
  return getHighlightApi() !== null;
}

const FIND_MARKER_ATTR = "data-thread-find-marker";

let markerMatch: ThreadFindDomMatch | null = null;
let markerScroller: HTMLElement | null = null;

function markerHost(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.body;
}

function clearFindMarkers(): void {
  markerHost()
    ?.querySelectorAll(`[${FIND_MARKER_ATTR}]`)
    .forEach((node) => node.remove());
}

function paintFindMarkers(): void {
  clearFindMarkers();
  const host = markerHost();
  const match = markerMatch;
  if (!host || !match?.node.isConnected) return;
  const maxLen = match.node.data.length;
  const start = Math.min(Math.max(0, match.start), maxLen);
  const end = Math.min(Math.max(start, match.end), maxLen);
  if (end <= start) return;
  const range = match.node.ownerDocument.createRange();
  range.setStart(match.node, start);
  range.setEnd(match.node, end);
  for (const rect of range.getClientRects()) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    const marker = match.node.ownerDocument.createElement("div");
    marker.setAttribute(FIND_MARKER_ATTR, "");
    marker.className = "thread-find-marker";
    marker.style.left = `${rect.left}px`;
    marker.style.top = `${rect.top}px`;
    marker.style.width = `${rect.width}px`;
    marker.style.height = `${rect.height}px`;
    host.appendChild(marker);
  }
}

function onMarkerViewportChange(): void {
  if (markerMatch) paintFindMarkers();
}

export function clearFindMarker(): void {
  markerMatch = null;
  if (markerScroller) {
    markerScroller.removeEventListener("scroll", onMarkerViewportChange);
    markerScroller = null;
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("resize", onMarkerViewportChange);
  }
  clearFindMarkers();
}

export function showFindMarker(match: ThreadFindDomMatch | null): void {
  clearFindMarker();
  if (!match?.node.isConnected) return;
  markerMatch = match;
  markerScroller = match.node.parentElement?.closest<HTMLElement>(".messages") ?? null;
  markerScroller?.addEventListener("scroll", onMarkerViewportChange, { passive: true });
  window.addEventListener("resize", onMarkerViewportChange);
  paintFindMarkers();
}

export function clearFindHighlights(): void {
  clearFindMarker();
  const api = getHighlightApi();
  if (!api) return;
  try {
    api.registry.delete(FIND_HIGHLIGHT_NAME);
    api.registry.delete(FIND_ACTIVE_HIGHLIGHT_NAME);
  } catch {
    // Ignore browser registry edge cases.
  }
}

export function applyFindHighlights(matches: ThreadFindDomMatch[], activeIndex: number): boolean {
  const api = getHighlightApi();
  if (!api) return false;
  if (matches.length === 0) {
    clearFindHighlights();
    return true;
  }

  const passiveRanges: Range[] = [];
  const activeRanges: Range[] = [];

  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    if (!match.node.isConnected) continue;
    const maxLen = match.node.data.length;
    const start = Math.min(Math.max(0, match.start), maxLen);
    const end = Math.min(Math.max(start, match.end), maxLen);
    if (end <= start) continue;

    const range = match.node.ownerDocument.createRange();
    range.setStart(match.node, start);
    range.setEnd(match.node, end);
    if (i === activeIndex) {
      activeRanges.push(range);
    } else {
      passiveRanges.push(range);
    }
  }

  try {
    if (passiveRanges.length > 0) {
      api.registry.set(FIND_HIGHLIGHT_NAME, new api.HighlightCtor(...passiveRanges));
    } else {
      api.registry.delete(FIND_HIGHLIGHT_NAME);
    }
    if (activeRanges.length > 0) {
      api.registry.set(FIND_ACTIVE_HIGHLIGHT_NAME, new api.HighlightCtor(...activeRanges));
    } else {
      api.registry.delete(FIND_ACTIVE_HIGHLIGHT_NAME);
    }
    return true;
  } catch {
    clearFindHighlights();
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
  );
}

function scrollMatchRangeToCenter(match: ThreadFindDomMatch): void {
  if (!match.node.isConnected) return;
  const maxLen = match.node.data.length;
  const start = Math.min(Math.max(0, match.start), maxLen);
  const end = Math.min(Math.max(start, match.end), maxLen);
  if (end <= start) return;

  const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
  const scroller = match.node.parentElement?.closest<HTMLElement>(".messages") ?? null;
  const range = match.node.ownerDocument.createRange();
  range.setStart(match.node, start);
  range.setEnd(match.node, end);
  const rect = range.getBoundingClientRect();

  if (scroller && (rect.width > 0 || rect.height > 0)) {
    const scrollerRect = scroller.getBoundingClientRect();
    const targetTop =
      scroller.scrollTop +
      (rect.top - scrollerRect.top) -
      scroller.clientHeight / 2 +
      rect.height / 2;
    scroller.scrollTo({ top: Math.max(0, targetTop), behavior });
    return;
  }

  match.node.parentElement?.scrollIntoView({ block: "center", behavior });
}

export function revealDomMatch(match: ThreadFindDomMatch): void {
  if (!match.node.isConnected) return;
  const openedNow = Boolean(match.detailsEl && !match.detailsEl.open);
  if (match.detailsEl && !match.detailsEl.open) {
    match.detailsEl.open = true;
  }
  if (openedNow && typeof window !== "undefined") {
    window.requestAnimationFrame(() => {
      scrollMatchRangeToCenter(match);
      showFindMarker(match);
    });
  } else {
    scrollMatchRangeToCenter(match);
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => showFindMarker(match));
    } else {
      showFindMarker(match);
    }
  }
}
