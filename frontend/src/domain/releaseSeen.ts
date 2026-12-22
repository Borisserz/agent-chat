/** Whether the sidebar should mark the current edition as unread. */

export const RELEASE_SEEN_KEY = "agentChat.releaseSeen";

export function releaseIsUnseen(seen: string | null, version: string): boolean {
  return seen !== version;
}

export function readReleaseSeen(
  storage: Pick<Storage, "getItem"> | null,
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(RELEASE_SEEN_KEY);
  } catch {
    return null;
  }
}

export function markReleaseSeen(
  storage: Pick<Storage, "setItem"> | null,
  version: string,
): void {
  if (!storage) return;
  try {
    storage.setItem(RELEASE_SEEN_KEY, version);
  } catch {
    // Private mode can refuse the write. The dot stays until a later open.
  }
}
