/** Agent Chat — minimal chat-first desk shell. */

import { useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import type { ChatMsg } from "../domain/chatTypes";
import type { AuthUser } from "../features/auth/authTypes";
import { ChatComposer } from "../features/chat/ChatComposer";
import { ChatMessages } from "../features/chat/ChatMessages";
import { Sidebar } from "../features/chat/Sidebar";
import { HelpModal } from "../shared/HelpModal";
import { IconHelp } from "../shared/icons";
import { SettingsModal } from "../shared/SettingsModal";
import { LiberToastBar } from "./LiberToastBar";
import { useChatChrome } from "./useChatChrome";
import { useChatHistory } from "./useChatHistory";
import { useChatSession } from "./useChatSession";
import { useHealthStatus } from "./useHealthStatus";
import { useLiberToast } from "./useLiberToast";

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

  const chatRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);
  const reduceMotion = useReducedMotion();

  const { toast, toastTone, showToast } = useLiberToast();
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
    onMoveToFolder,
    onCreateFolder,
    onRenameFolder,
    onDeleteFolder,
    deleteChat,
  } = useChatHistory({ setMsgs, setChatTitle, userId: currentUser?.id ?? null });

  const { busy, busyChatId, send, stop, getLiveChat } = useChatSession({
    msgs,
    setMsgs,
    activeChatId,
    setActiveChatId,
    persistChatTurn,
    setChat,
  });
  const composerBusy = Boolean(busyChatId && busyChatId === (activeChatId ?? "pending"));

  const { showScrollBottom, scrollToBottom } = useChatChrome({
    chatTitle,
    msgs,
    chat,
    messagesRef,
    bottomRef,
    chatRef,
    stickBottom,
  });

  const canSend = !busy && chat.trim().length > 0;

  return (
    <div className="app chat-app">
      <LiberToastBar toast={toast} toastTone={toastTone} />

      <div className="app-shell">
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggle={() => setSidebarCollapsed((c) => !c)}
          history={history}
          folders={folders}
          onNew={() => {
            startNewChat();
            setChat("");
            chatRef.current?.focus();
          }}
          onOpenHistory={(item) => {
            openHistoryItem(item, getLiveChat(item.id));
          }}
          onTogglePin={onTogglePin}
          onMoveToFolder={onMoveToFolder}
          onCreateFolder={onCreateFolder}
          onRenameFolder={onRenameFolder}
          onDeleteFolder={onDeleteFolder}
          onDeleteChat={deleteChat}
          onSettings={() => setSettingsOpen(true)}
          currentUser={currentUser}
          onSignOut={onSignOut}
        />

        <div className="shell-column">
          <main className="main chat-main">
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

                <ChatComposer
                  busy={composerBusy}
                  canSend={canSend}
                  chat={chat}
                  chatRef={chatRef}
                  showEmptyStage={msgs.length === 0 && !composerBusy}
                  onChatChange={setChat}
                  onSend={() => void send(chat)}
                  onStop={stop}
                />
              </div>
            </div>
          </main>
        </div>
      </div>

      {helpOpen ? <HelpModal open onClose={() => setHelpOpen(false)} /> : null}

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
