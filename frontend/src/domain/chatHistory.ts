/** Local browser storage for chat list, folders, and chat transcripts. */

import type { ChatMsg } from "./chatTypes";
import {
  getBrowserStorage,
  readStorageJson,
  removeStorage,
  STORAGE_KEYS,
  writeStorageJson,
} from "../shared/storage";

export type HistoryItem = {
  id: string;
  title: string;
  savedAt: number;
  pinned?: boolean;
  folderId?: string | null;
};

export type HistoryFolder = {
  id: string;
  name: string;
  createdAt: number;
};

const HISTORY_KEY = STORAGE_KEYS.chatHistory;
const FOLDERS_KEY = STORAGE_KEYS.chatFolders;

function msgKey(chatId: string): string {
  return `${STORAGE_KEYS.chatMessagesPrefix}${chatId}`;
}

export function historyInFolder(
  items: HistoryItem[],
  folderId: string,
): HistoryItem[] {
  return items.filter((h) => h.folderId === folderId);
}

function sortHistory(list: HistoryItem[]): HistoryItem[] {
  return [...list].sort((a, b) => {
    const ap = a.pinned ? 1 : 0;
    const bp = b.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return (b.savedAt || 0) - (a.savedAt || 0);
  });
}

export function loadHistory(): HistoryItem[] {
  const list = readStorageJson<HistoryItem[] | null>(
    HISTORY_KEY,
    null,
    getBrowserStorage("local"),
  );
  if (!Array.isArray(list)) return [];
  return sortHistory(
    list.map((h) => ({
      id: String(h.id),
      title: String(h.title || "Новый чат"),
      savedAt: Number(h.savedAt || Date.now()),
      pinned: Boolean(h.pinned),
      folderId: h.folderId || null,
    })),
  );
}

function writeHistory(list: HistoryItem[]): HistoryItem[] {
  const next = sortHistory(list);
  writeStorageJson(HISTORY_KEY, next, getBrowserStorage("local"));
  return next;
}

export function deriveChatTitle(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (!oneLine) return "Новый чат";
  if (oneLine.length <= 48) return oneLine;
  return `${oneLine.slice(0, 47).trimEnd()}…`;
}

export function upsertHistoryItem(item: {
  id: string;
  title?: string;
  savedAt?: number;
}): HistoryItem[] {
  const prev = loadHistory();
  const existing = prev.find((h) => h.id === item.id);
  const merged: HistoryItem = {
    id: item.id,
    title: item.title || existing?.title || "Новый чат",
    savedAt: item.savedAt ?? Date.now(),
    pinned: existing?.pinned ?? false,
    folderId: existing?.folderId ?? null,
  };
  const rest = prev.filter((h) => h.id !== item.id);
  return writeHistory([merged, ...rest]);
}

export function togglePinHistory(chatId: string): HistoryItem[] {
  const prev = loadHistory();
  const next = prev.map((h) =>
    h.id === chatId ? { ...h, pinned: !h.pinned } : h,
  );
  return writeHistory(next);
}

export function moveHistoryToFolder(
  chatId: string,
  folderId: string | null,
): HistoryItem[] {
  const next = loadHistory().map((h) =>
    h.id === chatId ? { ...h, folderId } : h,
  );
  return writeHistory(next);
}

export function removeHistory(chatId: string): HistoryItem[] {
  const id = chatId.trim();
  if (!id) return loadHistory();
  removeStorage(msgKey(id), getBrowserStorage("local"));
  return writeHistory(loadHistory().filter((h) => h.id !== id));
}

export function loadFolders(): HistoryFolder[] {
  const list = readStorageJson<HistoryFolder[] | null>(
    FOLDERS_KEY,
    null,
    getBrowserStorage("local"),
  );
  return Array.isArray(list)
    ? [...list].sort((a, b) => a.name.localeCompare(b.name, "ru"))
    : [];
}

function writeFolders(list: HistoryFolder[]): HistoryFolder[] {
  const next = [...list].sort((a, b) => a.name.localeCompare(b.name, "ru"));
  writeStorageJson(FOLDERS_KEY, next, getBrowserStorage("local"));
  return next;
}

export function createFolder(name: string): HistoryFolder[] {
  const trimmed = name.trim().slice(0, 40);
  if (!trimmed) return loadFolders();
  const folders = loadFolders();
  if (folders.some((f) => f.name.toLowerCase() === trimmed.toLowerCase())) {
    return folders;
  }
  const folder: HistoryFolder = {
    id: `fld_${Date.now().toString(36)}`,
    name: trimmed,
    createdAt: Date.now(),
  };
  return writeFolders([...folders, folder]);
}

export function renameFolder(id: string, name: string): HistoryFolder[] {
  const trimmed = name.trim().slice(0, 40);
  if (!trimmed) return loadFolders();
  return writeFolders(
    loadFolders().map((f) => (f.id === id ? { ...f, name: trimmed } : f)),
  );
}

export function deleteFolder(id: string): {
  folders: HistoryFolder[];
  history: HistoryItem[];
} {
  const folders = writeFolders(loadFolders().filter((f) => f.id !== id));
  const history = writeHistory(
    loadHistory().map((h) =>
      h.folderId === id ? { ...h, folderId: null } : h,
    ),
  );
  return { folders, history };
}

export function saveChatMessages(chatId: string, msgs: ChatMsg[]): void {
  if (!chatId) return;
  const serializable = msgs.map((m) => ({
    ...m,
    pending: false,
    streaming: false,
  }));
  writeStorageJson(msgKey(chatId), serializable, getBrowserStorage("local"));
}

export function loadChatMessages(chatId: string): ChatMsg[] {
  if (!chatId) return [];
  const list = readStorageJson<ChatMsg[] | null>(
    msgKey(chatId),
    null,
    getBrowserStorage("local"),
  );
  return Array.isArray(list) ? list : [];
}
