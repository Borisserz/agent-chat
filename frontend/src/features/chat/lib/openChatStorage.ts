/** Which chat the desk should show after a reload. */

import {
  getBrowserStorage,
  readStorage,
  removeStorage,
  STORAGE_KEYS,
  writeStorage,
} from "../../../core/storage";

function openChatKey(userId?: string | null): string {
  const id = (userId || "").trim();
  return id ? `${STORAGE_KEYS.openChat}.${id}` : STORAGE_KEYS.openChat;
}

export function rememberOpenChat(chatId: string, userId?: string | null): void {
  const id = chatId.trim();
  if (!id) return;
  writeStorage(openChatKey(userId), id, getBrowserStorage("local"));
  removeStorage(STORAGE_KEYS.chatFresh, getBrowserStorage("session"));
}

export function clearOpenChat(userId?: string | null): void {
  removeStorage(openChatKey(userId), getBrowserStorage("local"));
  writeStorage(STORAGE_KEYS.chatFresh, "1", getBrowserStorage("session"));
}

export function loadOpenChat(userId?: string | null): string {
  if (readStorage(STORAGE_KEYS.chatFresh, getBrowserStorage("session")) === "1") {
    return "";
  }
  return (readStorage(openChatKey(userId), getBrowserStorage("local")) || "").trim();
}
