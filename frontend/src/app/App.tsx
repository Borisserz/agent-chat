/** Agent Chat — thin composition root wiring global shell, chat workspace, and unified settings dialog. */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ChatComposer,
  ChatMessages,
  GenerationBanner,
  Sidebar,
  useAutoResize,
  useChatScroll,
  useChatWorkspace,
} from "../features/chat";
import {
  HelpModal,
  markReleaseSeen,
  RELEASE_VERSION,
  releaseIsUnseen,
  ReleaseSheet,
} from "../features/modals";
import { IconArrowDown, IconHelp, IconPanelLeft, IconPlus } from "../shared/ui/icons";
import { ToastBar } from "../shared/ui/ToastBar";
import type { AuthUser } from "../types/auth";
import { SettingsDialog, type SettingsTab } from "./SettingsDialog";
import { useAppConfig } from "./useAppConfig";
import { useHealthStatus } from "./useHealthStatus";
import { useToast } from "./useToast";

type AppProps = {
  currentUser: AuthUser | null;
  onSignOut?: () => void;
};

export default function App({ currentUser, onSignOut }: AppProps) {
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseUnseen, setReleaseUnseen] = useState(() => releaseIsUnseen());

  const chatRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);
  const reuseRafRef = useRef<number | null>(null);

  const {
    toast,
    toastTone,
    toastId,
    showToast,
    dismissToast,
    pauseToast,
    resumeToast,
  } = useToast();
  const config = useAppConfig();
  const { health, healthError, checking: healthChecking, refresh: refreshHealth } =
    useHealthStatus(settingsTab !== null);

  const workspace = useChatWorkspace({
    userId: currentUser?.id ?? null,
    config,
    showToast,
  });

  useEffect(() => {
    document.title = workspace.chatTitle
      ? `${workspace.chatTitle} · Agent Chat`
      : "Agent Chat";
  }, [workspace.chatTitle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "\\") {
        event.preventDefault();
        workspace.toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [workspace.toggleSidebar]);

  const composerMultiline = useAutoResize(workspace.draft, chatRef);
  const { showScrollBottom, scrollToBottom } = useChatScroll({
    msgs: workspace.msgs,
    messagesRef,
    stickBottom,
  });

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

  const handleOpenRelease = () => {
    markReleaseSeen();
    setReleaseUnseen(false);
    setReleaseOpen(true);
  };

  const handleNewChat = () => {
    workspace.startNewChat();
    chatRef.current?.focus();
  };

  const handleReusePrompt = useCallback(
    (text: string) => {
      workspace.setDraft(text);
      if (reuseRafRef.current !== null) {
        window.cancelAnimationFrame(reuseRafRef.current);
      }
      reuseRafRef.current = window.requestAnimationFrame(() => {
        reuseRafRef.current = null;
        chatRef.current?.focus();
      });
    },
    [workspace.setDraft],
  );

  useEffect(
    () => () => {
      if (reuseRafRef.current !== null) {
        window.cancelAnimationFrame(reuseRafRef.current);
        reuseRafRef.current = null;
      }
    },
    [],
  );

  const handleCloseHelp = useCallback(() => setHelpOpen(false), []);
  const handleCloseRelease = useCallback(() => setReleaseOpen(false), []);
  const handleCloseSettings = useCallback(() => setSettingsTab(null), []);
  const handleRefreshHealth = useCallback(() => {
    void refreshHealth();
  }, [refreshHealth]);

  const isEmptyHome = workspace.msgs.length === 0;

  return (
    <div className="chat-app">
      <ToastBar
        toast={toast}
        toastTone={toastTone}
        toastId={toastId}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
      />

      <div className="app-shell">
        {!workspace.sidebarCollapsed ? (
          <div
            className="sidebar-scrim"
            aria-hidden="true"
            onClick={() => workspace.setSidebarCollapsed(true)}
          />
        ) : null}

        <Sidebar
          collapsed={workspace.sidebarCollapsed}
          onToggle={workspace.toggleSidebar}
          activeChatId={workspace.activeChatId}
          history={workspace.history}
          folders={workspace.folders}
          chatHandlers={workspace.chatHandlers}
          folderHandlers={workspace.folderHandlers}
          generatingChatIds={workspace.busyChatIds}
          searchQueryMaxLength={config.search_query_max_length}
          folderNameMaxLength={config.folder_name_max_length}
          chatTitleMaxLength={config.chat_title_max_length}
          releaseVersion={RELEASE_VERSION}
          releaseUnseen={releaseUnseen}
          onOpenRelease={handleOpenRelease}
          onNew={handleNewChat}
          onSettings={() => setSettingsTab("profile")}
          onAdmin={
            currentUser?.role === "admin" ? () => setSettingsTab("archive") : undefined
          }
          currentUser={currentUser}
          onSignOut={onSignOut}
        />

        <div className="shell-column">
          <main
            className="main chat-main"
            style={{ "--chat-fill": String(workspace.contextEstimate.ratio) } as CSSProperties}
          >
            <div className={`desk chat-desk${isEmptyHome ? " is-empty-home" : ""}`}>
              <header className="chat-topbar">
                <div className="chat-topbar-left">
                  {workspace.sidebarCollapsed ? (
                    <>
                      <button
                        type="button"
                        className="topbar-icon-btn"
                        onClick={workspace.toggleSidebar}
                        aria-label="Открыть меню"
                        title="Открыть меню (⌘\)"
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
                </div>
                <div className="chat-topbar-right">
                  <button
                    type="button"
                    className="topbar-icon-btn"
                    title="Справка"
                    aria-label="Как пользоваться Agent Chat"
                    onClick={() => setHelpOpen(true)}
                  >
                    <IconHelp size={17} />
                  </button>
                </div>
              </header>

              <div className="chat-stage">
                <ChatMessages
                  msgs={workspace.msgs}
                  messagesRef={messagesRef}
                  onReusePrompt={handleReusePrompt}
                  onRetry={handleReusePrompt}
                />

                {showScrollBottom ? (
                  <div className="scroll-bottom-slot">
                    <button
                      type="button"
                      className={`scroll-bottom-btn${workspace.composerBusy ? " is-streaming-below" : ""}`}
                      onClick={scrollToBottom}
                      aria-label="Прокрутить вниз"
                      title="Прокрутить вниз"
                    >
                      <IconArrowDown size={15} />
                      {workspace.composerBusy ? (
                        <span className="scroll-bottom-dot" aria-hidden="true" />
                      ) : null}
                    </button>
                  </div>
                ) : null}

                {otherBusyId && !workspace.composerBusy ? (
                  <GenerationBanner
                    chatTitle={otherBusyItem?.title ?? null}
                    extraCount={Math.max(0, workspace.otherBusyIds.length - 1)}
                    onOpen={
                      otherBusyItem
                        ? () => workspace.chatHandlers.onOpenHistory(otherBusyItem)
                        : undefined
                    }
                    onStop={() => workspace.stopChat(otherBusyId)}
                  />
                ) : null}

                <ChatComposer
                  busy={workspace.composerBusy}
                  canSend={workspace.canSend}
                  chat={workspace.draft}
                  chatRef={chatRef}
                  multiline={composerMultiline}
                  maxLength={config.message_max_length}
                  overLimit={workspace.overLimit}
                  contextEstimate={workspace.contextEstimate}
                  showEmptyStage={isEmptyHome && !workspace.composerBusy}
                  lastUserMessage={lastUserMessage}
                  onChatChange={workspace.setDraft}
                  onSend={workspace.send}
                  onStop={workspace.stopActive}
                />
              </div>
            </div>
          </main>
        </div>
      </div>

      <HelpModal open={helpOpen} onClose={handleCloseHelp} />
      <ReleaseSheet open={releaseOpen} onClose={handleCloseRelease} />

      <SettingsDialog
        open={settingsTab !== null}
        initialTab={settingsTab ?? "profile"}
        onClose={handleCloseSettings}
        currentUser={currentUser}
        health={health}
        healthError={healthError}
        healthChecking={healthChecking}
        onRefreshHealth={handleRefreshHealth}
        onToast={showToast}
      />
    </div>
  );
}
