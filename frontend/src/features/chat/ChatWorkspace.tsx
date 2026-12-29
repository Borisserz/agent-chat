/** Single-entry ChatWorkspace shell owning sidebar, transcript, scroll, composer, and shortcuts. */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
} from "react";
import { usePresence } from "../../shared/hooks/usePresence";
import { useToast } from "../../shared/providers/ToastProvider";
import {
  IconArrowDown,
  IconFileText,
  IconHelp,
  IconPanelLeft,
  IconPlus,
} from "../../shared/ui/icons";
import { ThemePullCord } from "../../shared/theme-cord";
import { WinterGarland, WinterSnowCanvas, WinterSnowman } from "../../shared/winter";
import type { AuthUser } from "../../types/auth";
import { ChatComposer } from "./components/ChatComposer";
import { ChatDocumentsDrawer } from "./components/ChatDocumentsDrawer";
import { ChatMessages } from "./components/ChatMessages";
import { DocumentPreviewDialog } from "../../shared/documents";
import { GenerationBanner } from "./components/GenerationBanner";
import { QuotePopover } from "./components/QuotePopover";
import { ThreadFindBar } from "./components/ThreadFindBar";
import { ThreadJumpRail } from "./components/ThreadJumpRail";
import { useAutoResize } from "./hooks/useAutoResize";
import { useChatScroll } from "./hooks/useChatScroll";
import { useChatWorkspace } from "./hooks/useChatWorkspace";
import {
  formatAllowedExtensionsLabel,
  getAllAllowedUploadExtensions,
} from "./lib/documents";
import { appendReusePrompt } from "./lib/quoteText";
import { Sidebar, type SidebarFooterConfig } from "./sidebar/Sidebar";
import { SidebarActionsProvider } from "./sidebar/SidebarActionsContext";

export type ChatWorkspaceProps = {
  currentUser: AuthUser | null;
  releaseVersion: string;
  releaseUnseen: boolean;
  onOpenSettings: () => void;
  onOpenAdmin?: () => void;
  onOpenHelp: () => void;
  onOpenRelease: () => void;
  onSignOut?: () => void;
};

