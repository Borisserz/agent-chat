/** Pure persistence and auto-expand state helpers for sidebar folders. */

import {
  getBrowserStorage,
  readStorage,
  STORAGE_KEYS,
  writeStorage,
  type StorageLike,
} from "../../../core/storage";
import type { HistoryItem } from "../../../types/chat";

export type FolderSyncSnapshot = {
  activeChatId: string | null;
  activeFolderId: string | null;
};

export type FolderOpenUpdate = {
  openIds: Set<string>;
  changed: boolean;
};

function normalizeFolderIds(values: Iterable<unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function parseOpenFolderIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeFolderIds(parsed);
  } catch {
    return [];
  }
}

export function readOpenFolders(
  storage: Pick<StorageLike, "getItem"> | null = getBrowserStorage("local"),
): Set<string> {
  const raw = readStorage(STORAGE_KEYS.openFolders, storage);
  return new Set(parseOpenFolderIds(raw));
}

export function writeOpenFolders(
  openIds: Iterable<string>,
  storage: Pick<StorageLike, "setItem"> | null = getBrowserStorage("local"),
): boolean {
  const normalized = normalizeFolderIds(openIds);
  return writeStorage(STORAGE_KEYS.openFolders, JSON.stringify(normalized), storage);
}

export function findChatFolderId(
  history: ReadonlyArray<Pick<HistoryItem, "id" | "folderId">>,
  chatId: string | null,
): string | null {
  if (!chatId) return null;
  const item = history.find((entry) => entry.id === chatId);
  const folderId = item?.folderId?.trim();
  return folderId ? folderId : null;
}

export function toggleFolderOpen(
  openIds: ReadonlySet<string>,
  folderId: string,
): Set<string> {
  const id = folderId.trim();
  const next = new Set(openIds);
  if (!id) return next;
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function ensureFolderOpen(
  openIds: ReadonlySet<string>,
  folderId: string | null | undefined,
): FolderOpenUpdate {
  const id = folderId?.trim();
  if (!id || openIds.has(id)) {
    return { openIds: new Set(openIds), changed: false };
  }
  const next = new Set(openIds);
  next.add(id);
  return { openIds: next, changed: true };
}

export function pruneOpenFolders(
  openIds: ReadonlySet<string>,
  validFolderIds: Iterable<string>,
): FolderOpenUpdate {
  const valid = new Set(validFolderIds);
  const next = new Set<string>();
  let changed = false;
  for (const id of openIds) {
    if (valid.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  return { openIds: next, changed };
}

/**
 * Auto-expands the active chat's folder when the active chat or its folder changes,
 * without collapsing other open folders or fighting manual collapses on the same chat.
 */
export function resolveActiveFolderAutoExpand(
  openIds: ReadonlySet<string>,
  current: FolderSyncSnapshot,
  previous: FolderSyncSnapshot | null,
): FolderOpenUpdate & { nextSnapshot: FolderSyncSnapshot } {
  const sameChat = previous !== null && previous.activeChatId === current.activeChatId;
  const sameFolder = previous !== null && previous.activeFolderId === current.activeFolderId;

  if (!current.activeFolderId || (sameChat && sameFolder)) {
    return {
      openIds: new Set(openIds),
      changed: false,
      nextSnapshot: current,
    };
  }

  const expanded = ensureFolderOpen(openIds, current.activeFolderId);
  return {
    openIds: expanded.openIds,
    changed: expanded.changed,
    nextSnapshot: current,
  };
}
