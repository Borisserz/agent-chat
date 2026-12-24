/** Pure helpers for the left ThreadJumpRail navigator. */

import type { ChatMsg } from "../../../types/chat";

export const MIN_RAIL_TURNS = 4;
export const MIN_RAIL_STAGE_WIDTH = 860;
export const TURN_SNIPPET_MAX_CHARS = 50;

export type ThreadTurn = {
  id: string;
  index: number;
  snippet: string;
};

export function formatTurnSnippet(
  msg: Pick<ChatMsg, "text" | "attachments">,
  maxChars: number = TURN_SNIPPET_MAX_CHARS,
): string {
  const normalized = (msg.text || "").replace(/\s+/g, " ").trim();
  const base = normalized || msg.attachments?.[0]?.original_filename || "Вложение";
  if (base.length <= maxChars) return base;
  return `${base.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function extractUserTurns(msgs: ChatMsg[]): ThreadTurn[] {
  const turns: ThreadTurn[] = [];
  for (const msg of msgs) {
    if (msg.role !== "user") continue;
    turns.push({
      id: msg.id,
      index: turns.length + 1,
      snippet: formatTurnSnippet(msg),
    });
  }
  return turns;
}
