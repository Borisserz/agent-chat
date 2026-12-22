/** Which chat the desk should show after a reload. */

import {
  getBrowserStorage,
  readStorage,
  removeStorage,
  STORAGE_KEYS,
  writeStorage,
} from "../shared/storage";

const KEY = STORAGE_KEYS.openChat;
const FRESH = STORAGE_KEYS.chatFresh;

export function rememberOpenChat(chatId: string): void {
  const id = chatId.trim();
  if (!id) return;
  writeStorage(KEY, id, getBrowserStorage("local"));
  removeStorage(FRESH, getBrowserStorage("session"));
}

export function clearOpenChat(): void {
  removeStorage(KEY, getBrowserStorage("local"));
  writeStorage(FRESH, "1", getBrowserStorage("session"));
}

export function loadOpenChat(): string {
  if (readStorage(FRESH, getBrowserStorage("session")) === "1") {
    return "";
  }
  return (readStorage(KEY, getBrowserStorage("local")) || "").trim();
}
