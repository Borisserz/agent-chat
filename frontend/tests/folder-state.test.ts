import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STORAGE_KEYS } from "../src/core/storage.ts";
import {
  ensureFolderOpen,
  findChatFolderId,
  parseOpenFolderIds,
  pruneOpenFolders,
  readOpenFolders,
  resolveActiveFolderAutoExpand,
  toggleFolderOpen,
  writeOpenFolders,
} from "../src/features/chat/sidebar/folderOpenState.ts";
import {
  CHAT_DRAG_MIME,
  canDropChatOnFolder,
  canDropChatOnLooseZone,
  isChatDragTransfer,
  readChatDragId,
  writeChatDragData,
} from "../src/features/chat/sidebar/sidebarDnd.ts";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

describe("sidebar/folderOpenState persistence", () => {
  it("persists and restores open folder IDs with normalization and deduplication", () => {
    const storage = createMemoryStorage();

    assert.equal(writeOpenFolders(["f1", " f2 ", "f1", "", "   "], storage), true);
    assert.equal(storage.store.get(STORAGE_KEYS.openFolders), JSON.stringify(["f1", "f2"]));
    assert.deepEqual([...readOpenFolders(storage)], ["f1", "f2"]);

    assert.equal(writeOpenFolders([], storage), true);
    assert.equal(storage.store.get(STORAGE_KEYS.openFolders), "[]");
    assert.deepEqual([...readOpenFolders(storage)], []);
  });

  it("handles corrupt JSON, non-arrays, invalid entries, and throwing storage gracefully", () => {
    assert.deepEqual(parseOpenFolderIds(null), []);
    assert.deepEqual(parseOpenFolderIds(""), []);
    assert.deepEqual(parseOpenFolderIds("{corrupt-json"), []);
    assert.deepEqual(parseOpenFolderIds("{}"), []);
    assert.deepEqual(parseOpenFolderIds("42"), []);
    assert.deepEqual(parseOpenFolderIds('"f1"'), []);
    assert.deepEqual(parseOpenFolderIds('[1, null, true, " ", "f1", "f1", " f2 "]'), ["f1", "f2"]);

    const brokenStorage = {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => {
        throw new Error("quota exceeded");
      },
    };
    assert.deepEqual([...readOpenFolders(brokenStorage)], []);
    assert.equal(writeOpenFolders(["f1"], brokenStorage), false);
    assert.deepEqual([...readOpenFolders(null)], []);
    assert.equal(writeOpenFolders(["f1"], null), false);
  });

  it("prunes stale deleted folder IDs without mutating valid open folders", () => {
    const initial = new Set(["f1", "deleted-1", "f2", "deleted-2"]);

    const pruned = pruneOpenFolders(initial, ["f2", "f1", "f3"]);
    assert.equal(pruned.changed, true);
    assert.deepEqual([...pruned.openIds], ["f1", "f2"]);

    const unchanged = pruneOpenFolders(pruned.openIds, ["f1", "f2", "f3"]);
    assert.equal(unchanged.changed, false);
    assert.deepEqual([...unchanged.openIds], ["f1", "f2"]);

    const cleared = pruneOpenFolders(pruned.openIds, []);
    assert.equal(cleared.changed, true);
    assert.deepEqual([...cleared.openIds], []);
  });
});

