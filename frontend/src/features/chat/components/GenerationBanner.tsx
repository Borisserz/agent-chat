/** Status banner shown when a response is streaming in another chat (clickable to open). */

import { useRef } from "react";
import { usePresence } from "../../../shared/hooks/usePresence";

type Props = {
  open?: boolean;
  chatTitle?: string | null;
  extraCount?: number;
  onOpen?: () => void;
  onStop: () => void;
};

export function GenerationBanner({
  open = true,
  chatTitle,
  extraCount = 0,
  onOpen,
  onStop,
}: Props) {
  const { mounted, state } = usePresence(open, 180);
  const lastTitleRef = useRef<string | null>(chatTitle ?? null);
  const lastExtraRef = useRef<number>(extraCount);

  if (open) {
    lastTitleRef.current = chatTitle ?? null;
    lastExtraRef.current = extraCount;
  }

  if (!mounted) return null;

  const displayTitle = open ? chatTitle : lastTitleRef.current;
  const displayExtra = open ? extraCount : lastExtraRef.current;
  const label = displayTitle
    ? `Ответ пишется в «${displayTitle}»`
    : "Ответ пишется в другом чате";

  return (
    <div
      className="generation-banner-slot"
      data-state={state}
      aria-hidden={state === "closing" || undefined}
    >
      <div className="generation-banner-inner">
        <div className="generation-banner" role="status">
          <div className="generation-banner-copy">
            <span className="generation-banner-dot" aria-hidden="true" />
            <span className="generation-banner-text">
              {label}
              {displayExtra > 0 ? ` (+${displayExtra})` : ""}
            </span>
          </div>
          <div className="generation-banner-actions">
            {onOpen ? (
              <button
                type="button"
                className="generation-banner-open"
                onClick={onOpen}
              >
                Открыть
              </button>
            ) : null}
            <button
              type="button"
              className="generation-banner-stop"
              onClick={onStop}
            >
              Остановить
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
