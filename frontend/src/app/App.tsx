/** Agent Chat — minimal chat-first desk shell. */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useReducedMotion } from "framer-motion";
import type { ChatMsg } from "../domain/chat";
import { estimateChatContext } from "../domain/contextEstimate";
import { AdminPanel } from "../features/admin/AdminPanel";
import type { AuthUser } from "../features/auth/authTypes";
import { ChatComposer } from "../features/chat/ChatComposer";
import { ChatMessages } from "../features/chat/ChatMessages";
import { Sidebar } from "../features/chat/Sidebar";
import { HelpModal } from "../shared/HelpModal";
import { IconHelp } from "../shared/icons";
import { SettingsModal } from "../shared/SettingsModal";
import { ToastBar } from "../shared/ToastBar";
import { useAppConfig } from "./useAppConfig";
import { useAutoResize } from "./useAutoResize";
import { useChatHistory } from "./useChatHistory";
import { useChatScroll } from "./useChatScroll";
import { useChatSession } from "./useChatSession";
import { useHealthStatus } from "./useHealthStatus";
import { useToast } from "./useToast";

type AppProps = {
  currentUser?: AuthUser | null;
  onSignOut?: () => void;
};

export default function App({ currentUser = null, onSignOut }: AppProps = {}) {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [chat, setChat] = useState("");
  const [chatTitle, setChatTitle] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);

  const chatRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);
  const reduceMotion = useReducedMotion();
  const attachRef = useRef<(chatId: string) => void>(() => {});
  const onGeneratingChat = useCallback((chatId: string) => {
    attachRef.current(chatId);
  }, []);

  const { toast, toastTone, showToast } = useToast();
  const config = useAppConfig();
  const { health, healthError, checking: healthChecking, refresh: refreshHealth } =
    useHealthStatus();

  const {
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
    onRenameChat,
    onMoveToFolder,
    onCreateFolder,
    onRenameFolder,
    onDeleteFolder,
    deleteChat,
  } = useChatHistory({
    setMsgs,
    setChatTitle,
    userId: currentUser?.id ?? null,
    onGeneratingChat,
  });

  const { busyChatIds, send, stop, attach, getLiveChat } = useChatSession({
    msgs,
    setMsgs,
    activeChatId,
    setActiveChatId,
    persistChatTurn,
    setChat,
    config,
    showToast,
  });
  attachRef.current = (chatId) => {
    void attach(chatId);
  };

  const composerBusy = Boolean(
    (activeChatId && busyChatIds.includes(activeChatId)) ||
      (!activeChatId && busyChatIds.length > 0 && msgs.some((msg) => msg.pending)),
  );
  const otherBusyIds = busyChatIds.filter((id) => id !== activeChatId);

  useEffect(() => {
    document.title = chatTitle ? `${chatTitle} · Agent Chat` : "Agent Chat";
  }, [chatTitle]);

  useAutoResize(chat, chatRef);
  const { showScrollBottom, scrollToBottom } = useChatScroll({
    msgs,
    messagesRef,
    stickBottom,
  });

  const contextEstimate = useMemo(() => estimateChatContext(msgs), [msgs]);
  const overLimit = chat.trim().length > config.message_max_length;
  const canSend = !composerBusy && chat.trim().length > 0 && !overLimit;

  return (
    <div className="app chat-app">
      <ToastBar toast={toast} toastTone={toastTone} />

      <div className="app-shell">
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggle={() => setSidebarCollapsed((c) => !c)}
          history={history}
          folders={folders}
          generatingChatIds={busyChatIds}
          searchQueryMaxLength={config.search_query_max_length}
          folderNameMaxLength={config.folder_name_max_length}
          chatTitleMaxLength={config.chat_title_max_length}
          onNew={() => {
            startNewChat();
            setChat("");
            chatRef.current?.focus();
          }}
          onOpenHistory={(item) => {
            openHistoryItem(item, getLiveChat(item.id));
          }}
          onTogglePin={onTogglePin}
          onRenameChat={onRenameChat}
          onMoveToFolder={onMoveToFolder}
          onCreateFolder={onCreateFolder}
          onRenameFolder={onRenameFolder}
          onDeleteFolder={onDeleteFolder}
          onDeleteChat={deleteChat}
          onStopChat={(chatId) => stop(chatId)}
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
            style={{ "--chat-fill": String(contextEstimate.ratio) } as CSSProperties}
          >
            <div className="desk-split">
              <div
                className={`desk chat-desk${msgs.length === 0 ? " is-empty-home" : ""}`}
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
                  msgs={msgs}
                  reduceMotion={reduceMotion}
                  sessionTitle={chatTitle}
                  messagesRef={messagesRef}
                  bottomRef={bottomRef}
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

                {otherBusyIds.length > 0 && !composerBusy ? (
                  <div className="generation-banner" role="status">
                    <span>Ответ пишется в другом чате</span>
                    <button
                      type="button"
                      className="generation-banner-stop"
                      onClick={() => stop(otherBusyIds[0])}
                    >
                      Остановить
                    </button>
                  </div>
                ) : null}

                <ChatComposer
                  busy={composerBusy}
                  canSend={canSend}
                  chat={chat}
                  chatRef={chatRef}
                  maxLength={config.message_max_length}
                  overLimit={overLimit}
                  contextEstimate={contextEstimate}
                  showEmptyStage={msgs.length === 0 && !composerBusy}
                  onChatChange={setChat}
                  onSend={() => void send(chat)}
                  onStop={() => stop(activeChatId)}
                />
              </div>
            </div>
          </main>
        </div>
      </div>

      {helpOpen ? <HelpModal open onClose={() => setHelpOpen(false)} /> : null}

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