describe("sidebar/folderOpenState auto-expand and manual collapse", () => {
  const history = [
    { id: "c1", folderId: "f1" },
    { id: "c2", folderId: "f1" },
    { id: "c3", folderId: "f2" },
    { id: "c4", folderId: null },
  ];

  it("finds active chat folder ID safely", () => {
    assert.equal(findChatFolderId(history, "c1"), "f1");
    assert.equal(findChatFolderId(history, "c4"), null);
    assert.equal(findChatFolderId(history, "missing"), null);
    assert.equal(findChatFolderId(history, null), null);
  });

  it("auto-expands the active chat folder on initial load and chat switches without collapsing others", () => {
    let open = new Set<string>(["f3"]);

    // Initial load with active chat c1 in f1
    const onLoad = resolveActiveFolderAutoExpand(
      open,
      { activeChatId: "c1", activeFolderId: "f1" },
      null,
    );
    assert.equal(onLoad.changed, true);
    assert.deepEqual([...onLoad.openIds], ["f3", "f1"]);
    open = onLoad.openIds;

    // Switching to c3 in f2 expands f2 and keeps f3 and f1 open
    const onSwitch = resolveActiveFolderAutoExpand(
      open,
      { activeChatId: "c3", activeFolderId: "f2" },
      onLoad.nextSnapshot,
    );
    assert.equal(onSwitch.changed, true);
    assert.deepEqual([...onSwitch.openIds], ["f3", "f1", "f2"]);
  });

  it("preserves manual collapse on the active chat until chat changes, moves, or reloads", () => {
    // Load on c1 (in f1) -> auto-expands f1
    const step1 = resolveActiveFolderAutoExpand(
      new Set<string>(),
      { activeChatId: "c1", activeFolderId: "f1" },
      null,
    );
    assert.deepEqual([...step1.openIds], ["f1"]);

    // User manually collapses f1
    const collapsed = toggleFolderOpen(step1.openIds, "f1");
    assert.deepEqual([...collapsed], []);

    // Re-sync while still on c1 in f1 (e.g. history refresh) must NOT reopen f1
    const afterRefresh = resolveActiveFolderAutoExpand(
      collapsed,
      { activeChatId: "c1", activeFolderId: "f1" },
      step1.nextSnapshot,
    );
    assert.equal(afterRefresh.changed, false);
    assert.deepEqual([...afterRefresh.openIds], []);

    // Switching to another chat c2 inside the same folder f1 re-expands f1
    const switchedToSibling = resolveActiveFolderAutoExpand(
      afterRefresh.openIds,
      { activeChatId: "c2", activeFolderId: "f1" },
      afterRefresh.nextSnapshot,
    );
    assert.equal(switchedToSibling.changed, true);
    assert.deepEqual([...switchedToSibling.openIds], ["f1"]);

    // Collapse again on c2, then simulate reload (previous = null) -> re-expands f1
    const collapsedAgain = toggleFolderOpen(switchedToSibling.openIds, "f1");
    const afterReload = resolveActiveFolderAutoExpand(
      collapsedAgain,
      { activeChatId: "c2", activeFolderId: "f1" },
      null,
    );
    assert.equal(afterReload.changed, true);
    assert.deepEqual([...afterReload.openIds], ["f1"]);
  });

  it("re-expands when the active chat moves into a folder and supports ensureFolderOpen", () => {
    const start = resolveActiveFolderAutoExpand(
      new Set<string>(),
      { activeChatId: "c4", activeFolderId: null },
      null,
    );
    assert.equal(start.changed, false);

    const afterMove = resolveActiveFolderAutoExpand(
      start.openIds,
      { activeChatId: "c4", activeFolderId: "f2" },
      start.nextSnapshot,
    );
    assert.equal(afterMove.changed, true);
    assert.deepEqual([...afterMove.openIds], ["f2"]);

    const alreadyOpen = ensureFolderOpen(afterMove.openIds, "f2");
    assert.equal(alreadyOpen.changed, false);
    const newlyOpened = ensureFolderOpen(afterMove.openIds, "f1");
    assert.equal(newlyOpened.changed, true);
    assert.deepEqual([...newlyOpened.openIds], ["f2", "f1"]);
  });
});

describe("sidebar/sidebarDnd helpers", () => {
  it("writes custom MIME + text/plain fallback and reads chat IDs safely", () => {
    const data = new Map<string, string>();
    const transfer = {
      effectAllowed: "none" as DataTransfer["effectAllowed"],
      setData: (format: string, value: string) => {
        data.set(format, value);
      },
      getData: (format: string) => data.get(format) ?? "",
      get types() {
        return [...data.keys()];
      },
    };

    writeChatDragData(transfer, "chat-42");
    assert.equal(transfer.effectAllowed, "move");
    assert.equal(data.get(CHAT_DRAG_MIME), "chat-42");
    assert.equal(data.get("text/plain"), "chat-42");

    assert.equal(isChatDragTransfer(transfer, null), true);
    assert.equal(readChatDragId(transfer, null), "chat-42");

    // External plain text without custom MIME must not trigger chat drag or unknown IDs
    const externalText = {
      types: ["text/plain"],
      getData: (format: string) => (format === "text/plain" ? "random selection" : ""),
    };
    assert.equal(isChatDragTransfer(externalText, null), false);
    assert.equal(readChatDragId(externalText, null, new Set(["chat-42"])), null);

    // Fallback to validChatIds works if custom MIME was stripped
    const stripped = {
      types: ["text/plain"],
      getData: (format: string) => (format === "text/plain" ? "chat-42" : ""),
    };
    assert.equal(readChatDragId(stripped, null, new Set(["chat-42"])), "chat-42");
  });

  it("enforces no-op on same folder and loose-zone eligibility only for foldered chats", () => {
    const foldered = { id: "c1", folderId: "f1" };
    const loose = { id: "c4", folderId: null };

    assert.equal(canDropChatOnFolder(foldered, "f1"), false);
    assert.equal(canDropChatOnFolder(foldered, "f2"), true);
    assert.equal(canDropChatOnFolder(loose, "f1"), true);

    assert.equal(canDropChatOnLooseZone(foldered), true);
    assert.equal(canDropChatOnLooseZone(loose), false);
    assert.equal(canDropChatOnLooseZone(null), false);
  });
});
