/** Shared status Badge pill with semantic tones and optional dot / monospace rendering. */

import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "danger";

type Props = {
  tone?: BadgeTone;
  dot?: boolean;
  mono?: boolean;
  className?: string;
  children: ReactNode;
};

export function Badge({
  tone = "neutral",
  dot = false,
  mono = false,
  className,
  children,
}: Props) {
  const classes = [
    "ui-badge",
    `ui-badge--${tone}`,
    mono ? "is-mono" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={classes}>
      {dot ? <span className="ui-badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
