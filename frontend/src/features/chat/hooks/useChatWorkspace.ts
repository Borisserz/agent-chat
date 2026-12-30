/** Facade composing chat history, folders, streaming session, draft, and initial load. */

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { chatApi, folderApi } from "../../../api";
import { onChatRemoved } from "../../../core/chatEvents";
import { useAppConfig } from "../../../shared/providers/AppConfigProvider";
import { useToast } from "../../../shared/providers/ToastProvider";
import { useConfirm } from "../../../shared/ui/ConfirmModal";
import type { DocumentPublic, HistoryItem } from "../../../types/chat";
import { sortFolders, toHistoryFolder, toHistoryItem } from "../lib/chatMappers";
import {
  buildContextEstimate,
  estimateMeasuredPromptTokens,
  estimateMessagesTokens,
  estimateTextTokens,
  projectContextTokens,
  turnDocumentBudget,
} from "../lib/contextEstimate";
import {
  effectiveDocumentContextBudget,
  isImageDocument,
  summarizeDocumentContext,
} from "../lib/documents";
import {
  clearChatDraft,
  clearChatQuote,
  loadChatDraft,
  loadChatQuote,
  saveChatDraft,
  saveChatQuote,
} from "../lib/draftStorage";
import { composeMessageWithQuote, mergeQueuedIntoDraft } from "../lib/quoteText";
import { loadOpenChat } from "../lib/openChatStorage";
import { useChatDocuments } from "./useChatDocuments";
import { useChatFolders } from "./useChatFolders";
import { useChatHistory } from "./useChatHistory";
import { useChatSession } from "./useChatSession";
import type { TurnFinishOutcome } from "../lib/chatStreamStore";

export type QueuedTurn = {
  chatId: string;
  draft: string;
  quote: string;
};

