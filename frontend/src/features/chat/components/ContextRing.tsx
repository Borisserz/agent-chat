/** Compact 40k circular context indicator with odometer % reveal and segmented popover. */

import { useEffect, useRef, useState } from "react";
import { formatNumber } from "../../../core/format";
import type { ContextEstimate } from "../lib/contextEstimate";

const RADIUS = 8.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

type Props = {
  estimate: ContextEstimate;
};

function OdometerPercent({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const chars = String(clamped).split("");
  return (
    <span className="context-ring-pct" aria-hidden="true">
      {chars.map((ch, idx) => {
        const digit = Number(ch);
        return (
          <span key={chars.length - idx} className="odometer-col">
            <span
              className="odometer-strip"
              style={{ transform: `translateY(${-digit * 10}%)` }}
            >
              {DIGITS.map((d) => (
                <span key={d} className="odometer-digit">
                  {d}
                </span>
              ))}
            </span>
          </span>
        );
      })}
      <span className="odometer-unit">%</span>
    </span>
  );
}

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

  const maxTokens = Math.max(1, estimate.maxTokens);
  const chatPct = Math.min(100, (estimate.chatTokens / maxTokens) * 100);
  const docPct = Math.min(Math.max(0, 100 - chatPct), (estimate.documentTokens / maxTokens) * 100);
  const remainingTokens = Math.max(0, estimate.maxTokens - estimate.tokens);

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
      <span
        className={`context-ring-pct-wrap${showInlinePct ? " is-shown" : ""}`}
        aria-hidden="true"
      >
        <span className="context-ring-pct-inner">
          <OdometerPercent value={estimate.percent} />
        </span>
      </span>
      <span className="context-ring-tip" aria-hidden="true">
        <span className="context-ring-tip-head">
          <span className="context-ring-tip-title">Контекст</span>
          <span className="context-ring-tip-pct">{estimate.percent}%</span>
        </span>
        <span className="context-ring-bar">
          {chatPct > 0 ? (
            <span
              className="context-ring-seg is-chat"
              style={{ width: `${chatPct}%` }}
            />
          ) : null}
          {docPct > 0 ? (
            <span
              className="context-ring-seg is-docs"
              style={{ width: `${docPct}%` }}
            />
          ) : null}
        </span>
        <span className="context-ring-rows">
          <span className="context-ring-row">
            <span className="context-ring-swatch is-chat" />
            <span className="context-ring-row-label">Диалог</span>
            <span className="context-ring-row-val">~{formatNumber(estimate.chatTokens)}</span>
          </span>
          {estimate.documentTokens > 0 ? (
            <span className="context-ring-row">
              <span className="context-ring-swatch is-docs" />
              <span className="context-ring-row-label">Файлы</span>
              <span className="context-ring-row-val">~{formatNumber(estimate.documentTokens)}</span>
            </span>
          ) : null}
          <span className="context-ring-row">
            <span className="context-ring-swatch is-free" />
            <span className="context-ring-row-label">Свободно</span>
            <span className="context-ring-row-val">~{formatNumber(remainingTokens)}</span>
          </span>
        </span>
        <span className="context-ring-tip-foot">
          ~{formatNumber(estimate.tokens)} / {formatNumber(estimate.maxTokens)} ток.
        </span>
      </span>
    </button>
  );
}
