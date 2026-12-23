/** Facade composing chat history, folders, streaming session, draft, and initial load. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chatApi, folderApi } from "../../../api";
import { useAppConfig } from "../../../shared/providers/AppConfigProvider";
import { useToast } from "../../../shared/providers/ToastProvider";
import type { HistoryItem } from "../../../types/chat";
import { sortFolders, toHistoryFolder, toHistoryItem } from "../lib/chatMappers";
import {
  buildContextEstimate,
  estimateMessagesTokens,
  estimateTextTokens,
} from "../lib/contextEstimate";
import { loadOpenChat } from "../lib/openChatStorage";
import { useChatFolders } from "./useChatFolders";
import { useChatHistory } from "./useChatHistory";
import { useChatSession } from "./useChatSession";

export function useChatWorkspace(userId: string | null) {
  const { config } = useAppConfig();
  const showToast = useToast();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1024,
  );
  const [draft, setDraft] = useState("");
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const [contextTokens, setContextTokens] = useState<number | null>(null);
  const lastUserIdRef = useRef<string | null | undefined>(undefined);

  const history = useChatHistory({ userId, showToast });
  const folders = useChatFolders({
    showToast,
    onFolderDeleted: history.clearFolderFromHistory,
  });

  const session = useChatSession({
    msgs: history.msgs,
    setMsgs: history.setMsgs,
    activeChatId: history.activeChatId,
    setActiveChatId: history.setActiveChatId,
    persistChatTurn: history.persistChatTurn,
    refreshHistory: history.refreshHistory,
    setChat: setDraft,
    config,
    showToast,
  });

  const openHistoryItem = useCallback(
    (item: HistoryItem, target?: { messageId?: string | null }) => {
      if (typeof window !== "undefined" && window.innerWidth < 1024) {
        setSidebarCollapsed(true);
      }
      setFocusMessageId(target?.messageId ?? null);
      void history.openChat(item, session.getLiveChat(item.id)).then((result) => {
        if (result?.contextTokens != null) setContextTokens(result.contextTokens);
        if (result?.generating) {
          void session.attach(result.chatId, result.messages);
        }
      });
    },
    [history.openChat, session.attach, session.getLiveChat],
  );

  const openHistoryItemRef = useRef(openHistoryItem);
  openHistoryItemRef.current = openHistoryItem;
  const resetAllRef = useRef(session.resetAll);
  resetAllRef.current = session.resetAll;
  const startNewChatRef = useRef(history.startNewChat);
  startNewChatRef.current = history.startNewChat;

  const { setHistory } = history;
  const { setFolders } = folders;

  useEffect(() => {
    let cancelled = false;
    const switchedUser = lastUserIdRef.current !== undefined && lastUserIdRef.current !== userId;
    lastUserIdRef.current = userId;
    if (switchedUser) {
      resetAllRef.current();
      startNewChatRef.current();
      setHistory([]);
      setFolders([]);
      setDraft("");
    }

    void Promise.all([chatApi.list(), folderApi.list()])
      .then(([chats, remoteFolders]) => {
        if (cancelled) return;
        setHistory(chats.map(toHistoryItem));
        setFolders(sortFolders(remoteFolders.map(toHistoryFolder)));
        const savedId = loadOpenChat(userId);
        const item = chats.find((chat) => chat.id === savedId);
        if (item) {
          openHistoryItemRef.current(toHistoryItem(item));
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
  }, [userId, setFolders, setHistory]);

  const deleteChat = useCallback(
    (chatId: string) => {
      history.deleteChat(chatId, () => session.detach(chatId));
    },
    [history.deleteChat, session.detach],
  );

  const composerBusy = Boolean(
    (history.activeChatId && session.busyChatIds.includes(history.activeChatId)) ||
      (!history.activeChatId &&
        session.busyChatIds.length > 0 &&
        history.msgs.some((msg) => msg.pending)),
  );
  const otherBusyIds = session.busyChatIds.filter((id) => id !== history.activeChatId);
  const historyTokens = useMemo(() => estimateMessagesTokens(history.msgs), [history.msgs]);
  const contextEstimate = useMemo(() => {
    const estimated = historyTokens + (draft ? estimateTextTokens(draft) : 0);
    const tokens = !draft && contextTokens != null ? Math.max(contextTokens, estimated) : estimated;
    return buildContextEstimate(tokens, config.model_context_window ?? 40_000);
  }, [historyTokens, draft, contextTokens, config.model_context_window]);
  const overLimit = draft.trim().length > config.message_max_length;
  const canSend = !composerBusy && draft.trim().length > 0 && !overLimit;

  const startNewChat = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setSidebarCollapsed(true);
    }
    history.startNewChat();
    setDraft("");
    setFocusMessageId(null);
    setContextTokens(null);
  }, [history.startNewChat]);

  const chatHandlers = useMemo(
    () => ({
      onOpenHistory: openHistoryItem,
      onTogglePin: history.togglePin,
      onRenameChat: history.renameChat,
      onMoveToFolder: history.moveToFolder,
      onDeleteChat: deleteChat,
      onStopChat: (chatId: string) => session.stop(chatId),
    }),
    [
      deleteChat,
      history.moveToFolder,
      history.renameChat,
      history.togglePin,
      openHistoryItem,
      session.stop,
    ],
  );

  const folderHandlers = useMemo(
    () => ({
      onCreateFolder: folders.createFolder,
      onRenameFolder: folders.renameFolder,
      onDeleteFolder: folders.deleteFolder,
    }),
    [folders.createFolder, folders.deleteFolder, folders.renameFolder],
  );

  const toggleSidebar = useCallback(() => setSidebarCollapsed((c) => !c), []);
  const send = useCallback(() => void session.send(draft), [draft, session.send]);
  const stopActive = useCallback(
    () => session.stop(history.activeChatId),
    [history.activeChatId, session.stop],
  );

  return {
    config,
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebar,
    activeChatId: history.activeChatId,
    history: history.history,
    folders: folders.folders,
    msgs: history.msgs,
    chatTitle: history.chatTitle,
    draft,
    setDraft,
    busyChatIds: session.busyChatIds,
    composerBusy,
    otherBusyIds,
    contextEstimate,
    focusMessageId,
    overLimit,
    canSend,
    startNewChat,
    send,
    stopActive,
    stopChat: session.stop,
    chatHandlers,
    folderHandlers,
  };
}