export function useChatWorkspace(userId: string | null, userSystemPrompt = "") {
  const { config } = useAppConfig();
  const showToast = useToast();
  const confirm = useConfirm();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1024,
  );
  const [draft, setDraftState] = useState(() => loadChatDraft(null, { userId }));
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [pendingQuote, setPendingQuoteState] = useState(() => loadChatQuote(null, { userId }));
  const pendingQuoteRef = useRef(pendingQuote);
  pendingQuoteRef.current = pendingQuote;
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const [searchReveal, setSearchReveal] = useState<{
    messageId: string;
    query: string;
    nonce: number;
  } | null>(null);
  const searchRevealNonceRef = useRef(0);
  const [contextTokens, setContextTokens] = useState<number | null>(null);
  const [contextBaseline, setContextBaseline] = useState<number | null>(null);
  const [contextDocBaseline, setContextDocBaseline] = useState(0);
  const [contextDocBaselineReady, setContextDocBaselineReady] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<DocumentPublic | null>(null);
  const [docsDrawerOpen, setDocsDrawerOpen] = useState(false);
  const [queuedByChat, setQueuedByChat] = useState<Record<string, QueuedTurn>>({});
  const queuedByChatRef = useRef(queuedByChat);
  queuedByChatRef.current = queuedByChat;
  const [pendingQueuedSend, setPendingQueuedSend] = useState<QueuedTurn | null>(null);
  const lastUserIdRef = useRef<string | null | undefined>(undefined);
  const prevBusyStateRef = useRef<{ chatId: string | null; busy: boolean }>({
    chatId: null,
    busy: false,
  });
  const ephemeralChatIdRef = useRef<string | null>(null);
  const ensureChatPromiseRef = useRef<Promise<string | null> | null>(null);
  const isChatBusyRef = useRef<(chatId: string) => boolean>(() => false);
  const workspaceSwitchGenRef = useRef(0);
  const [creatingChat, setCreatingChat] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);

  const history = useChatHistory({ userId, showToast });
  const msgsRef = useRef(history.msgs);
  msgsRef.current = history.msgs;
  const activeChatIdRef = history.activeChatIdRef;

  const resolveDraftOwner = useCallback(
    (chatId: string | null): string | null =>
      chatId && ephemeralChatIdRef.current === chatId ? null : chatId,
    [],
  );

  const setDraft = useCallback<Dispatch<SetStateAction<string>>>(
    (next) => {
      const owner = resolveDraftOwner(activeChatIdRef.current);
      const resolved = typeof next === "function" ? next(draftRef.current) : next;
      draftRef.current = resolved;
      saveChatDraft(owner, resolved, { userId });
      setDraftState(resolved);
    },
    [activeChatIdRef, resolveDraftOwner, userId],
  );

  const setPendingQuote = useCallback(
    (next: string) => {
      const owner = resolveDraftOwner(activeChatIdRef.current);
      const normalized = next.replace(/\r\n?/g, "\n").trim();
      pendingQuoteRef.current = normalized;
      saveChatQuote(owner, normalized, { userId });
      setPendingQuoteState(normalized);
    },
    [activeChatIdRef, resolveDraftOwner, userId],
  );

  const clearPendingQuote = useCallback(() => {
    setPendingQuote("");
  }, [setPendingQuote]);

  const restoreDraftForChat = useCallback(
    (chatId: string | null) => {
      const owner = resolveDraftOwner(chatId);
      const loadedDraft = loadChatDraft(owner, { userId });
      const loadedQuote = loadChatQuote(owner, { userId });
      draftRef.current = loadedDraft;
      pendingQuoteRef.current = loadedQuote;
      setDraftState(loadedDraft);
      setPendingQuoteState(loadedQuote);
    },
    [resolveDraftOwner, userId],
  );

  const folders = useChatFolders({
    showToast,
    onFolderDeleted: history.clearFolderFromHistory,
  });

  const handleDocumentRemovedFromMsgs = useCallback(
    (docId: string) => {
      history.setMsgs((prev) =>
        prev.map((msg) =>
          msg.attachments && msg.attachments.some((a) => a.id === docId)
            ? { ...msg, attachments: msg.attachments.filter((a) => a.id !== docId) }
            : msg,
        ),
      );
      setPreviewDoc((prev) => (prev?.id === docId ? null : prev));
      setContextTokens(null);
    },
    [history.setMsgs],
  );

  const ensureActiveChatId = useCallback(async (): Promise<string | null> => {
    if (activeChatIdRef.current) return activeChatIdRef.current;
    if (ensureChatPromiseRef.current) return ensureChatPromiseRef.current;

    const gen = workspaceSwitchGenRef.current;
    setCreatingChat(true);
    const promise: Promise<string | null> = chatApi
      .create()
      .then((created) => {
        if (workspaceSwitchGenRef.current !== gen) {
          void chatApi.remove(created.id).catch(() => {});
          return null;
        }
        // Only adopt the newly created chat if the user hasn't opened another one meanwhile.
        if (activeChatIdRef.current === null) {
          ephemeralChatIdRef.current = created.id;
          history.setActiveChatId(created.id);
          return created.id;
        }
        void chatApi.remove(created.id).catch(() => {});
        return activeChatIdRef.current;
      })
      .finally(() => {
        if (ensureChatPromiseRef.current === promise) {
          ensureChatPromiseRef.current = null;
          setCreatingChat(false);
        }
      });

    ensureChatPromiseRef.current = promise;
    return promise;
  }, [activeChatIdRef, history.setActiveChatId]);

  useEffect(() => () => {
    workspaceSwitchGenRef.current += 1;
    const ephemeralId = ephemeralChatIdRef.current;
    ephemeralChatIdRef.current = null;
    ensureChatPromiseRef.current = null;
    if (ephemeralId && !isChatBusyRef.current(ephemeralId)) {
      void chatApi.remove(ephemeralId).catch(() => {});
    }
  }, []);

  const documents = useChatDocuments({
    activeChatId: history.activeChatId,
    activeChatIdRef,
    setActiveChatId: history.setActiveChatId,
    ensureChatId: ensureActiveChatId,
    ephemeralChatIdRef,
    hasMessages: () => msgsRef.current.length > 0,
    isChatBusy: (chatId) => isChatBusyRef.current(chatId),
    config,
    showToast,
    onDocumentRemoved: handleDocumentRemovedFromMsgs,
  });

  const restoreQueuedToDraft = useCallback(
    (chatId: string, queued: QueuedTurn) => {
      if (activeChatIdRef.current === chatId) {
        const merged = mergeQueuedIntoDraft(
          draftRef.current,
          pendingQuoteRef.current,
          queued,
        );
        setDraft(merged.draft);
        if (merged.quote !== pendingQuoteRef.current) {
          setPendingQuote(merged.quote);
        }
        return;
      }
      const existingDraft = loadChatDraft(chatId, { userId });
      const existingQuote = loadChatQuote(chatId, { userId });
      const merged = mergeQueuedIntoDraft(existingDraft, existingQuote, queued);
      saveChatDraft(chatId, merged.draft, { userId });
      if (merged.quote !== existingQuote) {
        saveChatQuote(chatId, merged.quote, { userId });
      }
    },
    [activeChatIdRef, setDraft, setPendingQuote, userId],
  );

  const handleTurnFinished = useCallback(
    (chatId: string, outcome: TurnFinishOutcome) => {
      const queued = queuedByChatRef.current[chatId];
      if (!queued) return;
      const next = { ...queuedByChatRef.current };
      delete next[chatId];
      queuedByChatRef.current = next;
      setQueuedByChat(next);

      if (outcome === "done" && activeChatIdRef.current === chatId) {
        setPendingQueuedSend(queued);
        return;
      }
      restoreQueuedToDraft(chatId, queued);
      if (outcome === "done") {
        showToast("Ответ готов — отложенный вопрос сохранён в черновике", "default", 3200);
      } else if (outcome === "error") {
        showToast("Отправка из очереди отменена из-за ошибки ответа", "warn", 3200);
      }
    },
    [activeChatIdRef, restoreQueuedToDraft, showToast],
  );

  const session = useChatSession({
    msgs: history.msgs,
    setMsgs: history.setMsgs,
    activeChatId: history.activeChatId,
    activeChatIdRef,
    setActiveChatId: history.setActiveChatId,
    persistChatTurn: history.persistChatTurn,
    refreshHistory: history.refreshHistory,
    setChat: setDraft,
    config,
    showToast,
    onTurnFinished: handleTurnFinished,
  });
  isChatBusyRef.current = session.isChatBusy;

  const handleUsage = useCallback(
    (chatId: string, tokens: number) => {
      if (activeChatIdRef.current === chatId) {
        setContextTokens(tokens);
      }
    },
    [activeChatIdRef],
  );

  const openHistoryItem = useCallback(
    (item: HistoryItem, target?: { messageId?: string | null; query?: string }) => {
      if (typeof window !== "undefined" && window.innerWidth < 1024) {
        setSidebarCollapsed(true);
      }
      const prevChatId = activeChatIdRef.current;
      const isSwitchingChat = prevChatId !== item.id;
      if (isSwitchingChat) {
        const prevOwner = resolveDraftOwner(prevChatId);
        saveChatDraft(prevOwner, draftRef.current, { userId });
        saveChatQuote(prevOwner, pendingQuoteRef.current, { userId });
      }
      workspaceSwitchGenRef.current += 1;
      ensureChatPromiseRef.current = null;
      setCreatingChat(false);
      documents.clearForChatSwitch();
      setContextTokens(null);
      setPreviewDoc(null);
      setDocsDrawerOpen(false);
      const searchQuery = target?.query?.trim() ?? "";
      const searchMessageId = target?.messageId ?? null;
      if (searchMessageId && searchQuery) {
        searchRevealNonceRef.current += 1;
        setSearchReveal({
          messageId: searchMessageId,
          query: searchQuery,
          nonce: searchRevealNonceRef.current,
        });
        setFocusMessageId(null);
      } else {
        setSearchReveal(null);
        setFocusMessageId(searchMessageId);
      }
      if (isSwitchingChat) {
        restoreDraftForChat(item.id);
      }
      return history.openChat(item, session.getLiveChat(item.id)).then((result) => {
        if (!result) {
          if (activeChatIdRef.current === null) {
            restoreDraftForChat(null);
          }
          return;
        }
        setContextTokens(result.contextTokens);
        if (result.needsDocumentsFetch) {
          void documents.refreshDocuments(result.chatId);
        } else {
          documents.replaceChatDocuments(result.chatId, result.documents);
        }
        if (result.generating) {
          void session.attach(result.chatId, result.messages, { onUsage: handleUsage });
        }
      });
    },
    [
      activeChatIdRef,
      documents.clearForChatSwitch,
      documents.refreshDocuments,
      documents.replaceChatDocuments,
      handleUsage,
      history.openChat,
      resolveDraftOwner,
      restoreDraftForChat,
      session.attach,
      session.getLiveChat,
      userId,
    ],
  );

  const openHistoryItemRef = useRef(openHistoryItem);
  openHistoryItemRef.current = openHistoryItem;
  const resetAllRef = useRef(session.resetAll);
  resetAllRef.current = session.resetAll;
  const startNewChatRef = useRef(history.startNewChat);
  startNewChatRef.current = history.startNewChat;
  const clearDocsRef = useRef(documents.clearForChatSwitch);
  clearDocsRef.current = documents.clearForChatSwitch;

  const { setHistory } = history;
  const { setFolders } = folders;

  useEffect(() => {
    let cancelled = false;
    const switchedUser = lastUserIdRef.current !== undefined && lastUserIdRef.current !== userId;
    lastUserIdRef.current = userId;
    if (switchedUser) {
      resetAllRef.current();
      clearDocsRef.current();
      startNewChatRef.current();
      setHistory([]);
      setFolders([]);
      const loadedDraft = loadChatDraft(null, { userId });
      const loadedQuote = loadChatQuote(null, { userId });
      draftRef.current = loadedDraft;
      pendingQuoteRef.current = loadedQuote;
      setDraftState(loadedDraft);
      setPendingQuoteState(loadedQuote);
      setPreviewDoc(null);
      setDocsDrawerOpen(false);
      queuedByChatRef.current = {};
      setQueuedByChat({});
      setPendingQueuedSend(null);
    }

    setInitialLoading(true);
    void Promise.all([chatApi.list(), folderApi.list()])
      .then(async ([chats, remoteFolders]) => {
        if (cancelled) return;
        setHistory(chats.map(toHistoryItem));
        setFolders(sortFolders(remoteFolders.map(toHistoryFolder)));
        const savedId = loadOpenChat(userId);
        const item = chats.find((chat) => chat.id === savedId);
        if (item) {
          await openHistoryItemRef.current(toHistoryItem(item));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHistory([]);
          setFolders([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInitialLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [userId, setFolders, setHistory]);

  const handleChatDeleted = useCallback(
    (deletedChatId: string, wasActive: boolean) => {
      session.detach(deletedChatId);
      clearChatDraft(deletedChatId, { userId });
      clearChatQuote(deletedChatId, { userId });
      if (queuedByChatRef.current[deletedChatId]) {
        const next = { ...queuedByChatRef.current };
        delete next[deletedChatId];
        queuedByChatRef.current = next;
        setQueuedByChat(next);
      }
      setPendingQueuedSend((prev) => (prev?.chatId === deletedChatId ? null : prev));
      if (wasActive) {
        workspaceSwitchGenRef.current += 1;
        ensureChatPromiseRef.current = null;
        setCreatingChat(false);
        documents.clearForChatSwitch();
        restoreDraftForChat(null);
        setContextTokens(null);
        setPreviewDoc(null);
        setDocsDrawerOpen(false);
      }
    },
    [documents.clearForChatSwitch, restoreDraftForChat, session.detach, userId],
  );

  const deleteChat = useCallback(
    (chatId: string) => history.deleteChat(chatId, handleChatDeleted),
    [handleChatDeleted, history.deleteChat],
  );

  const dropRemovedChat = history.dropRemovedChat;
  useEffect(
    () => onChatRemoved((chatId) => dropRemovedChat(chatId, handleChatDeleted)),
    [dropRemovedChat, handleChatDeleted],
  );

  const composerBusy = Boolean(
    (history.activeChatId && session.busyChatIds.includes(history.activeChatId)) ||
      (!history.activeChatId &&
        session.busyChatIds.length > 0 &&
        history.msgs.some((msg) => msg.pending)),
  );

  // Sync message_seq / updated document list once a turn finishes streaming in the same chat.
  useEffect(() => {
    const prev = prevBusyStateRef.current;
    if (
      prev.busy &&
      !composerBusy &&
      prev.chatId &&
      prev.chatId === history.activeChatId
    ) {
      void documents.refreshDocuments(history.activeChatId);
    }
    prevBusyStateRef.current = { chatId: history.activeChatId, busy: composerBusy };
  }, [composerBusy, documents.refreshDocuments, history.activeChatId]);

  // Auto-close drawer when last document is removed.
  useEffect(() => {
    if (docsDrawerOpen && documents.allDocuments.length === 0) {
      setDocsDrawerOpen(false);
    }
  }, [docsDrawerOpen, documents.allDocuments.length]);

  const otherBusyIds = session.busyChatIds.filter((id) => id !== history.activeChatId);
  const historyTokens = useMemo(() => estimateMessagesTokens(history.msgs), [history.msgs]);
  const personalPromptTokens = useMemo(
    () => (userSystemPrompt.trim() ? estimateTextTokens(userSystemPrompt) : 0),
    [userSystemPrompt],
  );
  const modelContextWindow = config.model_context_window ?? 40_000;
  const maxVisionImages = documents.limits.maxVisionImages;
  const messageCount = history.msgs.length;
  const localHistoryTokens = historyTokens + personalPromptTokens;
  const usedHistoryTokens = useMemo(() => {
    if (contextTokens == null || contextBaseline == null || !contextDocBaselineReady) {
      return localHistoryTokens;
    }
    return Math.max(
      0,
      projectContextTokens(contextTokens, localHistoryTokens, contextBaseline) - contextDocBaseline,
    );
  }, [
    contextBaseline,
    contextDocBaseline,
    contextDocBaselineReady,
    contextTokens,
    localHistoryTokens,
  ]);
  const effectiveMaxDocTokens = useMemo(
    () =>
      turnDocumentBudget(
        effectiveDocumentContextBudget(documents.limits.maxContextTokens, modelContextWindow),
        modelContextWindow,
        usedHistoryTokens,
        messageCount,
      ),
    [
      documents.limits.maxContextTokens,
      modelContextWindow,
      usedHistoryTokens,
      messageCount,
    ],
  );
  const documentSummary = useMemo(
    () =>
      summarizeDocumentContext(
        documents.allDocuments,
        effectiveMaxDocTokens,
        maxVisionImages,
      ),
    [documents.allDocuments, effectiveMaxDocTokens, maxVisionImages],
  );
  const documentTokens = documentSummary.cappedTotal;
  const historyMsgsRef = useRef(history.msgs);
  historyMsgsRef.current = history.msgs;
  const personalPromptTokensRef = useRef(personalPromptTokens);
  personalPromptTokensRef.current = personalPromptTokens;

  useEffect(() => {
    setContextDocBaselineReady(false);
    if (contextTokens == null) {
      setContextBaseline(null);
      setContextDocBaseline(0);
      return;
    }
    setContextBaseline(
      estimateMeasuredPromptTokens(historyMsgsRef.current, personalPromptTokensRef.current),
    );
  }, [contextTokens, history.activeChatId]);

  useEffect(() => {
    if (contextTokens == null || contextDocBaselineReady) return;
    if (!documents.documentsHydrated) return;
    setContextDocBaseline(documentTokens);
    setContextDocBaselineReady(true);
  }, [contextTokens, contextDocBaselineReady, documents.documentsHydrated, documentTokens]);

  const composedMessage = useMemo(
    () => composeMessageWithQuote(pendingQuote, draft),
    [pendingQuote, draft],
  );
  const composedLength = composedMessage.trim().length;
  const contextEstimate = useMemo(() => {
    const draftTokens = composedMessage ? estimateTextTokens(composedMessage) : 0;
    const localChatTokens = historyTokens + personalPromptTokens + draftTokens;
    if (contextTokens == null || contextBaseline == null) {
      return buildContextEstimate(localChatTokens, modelContextWindow, documentTokens);
    }
    // Provider prompt_tokens already includes the dialog, system text, and files from that request.
    const projected = projectContextTokens(contextTokens, localChatTokens, contextBaseline);
    const extraDocs = contextDocBaselineReady
      ? Math.max(0, documentTokens - contextDocBaseline)
      : 0;
    const total = projected + extraDocs;
    const docsShown = Math.min(documentTokens, total);
    return buildContextEstimate(total - docsShown, modelContextWindow, docsShown);
  }, [
    historyTokens,
    personalPromptTokens,
    composedMessage,
    contextTokens,
    contextBaseline,
    contextDocBaseline,
    contextDocBaselineReady,
    modelContextWindow,
    documentTokens,
  ]);

  const queuedTurn = history.activeChatId ? queuedByChat[history.activeChatId] ?? null : null;
  const overLimit = composedLength > config.message_max_length;
  const canSend =
    !composerBusy &&
    !creatingChat &&
    !documents.hasUploading &&
    !overLimit &&
    (draft.trim().length > 0 || documents.readyPending.length > 0);
  const canQueue =
    composerBusy &&
    Boolean(history.activeChatId) &&
    !creatingChat &&
    !documents.hasUploading &&
    documents.readyPending.length === 0 &&
    !overLimit &&
    !queuedTurn &&
    draft.trim().length > 0;

  const startNewChat = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setSidebarCollapsed(true);
    }
    const prevOwner = resolveDraftOwner(activeChatIdRef.current);
    saveChatDraft(prevOwner, draftRef.current, { userId });
    saveChatQuote(prevOwner, pendingQuoteRef.current, { userId });
    workspaceSwitchGenRef.current += 1;
    ensureChatPromiseRef.current = null;
    setCreatingChat(false);
    documents.clearForChatSwitch();
    history.startNewChat();
    restoreDraftForChat(null);
    setFocusMessageId(null);
    setContextTokens(null);
    setPreviewDoc(null);
    setDocsDrawerOpen(false);
  }, [
    activeChatIdRef,
    documents.clearForChatSwitch,
    history.startNewChat,
    resolveDraftOwner,
    restoreDraftForChat,
    userId,
  ]);

  const requestDeleteDocument = useCallback(
    async (doc: DocumentPublic) => {
      const isImg = isImageDocument(doc);
      const ok = await confirm({
        title: isImg ? "Удалить изображение?" : "Удалить документ?",
        eyebrow: "Файлы чата",
        message: `«${doc.original_filename}» будет удалён из контекста этого чата.`,
        confirmLabel: "Удалить",
        danger: true,
      });
      if (!ok) return false;
      return documents.removeDocument(doc.id);
    },
    [confirm, documents.removeDocument],
  );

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

  const clearFocusMessage = useCallback(() => setFocusMessageId(null), []);
  const clearSearchReveal = useCallback(() => setSearchReveal(null), []);
  const focusMessage = useCallback((messageId: string | null) => {
    if (!messageId) return;
    setFocusMessageId(null);
    window.requestAnimationFrame(() => setFocusMessageId(messageId));
  }, []);
  const toggleSidebar = useCallback(() => setSidebarCollapsed((c) => !c), []);
  const handleSendFailed = useCallback(
    (chatId: string, info?: { remainingMessages: number }) => {
      const hasRemainingMsgs = info ? info.remainingMessages > 0 : msgsRef.current.length > 0;
      if (
        ephemeralChatIdRef.current === chatId &&
        !hasRemainingMsgs &&
        documents.allDocuments.length === 0 &&
        documents.pending.length === 0
      ) {
        ephemeralChatIdRef.current = null;
        if (activeChatIdRef.current === chatId) {
          history.setActiveChatId(null);
        }
        void chatApi
          .remove(chatId)
          .catch(() => {})
          .finally(() => {
            void history.refreshHistory().catch(() => {});
          });
      }
    },
    [
      activeChatIdRef,
      documents.allDocuments.length,
      documents.pending.length,
      history.refreshHistory,
      history.setActiveChatId,
    ],
  );
  const send = useCallback(() => {
    setFocusMessageId(null);
    const wasNewChat =
      activeChatIdRef.current === null ||
      ephemeralChatIdRef.current === activeChatIdRef.current;
    const readyDocs = documents.readyPending.map((item) => item.doc);
    const docIds = readyDocs.map((doc) => doc.id);
    const payloadText = composeMessageWithQuote(pendingQuoteRef.current, draftRef.current);
    void session.send(payloadText, {
      documentIds: docIds,
      attachments: readyDocs,
      ensureChatId: ensureActiveChatId,
      onSent: (chatId) => {
        documents.promoteEphemeralChat(chatId);
        if (wasNewChat) {
          clearChatDraft(null, { userId });
          clearChatQuote(null, { userId });
        }
        clearChatDraft(chatId, { userId });
        clearChatQuote(chatId, { userId });
        if (activeChatIdRef.current === chatId) {
          pendingQuoteRef.current = "";
          setPendingQuoteState("");
        }
        if (docIds.length > 0 && activeChatIdRef.current === chatId) {
          documents.markPendingSent(docIds);
        }
      },
      onSendFailed: handleSendFailed,
      onUsage: handleUsage,
    });
  }, [
    activeChatIdRef,
    documents.markPendingSent,
    documents.promoteEphemeralChat,
    documents.readyPending,
    ensureActiveChatId,
    handleSendFailed,
    handleUsage,
    session.send,
    userId,
  ]);
  const retryPrompt = useCallback(
    (promptText: string, attachments?: DocumentPublic[]) => {
      const trimmed = promptText.trim();
      const validAttachments = (attachments ?? []).filter((doc) => !doc.deleted_at);
      if ((!trimmed && validAttachments.length === 0) || composerBusy || creatingChat) return;
      if (activeChatIdRef.current && session.isChatBusy(activeChatIdRef.current)) return;
      setFocusMessageId(null);
      void session.send(trimmed, {
        preserveDraft: true,
        documentIds: validAttachments.map((doc) => doc.id),
        attachments: validAttachments,
        ensureChatId: ensureActiveChatId,
        onSent: (chatId) => {
          documents.promoteEphemeralChat(chatId);
        },
        onSendFailed: handleSendFailed,
        onUsage: handleUsage,
      });
    },
    [
      activeChatIdRef,
      composerBusy,
      creatingChat,
      documents.promoteEphemeralChat,
      ensureActiveChatId,
      handleSendFailed,
      handleUsage,
      session.isChatBusy,
      session.send,
    ],
  );
  const stopActive = useCallback(
    () => session.stop(history.activeChatId),
    [history.activeChatId, session.stop],
  );
  const queueCurrentDraft = useCallback(() => {
    const chatId = activeChatIdRef.current;
    if (!canQueue || !chatId) return;
    const queued: QueuedTurn = {
      chatId,
      draft: draftRef.current.trim(),
      quote: pendingQuoteRef.current,
    };
    const next = { ...queuedByChatRef.current, [chatId]: queued };
    queuedByChatRef.current = next;
    setQueuedByChat(next);
    setDraft("");
    clearPendingQuote();
    clearChatDraft(chatId, { userId });
    clearChatQuote(chatId, { userId });
  }, [activeChatIdRef, canQueue, clearPendingQuote, setDraft, userId]);

  const cancelQueuedTurn = useCallback(() => {
    const chatId = activeChatIdRef.current;
    if (!chatId) return;
    const queued = queuedByChatRef.current[chatId];
    if (!queued) return;
    const next = { ...queuedByChatRef.current };
    delete next[chatId];
    queuedByChatRef.current = next;
    setQueuedByChat(next);
    restoreQueuedToDraft(chatId, queued);
  }, [activeChatIdRef, restoreQueuedToDraft]);

  useEffect(() => {
    if (!pendingQueuedSend) return;
    const queued = pendingQueuedSend;
    setPendingQueuedSend(null);
    if (
      activeChatIdRef.current !== queued.chatId ||
      session.isChatBusy(queued.chatId)
    ) {
      restoreQueuedToDraft(queued.chatId, queued);
      return;
    }
    setFocusMessageId(null);
    const payloadText = composeMessageWithQuote(queued.quote, queued.draft);
    void session.send(payloadText, {
      preserveDraft: true,
      ensureChatId: ensureActiveChatId,
      onSent: (chatId) => {
        documents.promoteEphemeralChat(chatId);
      },
      onSendFailed: handleSendFailed,
      onUsage: handleUsage,
    });
  }, [
    activeChatIdRef,
    documents.promoteEphemeralChat,
    ensureActiveChatId,
    handleSendFailed,
    handleUsage,
    pendingQueuedSend,
    restoreQueuedToDraft,
    session.isChatBusy,
    session.send,
  ]);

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
    pendingQuote,
    setPendingQuote,
    clearPendingQuote,
    composedLength,
    busyChatIds: session.busyChatIds,
    composerBusy,
    otherBusyIds,
    contextEstimate,
    effectiveMaxDocTokens,
    maxVisionImages,
    focusMessageId,
    focusMessage,
    clearFocusMessage,
    searchReveal,
    clearSearchReveal,
    overLimit,
    canSend,
    queuedTurn,
    canQueue,
    queueCurrentDraft,
    cancelQueuedTurn,
    initialLoading,
    documents,
    previewDoc,
    setPreviewDoc,
    docsDrawerOpen,
    setDocsDrawerOpen,
    requestDeleteDocument,
    startNewChat,
    send,
    retryPrompt,
    stopActive,
    stopChat: session.stop,
    chatHandlers,
    folderHandlers,
  };
}
