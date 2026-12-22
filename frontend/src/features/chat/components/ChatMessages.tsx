/** Command-Dock chat transcript: left-border prompts, reuse/retry actions, no history stagger, shimmer wait. */

import { useEffect, useRef, type CSSProperties, type RefObject } from "react";
import { MarkdownRenderer } from "../../../shared/markdown";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { IconChevron, IconRotateCcw } from "../../../shared/ui/icons";
import type { ChatMsg } from "../../../types/chat";
import { EmptyState } from "./EmptyState";

type Props = {
  msgs: ChatMsg[];
  messagesRef: RefObject<HTMLDivElement | null>;
  onCopied?: () => void;
  onReusePrompt?: (text: string) => void;
  onRetry?: (promptText: string) => void;
};

const USER_COLLAPSE_LIMIT = 600;

export function ChatMessages({
  msgs,
  messagesRef,
  onCopied,
  onReusePrompt,
  onRetry,
}: Props) {
  const seenIdsRef = useRef<Set<string>>(new Set());
  const prevFirstIdRef = useRef<string | null>(null);

  const firstId = msgs[0]?.id ?? null;
  const threadReset = prevFirstIdRef.current !== firstId || msgs.length === 0;

  const freshIds = new Set<string>();
  if (!threadReset) {
    const newMsgs = msgs.filter((m) => !seenIdsRef.current.has(m.id));
    if (newMsgs.length > 0 && newMsgs.length <= 2) {
      for (const m of newMsgs) freshIds.add(m.id);
    }
  }

  useEffect(() => {
    if (prevFirstIdRef.current !== firstId || msgs.length === 0) {
      seenIdsRef.current = new Set(msgs.map((m) => m.id));
      prevFirstIdRef.current = firstId;
      return;
    }
    for (const m of msgs) seenIdsRef.current.add(m.id);
  }, [msgs, firstId]);

  let lastBotIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === "bot") {
      lastBotIdx = i;
      break;
    }
  }

  return (
    <div className="messages" ref={messagesRef}>
      {msgs.length === 0 ? <EmptyState /> : null}

      {msgs.map((m, idx) => {
        const userCollapseIntent =
          m.role === "user" && m.text.length > USER_COLLAPSE_LIMIT;
        const animateEnter = freshIds.has(m.id);
        const isLastBot = m.role === "bot" && idx === lastBotIdx;
        const prevUserText =
          m.role === "bot"
            ? (() => {
                for (let j = idx - 1; j >= 0; j -= 1) {
                  if (msgs[j].role === "user") return msgs[j].text;
                }
                return null;
              })()
            : null;

        return (
          <div
            key={m.id}
            data-msg-row=""
            className={`msg ${m.role}${animateEnter ? " is-enter" : ""}${isLastBot ? " is-last-bot" : ""}`}
            style={animateEnter ? ({ "--msg-delay": "0ms" } as CSSProperties) : undefined}
          >
            {m.role === "user" ? (
              <div className="msg-user-stack">
                {userCollapseIntent ? (
                  <details className="msg-intent-fold">
                    <summary className="msg-intent-summary">
                      <span className="msg-intent-head">
                        <IconChevron size={13} className="msg-intent-chev" />
                        <span className="msg-intent-label">
                          Длинный запрос ({m.text.length} симв.) · Показать полностью
                        </span>
                      </span>
                      <span className="msg-intent-preview">
                        {m.text.slice(0, 140).trim()}…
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
                  {onReusePrompt ? (
                    <button
                      type="button"
                      className="copy-btn is-compact"
                      title="Вставить в черновик"
                      aria-label="Вставить запрос в черновик"
                      onClick={() => onReusePrompt(m.text)}
                    >
                      <IconRotateCcw size={13} />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="msg-bot-stack">
                {m.pending && !m.text.trim() ? (
                  <p className="agent-wait">Думает…</p>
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
                    {onRetry && prevUserText ? (
                      <button
                        type="button"
                        className="msg-retry-btn"
                        onClick={() => onRetry(prevUserText)}
                      >
                        <IconRotateCcw size={13} />
                        <span>Повторить</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {!m.error ? (
                  <div
                    className={`msg-actions${m.pending || m.streaming || !m.text.trim() ? " is-hidden" : ""}`}
                  >
                    <CopyButton
                      text={m.text}
                      label="Копировать"
                      copiedLabel="Скопировано"
                      onCopied={onCopied}
                    />
                  </div>
                ) : null}
              </div>
            )}
          </div>
        );
      })}

      <div className="messages-end-anchor" />
    </div>
  );
}
