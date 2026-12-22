/** Sidebar chat history and folders loaded from backend for the current user. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { chatApi, folderApi } from "../api";
import {
  deriveChatTitle,
  type HistoryFolder,
  type HistoryItem,
} from "../domain/chatHistory";
import type { ChatMsg, ChatPublic, FolderPublic } from "../domain/chat";
import { clearOpenChat, loadOpenChat, rememberOpenChat } from "../domain/openChat";

type Deps = {
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  setChatTitle: Dispatch<SetStateAction<string | null>>;
  userId?: string | null;
  onGeneratingChat?: (chatId: string) => void;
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

export function useChatHistory({
  setMsgs,
  setChatTitle,
  userId,
  onGeneratingChat,
}: Deps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [folders, setFolders] = useState<HistoryFolder[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const restoredRef = useRef(false);
  const openSeqRef = useRef(0);
  const openHistoryItemRef = useRef<
    ((item: HistoryItem, liveMsgs?: ChatMsg[] | null) => Promise<void>) | null
  >(null);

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
    async (
      item: HistoryItem,
      liveMsgs?: ChatMsg[] | null,
    ) => {
      const seq = openSeqRef.current + 1;
      openSeqRef.current = seq;
      try {
        if (liveMsgs && liveMsgs.length > 0) {
          setActiveChatId(item.id);
          setChatTitle(item.title);
          setMsgs(liveMsgs);
          rememberOpenChat(item.id, userId);
          return;
        }
        const detail = await chatApi.get(item.id);
        if (openSeqRef.current !== seq) return;
        setActiveChatId(detail.id);
        setChatTitle(detail.title);
        const next = detail.messages.map((message) => ({
          id: message.id,
          role: message.role,
          text: message.text,
        }));
        if (detail.generating) {
          const last = next[next.length - 1];
          if (last?.role === "bot") {
            setMsgs(
              next.map((message, index) =>
                index === next.length - 1
                  ? { ...message, pending: !message.text.trim(), streaming: true }
                  : message,
              ),
            );
          } else {
            setMsgs([
              ...next,
              {
                id: `pending_${detail.id}`,
                role: "bot",
                text: "",
                pending: true,
                streaming: true,
              },
            ]);
          }
          onGeneratingChat?.(detail.id);
        } else {
          setMsgs(next);
        }
        rememberOpenChat(detail.id, userId);
      } catch {
        if (openSeqRef.current !== seq) return;
        setActiveChatId(null);
        setChatTitle(null);
        setMsgs([]);
        clearOpenChat(userId);
      }
    },
    [onGeneratingChat, setChatTitle, setMsgs, userId],
  );
  openHistoryItemRef.current = openHistoryItem;

  useEffect(() => {
    let cancelled = false;
    void Promise.all([chatApi.list(), folderApi.list()])
      .then(([chats, remoteFolders]) => {
        if (cancelled) return;
        setHistory(chats.map((chat) => toHistoryItem(chat)));
        setFolders(sortFolders(remoteFolders.map(toHistoryFolder)));
        if (restoredRef.current) return;
        restoredRef.current = true;
        const savedId = loadOpenChat(userId);
        const item = chats.find((chat) => chat.id === savedId);
        if (item) {
          void openHistoryItemRef.current?.(toHistoryItem(item));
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
  }, [userId]);

  const startNewChat = useCallback(() => {
    openSeqRef.current += 1;
    clearOpenChat(userId);
    setActiveChatId(null);
    setChatTitle(null);
    setMsgs([]);
  }, [setChatTitle, setMsgs, userId]);

  const persistChatTurn = useCallback(
    (chatId: string, _nextMsgs: ChatMsg[], titleSource?: string) => {
      rememberOpenChat(chatId, userId);
      const title = titleSource ? deriveChatTitle(titleSource) : undefined;
      if (title) setChatTitle((prev) => prev || title);
      void refreshHistory();
    },
    [refreshHistory, setChatTitle, userId],
  );

  const onRenameChat = useCallback(
    (chatId: string, title: string) => {
      const nextTitle = title.trim();
      if (!nextTitle) return;
      setHistory((prev) =>
        prev.map((item) => (item.id === chatId ? { ...item, title: nextTitle } : item)),
      );
      if (activeChatId === chatId) setChatTitle(nextTitle);
      void chatApi.update(chatId, { title: nextTitle }).catch(() => {
        void refreshHistory();
      });
    },
    [activeChatId, refreshHistory, setChatTitle],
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
    void folderApi
      .remove(id)
      .then(() => {
        setFolders((prev) => prev.filter((folder) => folder.id !== id));
        setHistory((prev) =>
          prev.map((item) => (item.folderId === id ? { ...item, folderId: null } : item)),
        );
      })
      .catch(() => {
        void refreshFolders();
        void refreshHistory();
      });
  }, [refreshFolders, refreshHistory]);

  const deleteChat = useCallback(
    (chatId: string) => {
      void chatApi
        .remove(chatId)
        .then(() => {
          setHistory((prev) => prev.filter((item) => item.id !== chatId));
          if (activeChatId === chatId) {
            startNewChat();
          }
        })
        .catch(() => {
          void refreshHistory();
        });
    },
    [activeChatId, refreshHistory, startNewChat],
  );

  return {
    sidebarCollapsed,
    setSidebarCollapsed,
    history,
    folders,
    activeChatId,
    setActiveChatId,
    openHistoryItem: (item: HistoryItem, liveMsgs?: ChatMsg[] | null) => {
      void openHistoryItem(item, liveMsgs);
    },
    startNewChat,
    persistChatTurn,
    refreshHistory,
    onTogglePin,
    onRenameChat,
    onMoveToFolder,
    onCreateFolder,
    onRenameFolder,
    onDeleteFolder,
    deleteChat,
  };
}
