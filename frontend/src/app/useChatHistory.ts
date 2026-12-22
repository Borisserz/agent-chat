/** Sidebar chat history loaded from backend chats owned by the current user. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { chatApi } from "../api/endpoints";
import {
  createFolder,
  deleteFolder,
  deriveChatTitle,
  loadFolders,
  renameFolder,
  type HistoryFolder,
  type HistoryItem,
} from "../domain/chatHistory";
import type { ChatMsg, ChatPublic } from "../domain/chatTypes";
import { clearOpenChat, loadOpenChat, rememberOpenChat } from "../domain/openChat";

type Deps = {
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  setChatTitle: Dispatch<SetStateAction<string | null>>;
};

function toHistoryItem(chat: ChatPublic, folderId?: string | null): HistoryItem {
  return {
    id: chat.id,
    title: chat.title,
    savedAt: Date.parse(chat.updated_at) || Date.now(),
    pinned: chat.pinned,
    folderId: folderId ?? null,
  };
}

export function useChatHistory({ setMsgs, setChatTitle }: Deps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [folders, setFolders] = useState<HistoryFolder[]>(() => loadFolders());
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const folderByChatRef = useRef<Record<string, string | null>>({});
  const restoredRef = useRef(false);

  const refreshHistory = useCallback(async () => {
    const chats = await chatApi.list();
    setHistory(
      chats.map((chat) => toHistoryItem(chat, folderByChatRef.current[chat.id])),
    );
    return chats;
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
    void refreshHistory()
      .then((chats) => {
        if (cancelled || restoredRef.current) return;
        restoredRef.current = true;
        const savedId = loadOpenChat();
        const item = chats.find((chat) => chat.id === savedId);
        if (item) {
          void openHistoryItem(toHistoryItem(item));
        }
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      });
    return () => {
      cancelled = true;
    };
  }, [openHistoryItem, refreshHistory]);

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

  const onMoveToFolder = useCallback((chatId: string, folderId: string | null) => {
    folderByChatRef.current[chatId] = folderId;
    setHistory((prev) =>
      prev.map((item) => (item.id === chatId ? { ...item, folderId } : item)),
    );
  }, []);

  const onCreateFolder = useCallback((name: string) => {
    setFolders(createFolder(name));
  }, []);

  const onRenameFolder = useCallback((id: string, name: string) => {
    setFolders(renameFolder(id, name));
  }, []);

  const onDeleteFolder = useCallback((id: string) => {
    const next = deleteFolder(id);
    setFolders(next.folders);
    setHistory((prev) =>
      prev.map((item) => (item.folderId === id ? { ...item, folderId: null } : item)),
    );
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
