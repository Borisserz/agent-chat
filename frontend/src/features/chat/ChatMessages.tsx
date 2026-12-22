/** Minimal chat transcript: user bubbles + bot Markdown replies + copy everywhere. */

import type { RefObject } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { ChatMsg } from "../../domain/chatTypes";
import { IconLiberMark } from "../../shared/icons";
import { CopyButton, MarkdownRenderer } from "../markdown";
import { EmptyState } from "./EmptyState";

type Props = {
  msgs: ChatMsg[];
  reduceMotion: boolean | null;
  sessionTitle?: string | null;
  messagesRef: RefObject<HTMLDivElement | null>;
  bottomRef: RefObject<HTMLDivElement | null>;
  onCopied?: () => void;
};

export function ChatMessages({
  msgs,
  reduceMotion,
  sessionTitle = null,
  messagesRef,
  bottomRef,
  onCopied,
}: Props) {
  const showSessionHead = Boolean(sessionTitle && msgs.length > 0);

  return (
    <div className="messages" ref={messagesRef}>
      {showSessionHead ? (
        <header className="chat-session-head">
          <h1 className="chat-session-title" title={sessionTitle || undefined}>
            {sessionTitle}
          </h1>
        </header>
      ) : null}

      <AnimatePresence initial={false}>
        {msgs.length === 0 ? <EmptyState /> : null}

        {msgs.map((m, mi) => {
          const userCollapseIntent = m.role === "user" && m.text.length > 180;

          return (
            <motion.div
              key={m.id}
              className={`msg ${m.role}`}
              initial={reduceMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.28,
                delay: Math.min(mi * 0.025, 0.14),
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              {m.role === "user" ? (
                <div className="msg-user-stack">
                  {userCollapseIntent ? (
                    <details className="msg-intent-fold">
                      <summary className="msg-intent-summary">
                        <span className="msg-intent-label">Запрос</span>
                        <span className="msg-intent-preview">
                          {m.text.slice(0, 88).trim()}
                          {m.text.length > 88 ? "…" : ""}
                        </span>
                      </summary>
                      <div className="msg-body msg-pre">{m.text}</div>
                    </details>
                  ) : (
                    <div className="msg-body msg-pre">{m.text}</div>
                  )}
                  <div className="msg-actions msg-actions-user">
                    <CopyButton
                      text={m.text}
                      compact
                      title="Копировать запрос"
                      onCopied={onCopied}
                    />
                  </div>
                </div>
              ) : (
                <div className="msg-row">
                  <span className="msg-avatar">
                    <IconLiberMark size={28} />
                  </span>
                  <div className="msg-bot-stack">
                    {m.pending && !m.text.trim() ? (
                      <p className="agent-wait">Отвечаю…</p>
                    ) : null}

                    {m.text.trim() ? (
                      <MarkdownRenderer
                        text={m.text}
                        streaming={Boolean(m.streaming)}
                        onCopied={onCopied}
                      />
                    ) : null}

                    {m.error ? (
                      <div className="msg-error-block">
                        <p className="err">{m.error}</p>
                      </div>
                    ) : null}

                    {!m.pending && !m.error && m.text.trim() ? (
                      <div className="msg-actions">
                        <CopyButton
                          text={m.text}
                          label="Копировать"
                          copiedLabel="Скопировано"
                          onCopied={onCopied}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>

      <div className="messages-end-anchor" ref={bottomRef} />
    </div>
  );
}
