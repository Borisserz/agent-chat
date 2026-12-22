/** Sidebar chat history and folders loaded from backend for the current user. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { chatApi, folderApi } from "../api/endpoints";
import {
  deriveChatTitle,
  loadFolders,
  type HistoryFolder,
  type HistoryItem,
} from "../domain/chatHistory";
import type { ChatMsg, ChatPublic, FolderPublic } from "../domain/chatTypes";
import { clearOpenChat, loadOpenChat, rememberOpenChat } from "../domain/openChat";

type Deps = {
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  setChatTitle: Dispatch<SetStateAction<string | null>>;
};

function toHistoryItem(chat: ChatPublic): HistoryItem {
  return {
    id: chat.id,
    title: chat.title,
    savedAt: Date.parse(chat.updated_at) || Date.now(),
    pinned: chat.pinned,
    folderId: chat.folder_id ?? null,
  };
}

function toHistoryFolder(folder: FolderPublic): HistoryFolder {
  return {
    id: folder.id,
    name: folder.name,
    createdAt: Date.parse(folder.created_at) || Date.now(),
  };
}

function sortFolders(folders: HistoryFolder[]): HistoryFolder[] {
  return [...folders].sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

async function importLocalFoldersIfEmpty(
  remoteFolders: FolderPublic[],
): Promise<FolderPublic[]> {
  if (remoteFolders.length > 0) return remoteFolders;
  const localFolders = loadFolders();
  if (localFolders.length === 0) return remoteFolders;

  for (const folder of localFolders) {
    try {
      await folderApi.create(folder.name);
    } catch {
      // Skip duplicates or invalid leftover local names.
    }
  }
  return folderApi.list();
}

export function useChatHistory({ setMsgs, setChatTitle }: Deps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [folders, setFolders] = useState<HistoryFolder[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const restoredRef = useRef(false);

  const refreshHistory = useCallback(async () => {
    const chats = await chatApi.list();
    setHistory(chats.map((chat) => toHistoryItem(chat)));
    return chats;
  }, []);

  const refreshFolders = useCallback(async () => {
    const remoteFolders = await folderApi.list();
    setFolders(sortFolders(remoteFolders.map(toHistoryFolder)));
    return remoteFolders;
  }, []);

  const openHistoryItem = useCallback(
    async (item: HistoryItem) => {
      const detail = await chatApi.get(item.id);
      setActiveChatId(detail.id);
      setChatTitle(detail.title);
      setMsgs(
        detail.messages.map((message) => ({
          id: message.id,
          role: message.role,
          text: message.text,
        })),
      );
      rememberOpenChat(detail.id);
    },
    [setChatTitle, setMsgs],
  );

  useEffect(() => {
    let cancelled = false;
    void Promise.all([chatApi.list(), folderApi.list()])
      .then(async ([chats, remoteFolders]) => {
        if (cancelled) return;
        const foldersFromApi = await importLocalFoldersIfEmpty(remoteFolders);
        if (cancelled) return;
        setHistory(chats.map((chat) => toHistoryItem(chat)));
        setFolders(sortFolders(foldersFromApi.map(toHistoryFolder)));
        if (restoredRef.current) return;
        restoredRef.current = true;
        const savedId = loadOpenChat();
        const item = chats.find((chat) => chat.id === savedId);
        if (item) {
          void openHistoryItem(toHistoryItem(item));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHistory([]);
          setFolders([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [openHistoryItem]);

  const startNewChat = useCallback(() => {
    clearOpenChat();
    setActiveChatId(null);
    setChatTitle(null);
    setMsgs([]);
  }, [setChatTitle, setMsgs]);

  const persistChatTurn = useCallback(
    (chatId: string, _nextMsgs: ChatMsg[], titleSource?: string) => {
      rememberOpenChat(chatId);
      const title = titleSource ? deriveChatTitle(titleSource) : undefined;
      if (title) setChatTitle((prev) => prev || title);
      void refreshHistory();
    },
    [refreshHistory, setChatTitle],
  );

  const onTogglePin = useCallback(
    (chatId: string) => {
      const current = history.find((item) => item.id === chatId);
      void chatApi
        .update(chatId, { pinned: !current?.pinned })
        .then(() => refreshHistory());
    },
    [history, refreshHistory],
  );

  const onMoveToFolder = useCallback(
    (chatId: string, folderId: string | null) => {
      setHistory((prev) =>
        prev.map((item) => (item.id === chatId ? { ...item, folderId } : item)),
      );
      void chatApi.update(chatId, { folder_id: folderId }).catch(() => {
        void refreshHistory();
      });
    },
    [refreshHistory],
  );

  const onCreateFolder = useCallback((name: string) => {
    void folderApi
      .create(name)
      .then((folder) => {
        setFolders((prev) => sortFolders([...prev, toHistoryFolder(folder)]));
      })
      .catch(() => {
        void refreshFolders();
      });
  }, [refreshFolders]);

  const onRenameFolder = useCallback((id: string, name: string) => {
    void folderApi
      .update(id, name)
      .then((folder) => {
        setFolders((prev) =>
          sortFolders(
            prev.map((item) => (item.id === id ? toHistoryFolder(folder) : item)),
          ),
        );
      })
      .catch(() => {
        void refreshFolders();
      });
  }, [refreshFolders]);

  const onDeleteFolder = useCallback((id: string) => {
    void folderApi.remove(id).then(() => {
      setFolders((prev) => prev.filter((folder) => folder.id !== id));
      setHistory((prev) =>
        prev.map((item) => (item.folderId === id ? { ...item, folderId: null } : item)),
      );
    });
  }, []);

  const deleteChat = useCallback(
    (chatId: string) => {
      void chatApi.remove(chatId).then(() => {
        setHistory((prev) => prev.filter((item) => item.id !== chatId));
        if (activeChatId === chatId) {
          startNewChat();
        }
      });
    },
    [activeChatId, startNewChat],
  );

  return {
    sidebarCollapsed,
    setSidebarCollapsed,
    history,
    folders,
    activeChatId,
    setActiveChatId,
    openHistoryItem: (item: HistoryItem) => {
      void openHistoryItem(item);
    },
    startNewChat,
    persistChatTurn,
    refreshHistory,
    onTogglePin,
    onMoveToFolder,
    onCreateFolder,
    onRenameFolder,
    onDeleteFolder,
    deleteChat,
  };
}
