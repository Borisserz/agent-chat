/** Per-chat composer draft storage backed by sessionStorage with safe error handling. */

import {
  getBrowserStorage,
  readStorage,
  removeStorage,
  writeStorage,
} from "../../../core/storage";

export const NEW_CHAT_DRAFT_KEY = "__new__";

const STORAGE_KEY_BASE = "agentChat.chatDrafts";
const STORAGE_KEY_QUOTES = "agentChat.chatQuotes";
const MAX_STORED_DRAFTS = 60;

export type DraftStorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
};

export type DraftStorageOptions = {
  userId?: string | null;
  storage?: DraftStorageLike | null;
};

export function resolveDraftKey(chatId: string | null | undefined): string {
  const trimmed = (chatId ?? "").trim();
  return trimmed || NEW_CHAT_DRAFT_KEY;
}

function getStorageKey(userId?: string | null, base: string = STORAGE_KEY_BASE): string {
  const id = (userId ?? "").trim();
  return id ? `${base}.${id}` : base;
}

function resolveStorage(options?: DraftStorageOptions): DraftStorageLike | null {
  if (options && "storage" in options) {
    return options.storage ?? null;
  }
  return getBrowserStorage("session");
}

function readDraftMap(
  storage: DraftStorageLike | null,
  storageKey: string,
): Record<string, string> {
  const raw = readStorage(storageKey, storage);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim().length > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeDraftMap(
  storage: DraftStorageLike | null,
  storageKey: string,
  map: Record<string, string>,
): boolean {
  const keys = Object.keys(map);
  if (keys.length === 0) {
    return removeStorage(storageKey, storage);
  }
  let payload = map;
  if (keys.length > MAX_STORED_DRAFTS) {
    payload = {};
    const kept = keys.slice(keys.length - MAX_STORED_DRAFTS);
    for (const key of kept) {
      payload[key] = map[key];
    }
  }
  return writeStorage(storageKey, JSON.stringify(payload), storage);
}

export function loadChatDraft(
  chatId: string | null | undefined,
  options?: DraftStorageOptions,
): string {
  const storage = resolveStorage(options);
  if (!storage) return "";
  const map = readDraftMap(storage, getStorageKey(options?.userId));
  return map[resolveDraftKey(chatId)] ?? "";
}

export function saveChatDraft(
  chatId: string | null | undefined,
  text: string,
  options?: DraftStorageOptions,
): boolean {
  const storage = resolveStorage(options);
  if (!storage) return false;
  const storageKey = getStorageKey(options?.userId);
  const key = resolveDraftKey(chatId);
  const map = readDraftMap(storage, storageKey);
  if (text.trim().length === 0) {
    if (!(key in map)) return true;
    delete map[key];
    return writeDraftMap(storage, storageKey, map);
  }
  // Refresh insertion order so active drafts survive eviction.
  delete map[key];
  map[key] = text;
  return writeDraftMap(storage, storageKey, map);
}

export function clearChatDraft(
  chatId: string | null | undefined,
  options?: DraftStorageOptions,
): boolean {
  return saveChatDraft(chatId, "", options);
}

export function migrateChatDraft(
  fromChatId: string | null | undefined,
  toChatId: string | null | undefined,
  options?: DraftStorageOptions,
): boolean {
  const fromKey = resolveDraftKey(fromChatId);
  const toKey = resolveDraftKey(toChatId);
  if (fromKey === toKey) return true;
  const storage = resolveStorage(options);
  if (!storage) return false;
  const storageKey = getStorageKey(options?.userId);
  const map = readDraftMap(storage, storageKey);
  const value = map[fromKey];
  delete map[fromKey];
  if (value && value.trim().length > 0) {
    delete map[toKey];
    map[toKey] = value;
  }
  return writeDraftMap(storage, storageKey, map);
}

export function clearAllChatDrafts(options?: DraftStorageOptions): boolean {
  const storage = resolveStorage(options);
  if (!storage) return false;
  return removeStorage(getStorageKey(options?.userId), storage);
}

export function loadChatQuote(
  chatId: string | null | undefined,
  options?: DraftStorageOptions,
): string {
  const storage = resolveStorage(options);
  if (!storage) return "";
  const map = readDraftMap(storage, getStorageKey(options?.userId, STORAGE_KEY_QUOTES));
  return map[resolveDraftKey(chatId)] ?? "";
}

export function saveChatQuote(
  chatId: string | null | undefined,
  text: string,
  options?: DraftStorageOptions,
): boolean {
  const storage = resolveStorage(options);
  if (!storage) return false;
  const storageKey = getStorageKey(options?.userId, STORAGE_KEY_QUOTES);
  const key = resolveDraftKey(chatId);
  const map = readDraftMap(storage, storageKey);
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    if (!(key in map)) return true;
    delete map[key];
    return writeDraftMap(storage, storageKey, map);
  }
  // Refresh insertion order so active quotes survive eviction.
  delete map[key];
  map[key] = normalized;
  return writeDraftMap(storage, storageKey, map);
}

export function clearChatQuote(
  chatId: string | null | undefined,
  options?: DraftStorageOptions,
): boolean {
  return saveChatQuote(chatId, "", options);
}

export function clearAllChatQuotes(options?: DraftStorageOptions): boolean {
  const storage = resolveStorage(options);
  if (!storage) return false;
  return removeStorage(getStorageKey(options?.userId, STORAGE_KEY_QUOTES), storage);
}
