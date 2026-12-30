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

// Fixed-point weights matching backend estimate_document_tokens: 52 units = 1 token.
const UNITS_PER_TOKEN = 52;

function charUnits(code: number): number {
  // Digits and ASCII punctuation are usually one token each.
  if (
    (code >= 33 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  ) {
    return UNITS_PER_TOKEN;
  }
  if (code >= 0x0400 && code <= 0x052f) return 20;
  return 13;
}

export function estimateTextTokens(text: string): number {
  const compact = text.trim();
  if (!compact) return 0;
  let units = 0;
  for (const char of compact) {
    units += charUnits(char.charCodeAt(0));
  }
  return Math.ceil(units / UNITS_PER_TOKEN);
}

/** Document budget left after history and the reply reserve, matching the backend. */
export function turnDocumentBudget(
  configuredBudget: number,
  window: number,
  usedTokens: number,
  messageCount: number,
): number {
  const reserve = Math.max(0, Math.min(4096, Math.floor(window / 10)));
  const overhead = 128 + 8 * (messageCount + 2);
  return Math.max(0, Math.min(configuredBudget, window - reserve - overhead - usedTokens));
}

export function estimateMessagesTokens(msgs: ChatMsg[]): number {
  let tokens = 0;
  for (const msg of msgs) {
    if (msg.text) tokens += estimateTextTokens(msg.text);
  }
  return tokens;
}

/**
 * Local size of the prompt that the last provider count measured.
 * The newest assistant reply is not part of that prompt.
 */
export function estimateMeasuredPromptTokens(
  msgs: ChatMsg[],
  personalPromptTokens = 0,
): number {
  const last = msgs[msgs.length - 1];
  const measured = last?.role === "bot" ? msgs.slice(0, -1) : msgs;
  return estimateMessagesTokens(measured) + Math.max(0, personalPromptTokens);
}

/**
 * Keep the provider prompt size and add only the local growth since that measurement.
 * A larger local history estimate must not replace the real prompt count.
 */
export function projectContextTokens(
  serverPromptTokens: number | null,
  localTokens: number,
  baselineLocalTokens: number | null,
): number {
  const local = Math.max(0, localTokens);
  if (serverPromptTokens == null || baselineLocalTokens == null) return local;
  const growth = Math.max(0, local - Math.max(0, baselineLocalTokens));
  return Math.max(0, serverPromptTokens) + growth;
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
