/** Status banner shown when a response is streaming in another chat. */

type Props = {
  onStop: () => void;
};

export function GenerationBanner({ onStop }: Props) {
  return (
    <div className="generation-banner" role="status">
      <span>Ответ пишется в другом чате</span>
      <button
        type="button"
        className="generation-banner-stop"
        onClick={onStop}
      >
        Остановить
      </button>
    </div>
  );
}
