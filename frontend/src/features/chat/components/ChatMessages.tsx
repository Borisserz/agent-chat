/** Command-Dock chat transcript: memoized rows, O(n) prev-user lookup, inline EmptyState. */

import { memo, useEffect, useRef, useState, type RefObject } from "react";
import { systemApi } from "../../../api";
import { MarkdownRenderer } from "../../../shared/markdown";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { IconChevron, IconRotateCcw } from "../../../shared/ui/icons";
import { WinterSnowman } from "../../../shared/winter";
import type { ChatMsg, DocumentPublic } from "../../../types/chat";
import { AttachmentChip } from "../../../shared/documents";
import { hasCyrillic, homeGreeting } from "../lib/homeGreeting";
import { formatUserFoldPreview, parseUserMessageSegments } from "../lib/quoteText";

type Props = {
  msgs: ChatMsg[];
  messagesRef: RefObject<HTMLDivElement | null>;
  busy?: boolean;
  focusMessageId?: string | null;
  onFocusComplete?: () => void;
  onCopied?: () => void;
  onReusePrompt?: (text: string) => void;
  onRetry?: (promptText: string, attachments?: DocumentPublic[]) => void;
  onPreviewDocument?: (doc: DocumentPublic) => void;
  userName?: string | null;
  greetingEpoch?: number;
  greetingReady?: boolean;
};

type RowProps = {
  msg: ChatMsg;
  animateEnter: boolean;
  isLastBot: boolean;
  focused: boolean;
  busy: boolean;
  prevUserText: string | null;
  prevUserAttachments: DocumentPublic[];
  onCopied?: () => void;
  onReusePrompt?: (text: string) => void;
  onRetry?: (promptText: string, attachments?: DocumentPublic[]) => void;
  onPreviewDocument?: (doc: DocumentPublic) => void;
};

const USER_COLLAPSE_LIMIT = 600;
const FOCUS_HIGHLIGHT_MS = 1800;

const pendingStartTimes = new Map<string, number>();

function getPendingStartTime(msgId: string): number {
  const existing = pendingStartTimes.get(msgId);
  if (existing !== undefined) return existing;
  const now = Date.now();
  if (pendingStartTimes.size > 64) {
    const firstKey = pendingStartTimes.keys().next().value;
    if (firstKey !== undefined) pendingStartTimes.delete(firstKey);
  }
  pendingStartTimes.set(msgId, now);
  return now;
}

