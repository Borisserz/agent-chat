/** Agent Chat — thin composition root wiring global shell, chat workspace, and modals. */

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { AdminPanel } from "../features/admin";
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
  SettingsModal,
} from "../features/modals";
import { IconHelp } from "../shared/ui/icons";
import { ToastBar } from "../shared/ui/ToastBar";
import type { AuthUser } from "../types/auth";
import { useAppConfig } from "./useAppConfig";
import { useHealthStatus } from "./useHealthStatus";
import { useToast } from "./useToast";

type AppProps = {
  currentUser?: AuthUser | null;
  onSignOut?: () => void;
};

export default function App({ currentUser = null, onSignOut }: AppProps = {}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseUnseen, setReleaseUnseen] = useState(() => releaseIsUnseen());

  const chatRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);

  const { toast, toastTone, showToast } = useToast();
  const config = useAppConfig();
  const { health, healthError, checking: healthChecking, refresh: refreshHealth } =
    useHealthStatus();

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

  const composerMultiline = useAutoResize(workspace.draft, chatRef);
  const { showScrollBottom, scrollToBottom } = useChatScroll({
    msgs: workspace.msgs,
    messagesRef,
    stickBottom,
  });

  const handleOpenRelease = () => {
    markReleaseSeen();
    setReleaseUnseen(false);
    setReleaseOpen(true);
  };

  return (
    <div className="app chat-app">
      <ToastBar toast={toast} toastTone={toastTone} />

      <div className="app-shell">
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
          onNew={() => {
            workspace.startNewChat();
            chatRef.current?.focus();
          }}
          onSettings={() => setSettingsOpen(true)}
          onAdmin={
            currentUser?.role === "admin" ? () => setAdminOpen(true) : undefined
          }
          currentUser={currentUser}
          onSignOut={onSignOut}
        />

        <div className="shell-column">
          <main
            className="main chat-main"
            style={{ "--chat-fill": String(workspace.contextEstimate.ratio) } as CSSProperties}
          >
            <div className="desk-split">
              <div
                className={`desk chat-desk${workspace.msgs.length === 0 ? " is-empty-home" : ""}`}
              >
                <button
                  type="button"
                  className="chat-help-btn"
                  title="Как пользоваться"
                  aria-label="Как пользоваться Agent Chat"
                  onClick={() => setHelpOpen(true)}
                >
                  <IconHelp size={18} />
                </button>

                <ChatMessages
                  msgs={workspace.msgs}
                  sessionTitle={workspace.chatTitle}
                  messagesRef={messagesRef}
                  onCopied={() => showToast("Скопировано", 1800)}
                />

                {showScrollBottom ? (
                  <div className="scroll-bottom-slot">
                    <button
                      type="button"
                      className="scroll-bottom-btn"
                      onClick={scrollToBottom}
                      aria-label="Прокрутить вниз"
                      title="Прокрутить вниз"
                    >
                      ↓ Вниз
                    </button>
                  </div>
                ) : null}

                {workspace.otherBusyIds.length > 0 && !workspace.composerBusy ? (
                  <GenerationBanner
                    onStop={() => workspace.stopChat(workspace.otherBusyIds[0])}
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
                  showEmptyStage={workspace.msgs.length === 0 && !workspace.composerBusy}
                  onChatChange={workspace.setDraft}
                  onSend={workspace.send}
                  onStop={workspace.stopActive}
                />
              </div>
            </div>
          </main>
        </div>
      </div>

      {helpOpen ? <HelpModal open onClose={() => setHelpOpen(false)} /> : null}
      {releaseOpen ? <ReleaseSheet open onClose={() => setReleaseOpen(false)} /> : null}

      {adminOpen && currentUser?.role === "admin" ? (
        <AdminPanel open onClose={() => setAdminOpen(false)} />
      ) : null}

      {settingsOpen ? (
        <SettingsModal
          open
          onClose={() => setSettingsOpen(false)}
          currentUser={currentUser}
          health={health}
          healthError={healthError}
          healthChecking={healthChecking}
          onRefreshHealth={() => void refreshHealth()}
        />
      ) : null}
    </div>
  );
}
