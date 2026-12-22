/** Minimal chat transcript: user bubbles + bot Markdown replies + CSS entrance animations. */

import type { CSSProperties, RefObject } from "react";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { IconBrandMark } from "../../../shared/ui/icons";
import type { ChatMsg } from "../../../types/chat";
import { MarkdownRenderer } from "../../../shared/markdown";
import { EmptyState } from "./EmptyState";

type Props = {
  msgs: ChatMsg[];
  sessionTitle?: string | null;
  messagesRef: RefObject<HTMLDivElement | null>;
  onCopied?: () => void;
};

export function ChatMessages({
  msgs,
  sessionTitle = null,
  messagesRef,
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

      {msgs.length === 0 ? <EmptyState /> : null}

      {msgs.map((m, mi) => {
        const userCollapseIntent = m.role === "user" && m.text.length > 180;

        return (
          <div
            key={m.id}
            data-msg-row=""
            className={`msg ${m.role}`}
            style={{ "--msg-delay": `${Math.min(mi * 25, 140)}ms` } as CSSProperties}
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
                  <IconBrandMark size={28} />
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
          </div>
        );
      })}

      <div className="messages-end-anchor" />
    </div>
  );
}