function PendingThinkingIndicator({ msgId }: { msgId: string }) {
  const [elapsed, setElapsed] = useState(() =>
    Math.max(0, Math.floor((Date.now() - getPendingStartTime(msgId)) / 1000)),
  );

  useEffect(() => {
    const startedAt = getPendingStartTime(msgId);
    const update = () => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [msgId]);

  return (
    <p className="agent-wait" role="status" aria-live="polite">
      <span className="agent-wait-label">Думает…</span>
      {elapsed >= 1 ? <span className="agent-wait-time">{elapsed} с</span> : null}
    </p>
  );
}

function UserMessageBody({ text }: { text: string }) {
  const segments = parseUserMessageSegments(text);
  if (segments.length === 1 && segments[0].kind === "text") {
    return <div className="msg-body msg-pre">{text}</div>;
  }

  return (
    <div className="msg-body msg-user-rich">
      {segments.map((seg, idx) =>
        seg.kind === "quote" ? (
          <blockquote key={idx} className="msg-user-quote">
            <svg
              className="msg-user-quote-icon"
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M3.5 3.5v4.2c0 1.4 1.1 2.5 2.5 2.5h6.2m0 0-2.6-2.6m2.6 2.6-2.6 2.6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="msg-user-quote-body">{seg.text}</span>
          </blockquote>
        ) : (
          <div key={idx} className="msg-user-text">{seg.text}</div>
        ),
      )}
    </div>
  );
}

const ChatMessageRow = memo(function ChatMessageRow({
  msg,
  animateEnter,
  isLastBot,
  focused,
  busy,
  prevUserText,
  prevUserAttachments,
  onCopied,
  onReusePrompt,
  onRetry,
  onPreviewDocument,
}: RowProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const userCollapseIntent = msg.role === "user" && msg.text.length > USER_COLLAPSE_LIMIT;
  const hasText = msg.text.trim().length > 0;
  const attachments = msg.attachments ?? [];

  useEffect(() => {
    if (focused && detailsRef.current && !detailsRef.current.open) {
      detailsRef.current.open = true;
    }
  }, [focused]);

  return (
    <div
      data-msg-row=""
      data-msg-id={msg.id}
      className={`msg ${msg.role}${animateEnter ? " is-enter" : ""}${isLastBot ? " is-last-bot" : ""}${focused ? " is-focus" : ""}`}
    >
      {msg.role === "user" ? (
        <div className="msg-user-stack">
          {attachments.length > 0 ? (
            <div className="msg-attachments">
              {attachments.map((doc) => (
                <AttachmentChip
                  key={doc.id}
                  filename={doc.original_filename}
                  extOrName={doc.ext || doc.original_filename}
                  status="ready"
                  doc={doc}
                  variant="message"
                  onPreview={onPreviewDocument}
                />
              ))}
            </div>
          ) : null}
          {hasText ? (
            userCollapseIntent ? (
              <details ref={detailsRef} className="msg-intent-fold">
                <summary className="msg-intent-summary">
                  <span className="msg-intent-head">
                    <IconChevron size={13} className="msg-intent-chev" />
                    <span className="msg-intent-label">
                      Длинный запрос ({msg.text.length} симв.) ·{" "}
                      <span className="msg-intent-toggle-more">Показать полностью</span>
                      <span className="msg-intent-toggle-less">Свернуть</span>
                    </span>
                  </span>
                  <span className="msg-intent-preview">{formatUserFoldPreview(msg.text)}</span>
                </summary>
                <UserMessageBody text={msg.text} />
              </details>
            ) : (
              <UserMessageBody text={msg.text} />
            )
          ) : null}
          {hasText ? (
            <div className="msg-actions msg-actions-user">
              <CopyButton
                text={msg.text}
                label="Копировать"
                copiedLabel="Скопировано"
                revealLabel
                title="Копировать запрос"
                onCopied={onCopied}
              />
              {onReusePrompt ? (
                <button
                  type="button"
                  className="copy-btn is-compact"
                  title="Вставить в черновик"
                  aria-label="Вставить запрос в черновик"
                  onClick={() => onReusePrompt(msg.text)}
                >
                  <IconRotateCcw size={13} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="msg-bot-stack">
          {msg.pending && !hasText ? <PendingThinkingIndicator msgId={msg.id} /> : null}

          {hasText ? (
            <MarkdownRenderer
              text={msg.text}
              streaming={Boolean(msg.streaming)}
              onCopied={onCopied}
            />
          ) : null}

          {msg.error ? (
            <div className="msg-error-block">
              <p className="err">{msg.error}</p>
              {onRetry && (prevUserText || prevUserAttachments.length > 0) ? (
                <button
                  type="button"
                  className="msg-retry-btn"
                  disabled={busy}
                  onClick={() => onRetry(prevUserText ?? "", prevUserAttachments)}
                >
                  <IconRotateCcw size={13} />
                  <span>Повторить</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {!msg.error ? (
            <div
              className={`msg-actions${msg.pending || msg.streaming || !hasText ? " is-hidden" : ""}`}
            >
              <CopyButton
                text={msg.text}
                label="Копировать"
                copiedLabel="Скопировано"
                revealLabel
                onCopied={onCopied}
              />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});

export const ChatMessages = memo(function ChatMessages({
  msgs,
  messagesRef,
  busy = false,
  focusMessageId = null,
  onFocusComplete,
  onCopied,
  onReusePrompt,
  onRetry,
  onPreviewDocument,
  userName = null,
  greetingEpoch = 0,
  greetingReady = true,
}: Props) {
  const [greeting, setGreeting] = useState(() => homeGreeting(userName));
  const modelGreetingRef = useRef(false);
  const greetingNameRef = useRef(userName);
  const consumedEpochRef = useRef(greetingEpoch);

  useEffect(() => {
    if (greetingNameRef.current !== userName) {
      greetingNameRef.current = userName;
      modelGreetingRef.current = false;
    }
    if (!userName) {
      modelGreetingRef.current = false;
      setGreeting(homeGreeting(userName));
      return;
    }
    if (!greetingReady || msgs.length > 0) return;
    if (!modelGreetingRef.current) {
      setGreeting(homeGreeting(userName));
    }
    const wantsFresh = greetingEpoch > consumedEpochRef.current;
    consumedEpochRef.current = greetingEpoch;
    const controller = new AbortController();
    void systemApi
      .greeting(new Date().getHours(), controller.signal, wantsFresh)
      .then((next) => {
        if (
          next.source === "model" &&
          next.title.trim() &&
          next.subtitle.trim() &&
          hasCyrillic(next.title) &&
          hasCyrillic(next.subtitle)
        ) {
          modelGreetingRef.current = true;
          setGreeting({ title: next.title, subtitle: next.subtitle });
        }
      })
      .catch(() => {
        // Keep the current greeting if the model is unavailable.
      });
    return () => controller.abort();
  }, [greetingEpoch, greetingReady, msgs.length, userName]);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const prevFirstIdRef = useRef<string | null>(null);
  const scrolledFocusIdRef = useRef<string | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const onFocusCompleteRef = useRef(onFocusComplete);
  onFocusCompleteRef.current = onFocusComplete;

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
    for (const m of msgs) {
      if (!m.pending && pendingStartTimes.has(m.id)) {
        pendingStartTimes.delete(m.id);
      }
    }
  }, [msgs, firstId]);

  useEffect(() => {
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
    if (!focusMessageId) {
      scrolledFocusIdRef.current = null;
    }
  }, [focusMessageId]);

  useEffect(() => () => {
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!focusMessageId || scrolledFocusIdRef.current === focusMessageId) return;
    const root = messagesRef.current;
    const node = root?.querySelector(`[data-msg-id="${CSS.escape(focusMessageId)}"]`);
    if (node instanceof HTMLElement) {
      scrolledFocusIdRef.current = focusMessageId;
      const fold = node.querySelector("details.msg-intent-fold");
      if (fold instanceof HTMLDetailsElement && !fold.open) {
        fold.open = true;
      }
      const reduced =
        typeof window !== "undefined" &&
        Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
      node.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
      if (onFocusCompleteRef.current) {
        focusTimerRef.current = window.setTimeout(() => {
          focusTimerRef.current = null;
          onFocusCompleteRef.current?.();
        }, FOCUS_HIGHLIGHT_MS);
      }
    }
  }, [focusMessageId, msgs, messagesRef]);

  let lastBotIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === "bot") {
      lastBotIdx = i;
      break;
    }
  }

  let lastUserText: string | null = null;
  let lastUserAttachments: DocumentPublic[] = [];

  return (
    <div className="messages" ref={messagesRef}>
      {msgs.length === 0 ? (
        <div className="empty empty-hero">
          <WinterSnowman variant="hero" />
          <div
            key={`${greetingEpoch}:${greeting.title}:${greeting.subtitle}`}
            className="empty-hero-copy"
          >
            <h2>{greeting.title}</h2>
            <p>{greeting.subtitle}</p>
          </div>
        </div>
      ) : null}

      {msgs.map((m, idx) => {
        const prevUserText = m.role === "bot" ? lastUserText : null;
        const prevUserAttachments = m.role === "bot" ? lastUserAttachments : [];
        if (m.role === "user") {
          lastUserText = m.text;
          lastUserAttachments = m.attachments ?? [];
        }
        return (
          <ChatMessageRow
            key={m.id}
            msg={m}
            animateEnter={freshIds.has(m.id)}
            isLastBot={m.role === "bot" && idx === lastBotIdx}
            focused={m.id === focusMessageId}
            busy={busy}
            prevUserText={prevUserText}
            prevUserAttachments={prevUserAttachments}
            onCopied={onCopied}
            onReusePrompt={onReusePrompt}
            onRetry={onRetry}
            onPreviewDocument={onPreviewDocument}
          />
        );
      })}

      <div className="messages-end-anchor" />
    </div>
  );
});
