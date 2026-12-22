/** Chat composer: unlocked textarea, shortcuts (Enter/Esc/ArrowUp), ContextRing, and morphing Send/Stop button. */

import { memo, useRef, type RefObject } from "react";
import { useFlipVertical } from "../../../shared/hooks/useFlipVertical";
import { IconSend, IconStop } from "../../../shared/ui/icons";
import type { ContextEstimate } from "../lib/contextEstimate";
import { ContextRing } from "./ContextRing";

type Props = {
  busy: boolean;
  canSend: boolean;
  chat: string;
  chatRef: RefObject<HTMLTextAreaElement | null>;
  showEmptyStage: boolean;
  multiline?: boolean;
  maxLength: number;
  overLimit: boolean;
  contextEstimate: ContextEstimate;
  lastUserMessage?: string;
  onChatChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
};

export const ChatComposer = memo(function ChatComposer({
  busy,
  canSend,
  chat,
  chatRef,
  showEmptyStage,
  multiline = false,
  maxLength,
  overLimit,
  contextEstimate,
  lastUserMessage,
  onChatChange,
  onSend,
  onStop,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  useFlipVertical(wrapRef, showEmptyStage, 220);

  const length = chat.trim().length;
  const showCount = length > Math.floor(maxLength * 0.8) || overLimit;
  const isStopMode = Boolean(busy && onStop);

  return (
    <div
      ref={wrapRef}
      className={`composer-wrap${showEmptyStage ? " is-empty-stage" : ""}`}
    >
      <div className="composer-stack">
        {showCount ? (
          <p className={`composer-limit${overLimit ? " is-over" : ""}`}>
            {overLimit
              ? `Сообщение длиннее ${maxLength} символов`
              : `${length} / ${maxLength}`}
          </p>
        ) : null}
        <div className={`composer${multiline ? " is-multiline" : ""}`}>
          <textarea
            ref={chatRef}
            className="composer-input"
            rows={1}
            placeholder={busy ? "Можно набрать следующий вопрос…" : "Напишите сообщение…"}
            aria-label="Сообщение"
            value={chat}
            onChange={(e) => onChatChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && busy && onStop) {
                e.preventDefault();
                onStop();
                return;
              }
              if (
                e.key === "ArrowUp" &&
                chat === "" &&
                lastUserMessage &&
                !e.shiftKey &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey
              ) {
                e.preventDefault();
                onChatChange(lastUserMessage);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (canSend) onSend();
              }
            }}
          />
          <div className="composer-actions">
            <ContextRing estimate={contextEstimate} />
            <div className={`composer-send-wrap${isStopMode ? " is-generating" : ""}`}>
              {isStopMode ? (
                <svg
                  className="composer-stop-ring"
                  viewBox="0 0 40 40"
                  aria-hidden="true"
                >
                  <circle cx="20" cy="20" r="18.5" className="composer-stop-track" />
                  <circle cx="20" cy="20" r="18.5" className="composer-stop-arc" />
                </svg>
              ) : null}
              <button
                className={`send${isStopMode ? " is-stop" : ""}`}
                type="button"
                disabled={isStopMode ? false : !canSend}
                onClick={isStopMode ? onStop : onSend}
                aria-label={isStopMode ? "Остановить генерацию" : "Отправить"}
                title={isStopMode ? "Остановить (Esc)" : "Отправить (Enter)"}
              >
                <span className="send-glyph send-glyph-send" aria-hidden="true">
                  <IconSend size={16} />
                </span>
                <span className="send-glyph send-glyph-stop" aria-hidden="true">
                  <IconStop size={14} />
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