export function ChatWorkspace({
  currentUser,
  releaseVersion,
  releaseUnseen,
  onOpenSettings,
  onOpenAdmin,
  onOpenHelp,
  onOpenRelease,
  onSignOut,
}: ChatWorkspaceProps) {
  const chatRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const topbarRef = useRef<HTMLElement>(null);
  const stickBottom = useRef(true);
  const reuseRafRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const [dragActive, setDragActive] = useState(false);

  const showToast = useToast();
  const workspace = useChatWorkspace(
    currentUser?.id ?? null,
    currentUser?.system_prompt ?? "",
  );
  const { config, documents } = workspace;

  useEffect(() => {
    document.title = workspace.chatTitle
      ? `${workspace.chatTitle} · Agent Chat`
      : "Agent Chat";
  }, [workspace.chatTitle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.code === "Backslash" &&
        !event.altKey &&
        !event.shiftKey &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        event.preventDefault();
        workspace.toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [workspace.toggleSidebar]);

  useEffect(() => {
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setDragActive(false);
    };
    window.addEventListener("dragend", resetDrag);
    window.addEventListener("drop", resetDrag);
    window.addEventListener("blur", resetDrag);
    return () => {
      window.removeEventListener("dragend", resetDrag);
      window.removeEventListener("drop", resetDrag);
      window.removeEventListener("blur", resetDrag);
    };
  }, []);

  useEffect(
    () => () => {
      if (reuseRafRef.current !== null) {
        window.cancelAnimationFrame(reuseRafRef.current);
        reuseRafRef.current = null;
      }
    },
    [],
  );

  const composerMultiline = useAutoResize(workspace.draft, chatRef);
  useEffect(() => {
    if (workspace.focusMessageId) stickBottom.current = false;
  }, [workspace.focusMessageId]);

  const { showScrollBottom, scrollToBottom } = useChatScroll({
    msgs: workspace.msgs,
    messagesRef,
    stickBottom,
    holdPosition: Boolean(workspace.focusMessageId),
  });
  const scrollBtn = usePresence(showScrollBottom, 130);
  const handleScrollToBottom = useCallback(() => {
    workspace.clearFocusMessage();
    scrollToBottom();
  }, [workspace.clearFocusMessage, scrollToBottom]);

  const lastUserMessage = useMemo(() => {
    for (let i = workspace.msgs.length - 1; i >= 0; i -= 1) {
      if (workspace.msgs[i].role === "user") return workspace.msgs[i].text;
    }
    return undefined;
  }, [workspace.msgs]);

  const otherBusyId = workspace.otherBusyIds[0] ?? null;
  const otherBusyItem = useMemo(
    () => (otherBusyId ? workspace.history.find((h) => h.id === otherBusyId) ?? null : null),
    [workspace.history, otherBusyId],
  );

  const handleRailJump = useCallback(
    (messageId: string) => {
      stickBottom.current = false;
      workspace.focusMessage(messageId);
    },
    [workspace.focusMessage],
  );

  const [greetingEpoch, setGreetingEpoch] = useState(0);
  const handleNewChat = useCallback(() => {
    workspace.startNewChat();
    setGreetingEpoch((value) => value + 1);
    chatRef.current?.focus();
  }, [workspace.startNewChat]);

  const focusComposerEnd = useCallback(() => {
    if (reuseRafRef.current !== null) {
      window.cancelAnimationFrame(reuseRafRef.current);
    }
    reuseRafRef.current = window.requestAnimationFrame(() => {
      reuseRafRef.current = null;
      const el = chatRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  }, []);

  const handleReusePrompt = useCallback(
    (text: string) => {
      workspace.setDraft((prev) => appendReusePrompt(prev, text));
      focusComposerEnd();
    },
    [workspace.setDraft, focusComposerEnd],
  );

  const handleQuoteSelection = useCallback(
    (selectedText: string) => {
      const normalized = selectedText.replace(/\r\n?/g, "\n").trim();
      if (!normalized) return;
      workspace.setPendingQuote(normalized);
      focusComposerEnd();
    },
    [workspace.setPendingQuote, focusComposerEnd],
  );

  const handleCancelQueue = useCallback(() => {
    workspace.cancelQueuedTurn();
    focusComposerEnd();
  }, [workspace.cancelQueuedTurn, focusComposerEnd]);

  const handleFindJump = useCallback(
    (messageId: string | null, needsPulse: boolean) => {
      stickBottom.current = false;
      if (needsPulse && messageId) {
        workspace.focusMessage(messageId);
      }
    },
    [workspace.focusMessage],
  );

  const generatingSet = useMemo(() => new Set(workspace.busyChatIds), [workspace.busyChatIds]);
  const sidebarActions = useMemo(
    () => ({
      activeChatId: workspace.activeChatId,
      history: workspace.history,
      folders: workspace.folders,
      generatingChatIds: generatingSet,
      chatHandlers: workspace.chatHandlers,
      folderHandlers: workspace.folderHandlers,
      searchQueryMaxLength: config.search_query_max_length,
      folderNameMaxLength: config.folder_name_max_length,
      chatTitleMaxLength: config.chat_title_max_length,
    }),
    [
      workspace.activeChatId,
      workspace.history,
      workspace.folders,
      generatingSet,
      workspace.chatHandlers,
      workspace.folderHandlers,
      config.search_query_max_length,
      config.folder_name_max_length,
      config.chat_title_max_length,
    ],
  );

  const sidebarFooter = useMemo<SidebarFooterConfig>(
    () => ({
      currentUser,
      releaseVersion,
      releaseUnseen,
      onOpenRelease,
      onSettings: onOpenSettings,
      onAdmin: onOpenAdmin,
      onSignOut,
    }),
    [
      currentUser,
      releaseVersion,
      releaseUnseen,
      onOpenRelease,
      onOpenSettings,
      onOpenAdmin,
      onSignOut,
    ],
  );

  const isEmptyHome = workspace.msgs.length === 0;
  const fillRatio = Math.max(0, Math.min(1, workspace.contextEstimate.ratio));
  const fillStage = fillRatio >= 0.85 ? "high" : fillRatio >= 0.7 ? "warn" : "calm";

  useEffect(() => {
    const topbar = topbarRef.current;
    const scroller = messagesRef.current;
    if (!topbar) return;
    if (isEmptyHome || !scroller) {
      topbar.style.setProperty("--topbar-scroll", "0");
      return;
    }
    const syncTopbar = () => {
      const progress = Math.min(1, Math.max(0, scroller.scrollTop / 36));
      topbar.style.setProperty("--topbar-scroll", progress.toFixed(3));
    };
    syncTopbar();
    scroller.addEventListener("scroll", syncTopbar, { passive: true });
    return () => scroller.removeEventListener("scroll", syncTopbar);
  }, [isEmptyHome, workspace.activeChatId]);
  const allAllowedExtensions = useMemo(
    () => getAllAllowedUploadExtensions(documents.limits),
    [documents.limits],
  );
  const acceptExtensions = useMemo(
    () => allAllowedExtensions.join(","),
    [allAllowedExtensions],
  );
  const formatsLabel = useMemo(
    () => formatAllowedExtensionsLabel(allAllowedExtensions),
    [allAllowedExtensions],
  );
  const docCount = documents.allDocuments.length;
  const anyDocHasWarnings = useMemo(
    () => documents.allDocuments.some((doc) => doc.warnings.length > 0),
    [documents.allDocuments],
  );

  const hasFiles = (event: DragEvent<HTMLElement>) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");

  const handleDragEnter = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (workspace.composerBusy || !hasFiles(event)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDragActive(true);
    },
    [workspace.composerBusy],
  );

  const handleDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  }, []);

  const notifyBusyAttachBlocked = useCallback(() => {
    showToast("Файлы можно прикрепить после завершения ответа", "default", 2600);
  }, [showToast]);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragActive(false);
      if (workspace.composerBusy) {
        notifyBusyAttachBlocked();
        return;
      }
      if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
        void documents.attachFiles(event.dataTransfer.files);
      }
    },
    [documents.attachFiles, notifyBusyAttachBlocked, workspace.composerBusy],
  );

  const handleAttachFiles = useCallback(
    (files: FileList | File[]) => {
      void documents.attachFiles(files);
    },
    [documents.attachFiles],
  );

  const handleRetryAttachment = useCallback(
    (localId: string) => {
      void documents.retryAttachment(localId);
    },
    [documents.retryAttachment],
  );

  const handleRemoveAttachment = useCallback(
    (localId: string) => {
      void documents.removePending(localId);
    },
    [documents.removePending],
  );

  const triggerFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  return (
    <div className="app-shell">
      {!workspace.sidebarCollapsed ? (
        <div
          className="sidebar-scrim"
          aria-hidden="true"
          onClick={() => workspace.setSidebarCollapsed(true)}
        />
      ) : null}

      <SidebarActionsProvider value={sidebarActions}>
        <Sidebar
          collapsed={workspace.sidebarCollapsed}
          initialLoading={workspace.initialLoading}
          onToggle={workspace.toggleSidebar}
          onNew={handleNewChat}
          footer={sidebarFooter}
        />
      </SidebarActionsProvider>

      <div className="shell-column">
        <main
          className="main chat-main"
          data-fill-stage={fillStage}
          style={{ "--chat-fill": String(fillRatio) } as CSSProperties}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <WinterSnowCanvas scope="chat" />
          {dragActive ? (
            <div className="chat-drop-overlay" aria-hidden="true">
              <div className="chat-drop-card">
                <IconFileText size={26} />
                <p className="chat-drop-title">Перетащите файлы или изображения</p>
                <p className="chat-drop-sub">{formatsLabel}</p>
              </div>
            </div>
          ) : null}

          <div className={`desk chat-desk${isEmptyHome ? " is-empty-home" : ""}`}>
            <header ref={topbarRef} className="chat-topbar">
              <div className="chat-topbar-left">
                {workspace.sidebarCollapsed ? (
                  <>
                    <button
                      type="button"
                      className="topbar-icon-btn"
                      onClick={workspace.toggleSidebar}
                      aria-label="Открыть меню"
                      title="Открыть меню (Ctrl+\)"
                    >
                      <IconPanelLeft size={17} />
                    </button>
                    <button
                      type="button"
                      className="topbar-icon-btn"
                      onClick={handleNewChat}
                      aria-label="Новый чат"
                      title="Новый чат"
                    >
                      <IconPlus size={17} />
                    </button>
                  </>
                ) : null}
                {!isEmptyHome && workspace.chatTitle ? (
                  <h1 className="chat-topbar-title" title={workspace.chatTitle}>
                    {workspace.chatTitle}
                  </h1>
                ) : null}
                {config.model_name ? (
                  <span className="chat-model-badge" title={config.model_name}>
                    {config.model_name}
                  </span>
                ) : null}
              </div>
              <div className="chat-topbar-right">
                {docCount > 0 ? (
                  <button
                    type="button"
                    className={`topbar-docs-btn${workspace.docsDrawerOpen ? " is-active" : ""}`}
                    onClick={() => workspace.setDocsDrawerOpen((open) => !open)}
                    aria-expanded={workspace.docsDrawerOpen}
                    title="Файлы чата"
                  >
                    <IconFileText size={14} />
                    <span>Файлы · {docCount}</span>
                    {anyDocHasWarnings ? (
                      <span className="topbar-docs-dot" aria-label="Есть предупреждения" />
                    ) : null}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="topbar-icon-btn"
                  title="Справка"
                  aria-label="Как пользоваться Agent Chat"
                  onClick={onOpenHelp}
                >
                  <IconHelp size={17} />
                </button>
                <ThemePullCord placement="chat" />
              </div>
            </header>

            <div className="chat-stage">
              <WinterGarland streaming={workspace.composerBusy} placement="chat" />
              <ThreadFindBar
                messagesRef={messagesRef}
                msgs={workspace.msgs}
                chatKey={workspace.activeChatId}
                onJumpToMatch={handleFindJump}
              />
              <ChatMessages
                msgs={workspace.msgs}
                messagesRef={messagesRef}
                busy={workspace.composerBusy}
                focusMessageId={workspace.focusMessageId}
                onFocusComplete={workspace.clearFocusMessage}
                onReusePrompt={handleReusePrompt}
                onRetry={workspace.retryPrompt}
                onPreviewDocument={workspace.setPreviewDoc}
                userName={currentUser?.name}
                greetingEpoch={greetingEpoch}
                greetingReady={!workspace.initialLoading}
              />
              <QuotePopover
                messagesRef={messagesRef}
                chatKey={workspace.activeChatId}
                enabled={!isEmptyHome}
                onQuote={handleQuoteSelection}
              />

              <ThreadJumpRail
                msgs={workspace.msgs}
                messagesRef={messagesRef}
                onJump={handleRailJump}
              />

              {scrollBtn.mounted ? (
                <div className="scroll-bottom-slot">
                  <button
                    type="button"
                    data-state={scrollBtn.state}
                    className={`scroll-bottom-btn${workspace.composerBusy ? " is-streaming-below" : ""}`}
                    onClick={handleScrollToBottom}
                    aria-label="Прокрутить вниз"
                    aria-hidden={scrollBtn.state === "closing" || undefined}
                    title="Прокрутить вниз"
                  >
                    <span className="scroll-bottom-ico" aria-hidden="true">
                      <IconArrowDown size={15} />
                    </span>
                    {workspace.composerBusy ? (
                      <span className="scroll-bottom-dot" aria-hidden="true" />
                    ) : null}
                  </button>
                </div>
              ) : null}

              <GenerationBanner
                open={Boolean(otherBusyId && !workspace.composerBusy)}
                chatTitle={otherBusyItem?.title ?? null}
                extraCount={Math.max(0, workspace.otherBusyIds.length - 1)}
                onOpen={
                  otherBusyItem
                    ? () => workspace.chatHandlers.onOpenHistory(otherBusyItem)
                    : undefined
                }
                onStop={() => {
                  if (otherBusyId) workspace.stopChat(otherBusyId);
                }}
              />

              <ChatComposer
                busy={workspace.composerBusy}
                canSend={workspace.canSend}
                queuedTurn={workspace.queuedTurn}
                canQueue={workspace.canQueue}
                chat={workspace.draft}
                pendingQuote={workspace.pendingQuote}
                composedLength={workspace.composedLength}
                chatRef={chatRef}
                fileInputRef={fileInputRef}
                acceptExtensions={acceptExtensions}
                pendingAttachments={documents.pending}
                multiline={composerMultiline}
                maxLength={config.message_max_length}
                overLimit={workspace.overLimit}
                contextEstimate={workspace.contextEstimate}
                showEmptyStage={isEmptyHome && !workspace.composerBusy}
                lastUserMessage={lastUserMessage}
                onChatChange={workspace.setDraft}
                onClearQuote={workspace.clearPendingQuote}
                onAttachFiles={handleAttachFiles}
                onBusyAttachBlocked={notifyBusyAttachBlocked}
                onPreviewDocument={workspace.setPreviewDoc}
                onRetryAttachment={handleRetryAttachment}
                onRemoveAttachment={handleRemoveAttachment}
                onSend={workspace.send}
                onStop={workspace.stopActive}
                onQueue={workspace.queueCurrentDraft}
                onCancelQueue={handleCancelQueue}
              />

              {!isEmptyHome ? (
                <WinterSnowman
                  variant="corner"
                  busy={workspace.composerBusy}
                  messageCount={workspace.msgs.length}
                />
              ) : null}
            </div>
          </div>
        </main>
      </div>

      <ChatDocumentsDrawer
        open={workspace.docsDrawerOpen}
        documents={documents.allDocuments}
        maxContextTokens={workspace.effectiveMaxDocTokens}
        maxVisionImages={workspace.maxVisionImages}
        disabled={workspace.composerBusy}
        onClose={() => workspace.setDocsDrawerOpen(false)}
        onPreview={workspace.setPreviewDoc}
        onDelete={workspace.requestDeleteDocument}
        onAddFiles={triggerFilePicker}
      />

      <DocumentPreviewDialog
        doc={workspace.previewDoc}
        onClose={() => workspace.setPreviewDoc(null)}
        onDelete={workspace.requestDeleteDocument}
        showToast={showToast}
      />
    </div>
  );
}
