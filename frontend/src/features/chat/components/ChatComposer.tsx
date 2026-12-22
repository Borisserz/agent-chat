/** Minimal chat composer: textarea + 40k context ring + organic generation aura button. */

import type { RefObject } from "react";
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
  onChatChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
};

export function ChatComposer({
  busy,
  canSend,
  chat,
  chatRef,
  showEmptyStage,
  multiline = false,
  maxLength,
  overLimit,
  contextEstimate,
  onChatChange,
  onSend,
  onStop,
}: Props) {
  const length = chat.trim().length;
  const showCount = length > Math.floor(maxLength * 0.8) || overLimit;

  return (
    <div
      className={`composer-wrap is-stage-wide${showEmptyStage ? " is-empty-stage" : ""}`}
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
            placeholder="Напишите сообщение…"
            aria-label="Сообщение"
            value={chat}
            disabled={busy}
            onChange={(e) => onChatChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (canSend) onSend();
              }
            }}
          />
          <div className="composer-actions">
            <ContextRing estimate={contextEstimate} />
            <div className={`composer-send-wrap${busy ? " is-generating" : ""}`}>
              {busy ? <span className="composer-aura" aria-hidden="true" /> : null}
              {busy && onStop ? (
                <button
                  className="send is-stop"
                  type="button"
                  onClick={onStop}
                  aria-label="Остановить генерацию"
                  title="Остановить"
                >
                  <IconStop size={14} />
                </button>
              ) : (
                <button
                  className="send"
                  type="button"
                  disabled={!canSend}
                  onClick={onSend}
                  aria-label="Отправить"
                  title="Отправить"
                >
                  <IconSend size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
