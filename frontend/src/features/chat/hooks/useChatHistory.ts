/** Sidebar chat history, active chat state, and chat CRUD mutations with error toasts. */

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { chatApi } from "../../../api";
import { getErrorMessage, isAbortError } from "../../../core/errors";
import type { ChatMsg, DocumentPublic, HistoryItem } from "../../../types/chat";
import {
  deriveChatTitle,
  toChatMsgs,
  toHistoryItem,
  withGeneratingState,
} from "../lib/chatMappers";
import { clearOpenChat, rememberOpenChat } from "../lib/openChatStorage";

import type { ShowToast } from "../../../shared/providers/ToastProvider";

type Deps = {
  userId: string | null;
  showToast: ShowToast;
};

export function useChatHistory({ userId, showToast }: Deps) {
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [activeChatId, setActiveChatIdState] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [chatTitle, setChatTitle] = useState<string | null>(null);
  const openSeqRef = useRef(0);
  const openAbortRef = useRef<AbortController | null>(null);
  const refreshSeqRef = useRef(0);
  const historyRef = useRef(history);
  historyRef.current = history;
  const activeChatIdRef = useRef<string | null>(activeChatId);

  const setActiveChatId = useCallback<Dispatch<SetStateAction<string | null>>>(
    (next) => {
      if (typeof next === "function") {
        setActiveChatIdState((prev) => {
          const resolved = next(prev);
          activeChatIdRef.current = resolved;
          return resolved;
        });
      } else {
        activeChatIdRef.current = next;
        setActiveChatIdState(next);
      }
    },
    [],
  );

  useEffect(() => () => {
    openAbortRef.current?.abort();
    openAbortRef.current = null;
  }, []);

  const refreshHistory = useCallback(async () => {
    const seq = refreshSeqRef.current + 1;
    refreshSeqRef.current = seq;
    const chats = await chatApi.list();
    if (refreshSeqRef.current === seq) {
      setHistory(chats.map(toHistoryItem));
    }
    return chats;
  }, []);

  const openChat = useCallback(
    async (
      item: HistoryItem,
      liveMsgs?: ChatMsg[] | null,
    ): Promise<{
      chatId: string;
      generating: boolean;
      messages: ChatMsg[];
      contextTokens: number | null;
      documents: DocumentPublic[];
      needsDocumentsFetch: boolean;
    } | null> => {
      const seq = openSeqRef.current + 1;
      openSeqRef.current = seq;
      openAbortRef.current?.abort();
      openAbortRef.current = null;
      activeChatIdRef.current = item.id;
      const controller = new AbortController();
      openAbortRef.current = controller;
      try {
        if (liveMsgs && liveMsgs.length > 0) {
          openAbortRef.current = null;
          setActiveChatId(item.id);
          setChatTitle(item.title);
          setMsgs(liveMsgs);
          rememberOpenChat(item.id, userId);
          return {
            chatId: item.id,
            generating: false,
            messages: liveMsgs,
            contextTokens: null,
            documents: [],
            needsDocumentsFetch: true,
          };
        }
        const detail = await chatApi.get(item.id, controller.signal);
        if (openAbortRef.current === controller) {
          openAbortRef.current = null;
        }
        if (controller.signal.aborted || openSeqRef.current !== seq) return null;
        const loaded = withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating));
        setActiveChatId(detail.id);
        setChatTitle(detail.title);
        setMsgs(loaded);
        rememberOpenChat(detail.id, userId);
        return {
          chatId: detail.id,
          generating: Boolean(detail.generating),
          messages: loaded,
          contextTokens: detail.context_tokens ?? null,
          documents: detail.documents ?? [],
          needsDocumentsFetch: detail.documents === undefined,
        };
      } catch (err) {
        if (openAbortRef.current === controller) {
          openAbortRef.current = null;
        }
        if (isAbortError(err) || controller.signal.aborted || openSeqRef.current !== seq) {
          return null;
        }
        if (activeChatIdRef.current === null || activeChatIdRef.current === item.id) {
          setActiveChatId(null);
          setChatTitle(null);
          setMsgs([]);
          clearOpenChat(userId);
        }
        showToast(getErrorMessage(err, "Не удалось открыть чат"), "warn", 3200);
        return null;
      }
    },
    [setActiveChatId, showToast, userId],
  );

  const startNewChat = useCallback(() => {
    openSeqRef.current += 1;
    openAbortRef.current?.abort();
    openAbortRef.current = null;
    clearOpenChat(userId);
    setActiveChatId(null);
    setChatTitle(null);
    setMsgs([]);
  }, [setActiveChatId, userId]);

  const persistChatTurn = useCallback(
    (chatId: string, titleSource?: string) => {
      if (activeChatIdRef.current === chatId) {
        rememberOpenChat(chatId, userId);
        const title = titleSource ? deriveChatTitle(titleSource) : undefined;
        if (title) setChatTitle((prev) => prev || title);
      }
      void refreshHistory().catch(() => {});
    },
    [refreshHistory, userId],
  );

  const renameChat = useCallback(
    (chatId: string, title: string) => {
      const nextTitle = title.trim();
      if (!nextTitle) return;
      refreshSeqRef.current += 1;
      setHistory((prev) =>
        prev.map((item) => (item.id === chatId ? { ...item, title: nextTitle } : item)),
      );
      if (activeChatIdRef.current === chatId) setChatTitle(nextTitle);
      void chatApi.update(chatId, { title: nextTitle }).catch((err) => {
        showToast(getErrorMessage(err, "Не удалось переименовать чат"), "warn", 3200);
        void refreshHistory().catch(() => {});
      });
    },
    [refreshHistory, showToast],
  );

  const togglePin = useCallback(
    (chatId: string) => {
      const current = historyRef.current.find((item) => item.id === chatId);
      const nextPinned = !current?.pinned;
      refreshSeqRef.current += 1;
      setHistory((prev) =>
        prev.map((item) => (item.id === chatId ? { ...item, pinned: nextPinned } : item)),
      );
      void chatApi
        .update(chatId, { pinned: nextPinned })
        .then(() => refreshHistory())
        .catch((err) => {
          showToast(getErrorMessage(err, "Не удалось изменить закрепление"), "warn", 3200);
          void refreshHistory().catch(() => {});
        });
    },
    [refreshHistory, showToast],
  );

  const moveToFolder = useCallback(
    (chatId: string, folderId: string | null) => {
      refreshSeqRef.current += 1;
      setHistory((prev) =>
        prev.map((item) => (item.id === chatId ? { ...item, folderId } : item)),
      );
      void chatApi.update(chatId, { folder_id: folderId }).catch((err) => {
        showToast(getErrorMessage(err, "Не удалось переместить чат"), "warn", 3200);
        void refreshHistory().catch(() => {});
      });
    },
    [refreshHistory, showToast],
  );

  const dropChat = useCallback(
    (chatId: string, onDeleted?: (deletedChatId: string, wasActive: boolean) => void) => {
      refreshSeqRef.current += 1;
      const wasActive = activeChatIdRef.current === chatId;
      onDeleted?.(chatId, wasActive);
      setHistory((prev) => prev.filter((item) => item.id !== chatId));
      if (wasActive) {
        startNewChat();
      }
    },
    [startNewChat],
  );

  const dropRemovedChat = useCallback(
    (chatId: string, onDeleted?: (deletedChatId: string, wasActive: boolean) => void) => {
      const known =
        activeChatIdRef.current === chatId || historyRef.current.some((item) => item.id === chatId);
      if (known) dropChat(chatId, onDeleted);
    },
    [dropChat],
  );

  const deleteChat = useCallback(
    (chatId: string, onDeleted?: (deletedChatId: string, wasActive: boolean) => void) => {
      void chatApi
        .remove(chatId)
        .then(() => dropChat(chatId, onDeleted))
        .catch((err) => {
          showToast(getErrorMessage(err, "Не удалось удалить чат"), "warn", 3200);
          void refreshHistory().catch(() => {});
        });
    },
    [dropChat, refreshHistory, showToast],
  );

  const clearFolderFromHistory = useCallback((folderId: string) => {
    setHistory((prev) =>
      prev.map((item) => (item.folderId === folderId ? { ...item, folderId: null } : item)),
    );
  }, []);

  return {
    history,
    setHistory,
    activeChatId,
    activeChatIdRef,
    setActiveChatId,
    msgs,
    setMsgs,
    chatTitle,
    refreshHistory,
    dropRemovedChat,
    openChat,
    startNewChat,
    persistChatTurn,
    renameChat,
    togglePin,
    moveToFolder,
    deleteChat,
    clearFolderFromHistory,
  };
}
