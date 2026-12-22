/** Status banner shown when a response is streaming in another chat (clickable to open). */

type Props = {
  chatTitle?: string | null;
  extraCount?: number;
  onOpen?: () => void;
  onStop: () => void;
};

export function GenerationBanner({
  chatTitle,
  extraCount = 0,
  onOpen,
  onStop,
}: Props) {
  const label = chatTitle
    ? `Ответ пишется в «${chatTitle}»`
    : "Ответ пишется в другом чате";

  return (
    <div className="generation-banner" role="status">
      <div className="generation-banner-copy">
        <span className="generation-banner-dot" aria-hidden="true" />
        <span className="generation-banner-text">
          {label}
          {extraCount > 0 ? ` (+${extraCount})` : ""}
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
  );
}
