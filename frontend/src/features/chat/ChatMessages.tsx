/** Minimal chat transcript: user bubbles + bot Markdown replies + copy. */

import type { RefObject } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { ChatMsg } from "../../domain/chatTypes";
import { IconCopy, IconLiberMark } from "../../shared/icons";
import { EmptyState } from "./EmptyState";
import { MsgMarkdown, unwrapAnswerTicks } from "./lightMd";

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
          const userCollapseIntent = m.role === "user" && m.text.length > 140;

          return (
            <motion.div
              key={m.id}
              className={`msg ${m.role}`}
              initial={reduceMotion ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.35,
                delay: Math.min(mi * 0.03, 0.18),
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              {m.role === "user" ? (
                userCollapseIntent ? (
                  <details className="msg-intent-fold">
                    <summary className="msg-intent-summary">
                      <span className="msg-intent-label">Запрос</span>
                      <span className="msg-intent-preview">
                        {m.text.slice(0, 72).trim()}
                        {m.text.length > 72 ? "…" : ""}
                      </span>
                    </summary>
                    <div className="msg-body msg-pre">{m.text}</div>
                  </details>
                ) : (
                  <div className="msg-body msg-pre">{m.text}</div>
                )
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
                      <MsgMarkdown text={m.text} streaming={Boolean(m.streaming)} />
                    ) : null}

                    {m.error ? (
                      <div className="msg-error-block">
                        <p className="err">{m.error}</p>
                      </div>
                    ) : null}

                    {!m.pending && !m.error && m.text.trim() ? (
                      <div className="msg-actions">
                        <button
                          type="button"
                          className="msg-action"
                          title="Копировать"
                          aria-label="Копировать текст"
                          onClick={() => {
                            void navigator.clipboard
                              ?.writeText(unwrapAnswerTicks(m.text))
                              .then(() => onCopied?.());
                          }}
                        >
                          <IconCopy size={14} />
                        </button>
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
