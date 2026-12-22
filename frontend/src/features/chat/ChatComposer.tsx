/** Minimal chat composer: single-row textarea + inline send/stop button. */

import type { RefObject } from "react";
import { IconSend, IconStop } from "../../shared/icons";

type Props = {
  busy: boolean;
  canSend: boolean;
  chat: string;
  chatRef: RefObject<HTMLTextAreaElement | null>;
  showEmptyStage: boolean;
  maxLength: number;
  overLimit: boolean;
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
  maxLength,
  overLimit,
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
        <div className="composer">
          <textarea
            ref={chatRef}
            className="composer-input"
            rows={1}
            placeholder="Напишите сообщение…"
            value={chat}
            disabled={busy}
            onChange={(e) => onChatChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                onSend();
              }
            }}
          />
          {busy && onStop ? (
            <button
              className="send is-stop"
              type="button"
              onClick={onStop}
              aria-label="Остановить"
              title="Остановить"
            >
              <IconStop size={20} />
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
  );
}
