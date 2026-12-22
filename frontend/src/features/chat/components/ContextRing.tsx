/** Compact 40k circular context usage indicator with accessible tooltip. */

import { formatNumber } from "../../../core/format";
import type { ContextEstimate } from "../lib/contextEstimate";

const RADIUS = 8.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

type Props = {
  estimate: ContextEstimate;
};

export function ContextRing({ estimate }: Props) {
  const offset = CIRCUMFERENCE * (1 - estimate.ratio);
  const label =
    estimate.tokens > 0
      ? `~${formatNumber(estimate.tokens)} / ${formatNumber(estimate.maxTokens)} токенов (${estimate.percent}%)`
      : `Контекст пуст · лимит ~${formatNumber(estimate.maxTokens)} токенов`;

  return (
    <div
      className={`context-ring is-${estimate.tone}`}
      tabIndex={0}
      role="img"
      aria-label={label}
    >
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <circle
          className="context-ring-track"
          cx="12"
          cy="12"
          r={RADIUS}
          strokeWidth="2.1"
        />
        <circle
          className="context-ring-fill"
          cx="12"
          cy="12"
          r={RADIUS}
          strokeWidth="2.1"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform="rotate(-90 12 12)"
        />
      </svg>
      <span className="context-ring-tip" aria-hidden="true">
        {label}
      </span>
    </div>
  );
}
