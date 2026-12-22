/** Pure conversation context token estimator (40k default window). */

import type { ChatMsg } from "./chatTypes";

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 40_000;

export type ContextTone = "empty" | "calm" | "mid" | "high";

export type ContextEstimate = {
  tokens: number;
  maxTokens: number;
  ratio: number;
  percent: number;
  tone: ContextTone;
};

function estimateTextTokens(text: string): number {
  const compact = text.trim();
  if (!compact) return 0;
  return Math.max(1, Math.ceil(compact.length / 4));
}

export function estimateChatContext(
  msgs: ChatMsg[],
  maxTokens = DEFAULT_CONTEXT_WINDOW_TOKENS,
): ContextEstimate {
  const safeMax = Math.max(1, maxTokens);
  let tokens = 0;
  for (const msg of msgs) {
    if (msg.text) {
      tokens += estimateTextTokens(msg.text);
    }
  }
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
    maxTokens: safeMax,
    ratio,
    percent,
    tone,
  };
}
