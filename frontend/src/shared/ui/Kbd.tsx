/** Monospace keyboard shortcut keycap chip. */

import type { ReactNode } from "react";

type Props = {
  children: ReactNode;
  className?: string;
};

export function Kbd({ children, className }: Props) {
  const classes = className ? `ui-kbd ${className}` : "ui-kbd";
  return <kbd className={classes}>{children}</kbd>;
}
