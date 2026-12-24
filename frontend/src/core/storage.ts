/** Safe, centralized browser storage helpers (localStorage / sessionStorage). */

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
};

export const STORAGE_KEYS = {
  openChat: "agentChat.openChat",
  chatFresh: "agentChat.chatFresh",
  releaseSeen: "agentChat.releaseSeen",
  theme: "agentChat.theme",
  winter: "agentChat.winter",
  sidebarWidth: "agentChat.sidebarWidth",
  openFolders: "agentChat.openFolders",
} as const;

export function getBrowserStorage(
  kind: "local" | "session" = "local",
): StorageLike | null {
  try {
    if (kind === "session") {
      return typeof sessionStorage !== "undefined" ? sessionStorage : null;
    }
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readStorage(
  key: string,
  storage: Pick<StorageLike, "getItem"> | null = getBrowserStorage("local"),
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorage(
  key: string,
  value: string,
  storage: Pick<StorageLike, "setItem"> | null = getBrowserStorage("local"),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorage(
  key: string,
  storage: Pick<StorageLike, "removeItem"> | null = getBrowserStorage("local"),
): boolean {
  if (!storage?.removeItem) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
