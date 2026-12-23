/** Pure conversation context token estimator (40k default window, Cyrillic-aware). */

import type { ChatMsg } from "../../../types/chat";

const DEFAULT_CONTEXT_WINDOW_TOKENS = 40_000;

type ContextTone = "empty" | "calm" | "mid" | "high";

export type ContextEstimate = {
  tokens: number;
  chatTokens: number;
  documentTokens: number;
  maxTokens: number;
  ratio: number;
  percent: number;
  tone: ContextTone;
};

const CYRILLIC_RE = /[\u0400-\u04FF]/g;

export function estimateTextTokens(text: string): number {
  const compact = text.trim();
  if (!compact) return 0;
  const cyrillicMatches = compact.match(CYRILLIC_RE);
  const cyrillicCount = cyrillicMatches ? cyrillicMatches.length : 0;
  const otherCount = compact.length - cyrillicCount;
  // Pure ASCII stays exact (length / 4); Cyrillic averages ~2.6 chars/token.
  return Math.max(1, Math.ceil(otherCount / 4 + cyrillicCount / 2.6));
}

export function estimateMessagesTokens(msgs: ChatMsg[]): number {
  let tokens = 0;
  for (const msg of msgs) {
    if (msg.text) tokens += estimateTextTokens(msg.text);
  }
  return tokens;
}

export function buildContextEstimate(
  chatTokens: number,
  maxTokens = DEFAULT_CONTEXT_WINDOW_TOKENS,
  documentTokens = 0,
): ContextEstimate {
  const safeChat = Math.max(0, Math.round(chatTokens));
  const safeDocs = Math.max(0, Math.round(documentTokens));
  const tokens = safeChat + safeDocs;
  const safeMax = Math.max(1, maxTokens);
  const ratio = Math.min(1, tokens / safeMax);
  const percent = Math.min(100, Math.round(ratio * 100));
  let tone: ContextTone = "empty";
  if (tokens > 0) {
    if (ratio >= 0.85) tone = "high";
    else if (ratio >= 0.65) tone = "mid";
    else tone = "calm";
  }
  return {
    tokens,
    chatTokens: safeChat,
    documentTokens: safeDocs,
    maxTokens: safeMax,
    ratio,
    percent,
    tone,
  };
}

export function estimateChatContext(
  msgs: ChatMsg[],
  maxTokens = DEFAULT_CONTEXT_WINDOW_TOKENS,
  draftText = "",
): ContextEstimate {
  const tokens = estimateMessagesTokens(msgs) + (draftText ? estimateTextTokens(draftText) : 0);
  return buildContextEstimate(tokens, maxTokens);
}
