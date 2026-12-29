/** Compact 40k circular context indicator with progressive disclosure (>=70%). */

import { useEffect, useRef, useState } from "react";
import { formatNumber } from "../../../core/format";
import type { ContextEstimate } from "../lib/contextEstimate";

const RADIUS = 8.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

type Props = {
  estimate: ContextEstimate;
};

export function ContextRing({ estimate }: Props) {
  const [tipOpen, setTipOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!tipOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && btnRef.current?.contains(target)) return;
      setTipOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setTipOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [tipOpen]);

  if (estimate.tokens === 0) return null;

  const offset = CIRCUMFERENCE * (1 - estimate.ratio);
  const baseLabel = `~${formatNumber(estimate.tokens)} / ${formatNumber(estimate.maxTokens)} токенов (${estimate.percent}%)`;
  const label =
    estimate.documentTokens > 0
      ? `${baseLabel} · файлы: ~${formatNumber(estimate.documentTokens)}`
      : baseLabel;
  const showInlinePct = estimate.percent >= 70;

  return (
    <button
      ref={btnRef}
      type="button"
      className={`context-ring is-${estimate.tone}${showInlinePct ? " has-pct" : ""}${tipOpen ? " is-open" : ""}`}
      aria-label={label}
      aria-expanded={tipOpen}
      onClick={() => setTipOpen((v) => !v)}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <circle
          className="context-ring-track"
          cx="12"
          cy="12"
          r={RADIUS}
          strokeWidth="2.2"
        />
        <circle
          className="context-ring-fill"
          cx="12"
          cy="12"
          r={RADIUS}
          strokeWidth="2.2"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform="rotate(-90 12 12)"
        />
      </svg>
      {showInlinePct ? (
        <span className="context-ring-pct">{estimate.percent}%</span>
      ) : null}
      <span className="context-ring-tip" aria-hidden="true">
        <span>{baseLabel}</span>
        {estimate.documentTokens > 0 ? (
          <span className="context-ring-tip-sub">
            Файлы: ~{formatNumber(estimate.documentTokens)} токенов
          </span>
        ) : null}
      </span>
    </button>
  );
}
