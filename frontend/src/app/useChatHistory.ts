/** Sidebar chat history & folders backed by localStorage. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import {
  createFolder,
  deleteFolder,
  deriveChatTitle,
  loadChatMessages,
  loadFolders,
  loadHistory,
  moveHistoryToFolder,
  removeHistory,
  renameFolder,
  saveChatMessages,
  togglePinHistory,
  upsertHistoryItem,
  type HistoryFolder,
  type HistoryItem,
} from "../domain/chatHistory";
import type { ChatMsg } from "../domain/chatTypes";
import { clearOpenChat, loadOpenChat, rememberOpenChat } from "../domain/openChat";

type Deps = {
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  setChatTitle: Dispatch<SetStateAction<string | null>>;
};

export function useChatHistory({ setMsgs, setChatTitle }: Deps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>(() => loadHistory());
  const [folders, setFolders] = useState<HistoryFolder[]>(() => loadFolders());
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const restoredRef = useRef(false);

  const openHistoryItem = useCallback(
    (item: HistoryItem) => {
      const loaded = loadChatMessages(item.id);
      setActiveChatId(item.id);
      setChatTitle(item.title);
      setMsgs(loaded);
      rememberOpenChat(item.id);
    },
    [setChatTitle, setMsgs],
  );

  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const savedId = loadOpenChat();
    if (!savedId) return;
    const item = history.find((row) => row.id === savedId);
    if (item) {
      openHistoryItem(item);
    }
  }, [history, openHistoryItem]);

  const startNewChat = useCallback(() => {
    clearOpenChat();
    setActiveChatId(null);
    setChatTitle(null);
    setMsgs([]);
  }, [setChatTitle, setMsgs]);

  const persistChatTurn = useCallback(
    (chatId: string, nextMsgs: ChatMsg[], titleSource?: string) => {
      saveChatMessages(chatId, nextMsgs);
      rememberOpenChat(chatId);
      const title = titleSource ? deriveChatTitle(titleSource) : undefined;
      if (title) setChatTitle((prev) => prev || title);
      setHistory(
        upsertHistoryItem({
          id: chatId,
          title,
          savedAt: Date.now(),
        }),
      );
    },
    [setChatTitle],
  );

  const onTogglePin = useCallback((chatId: string) => {
    setHistory(togglePinHistory(chatId));
  }, []);

  const onMoveToFolder = useCallback(
    (chatId: string, folderId: string | null) => {
      setHistory(moveHistoryToFolder(chatId, folderId));
    },
    [],
  );

  const onCreateFolder = useCallback((name: string) => {
    setFolders(createFolder(name));
  }, []);

  const onRenameFolder = useCallback((id: string, name: string) => {
    setFolders(renameFolder(id, name));
  }, []);

  const onDeleteFolder = useCallback((id: string) => {
    const next = deleteFolder(id);
    setFolders(next.folders);
    setHistory(next.history);
  }, []);

  const deleteChat = useCallback(
    (chatId: string) => {
      setHistory(removeHistory(chatId));
      if (activeChatId === chatId) {
        startNewChat();
      }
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
    openHistoryItem,
    startNewChat,
    persistChatTurn,
    onTogglePin,
    onMoveToFolder,
    onCreateFolder,
    onRenameFolder,
    onDeleteFolder,
    deleteChat,
  };
}
