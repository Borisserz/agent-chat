/** Shared accessible modal dialog shell backed by useModalDialog and exit-safe usePresence. */

import type { ReactNode } from "react";
import { useModalDialog } from "../hooks/useModalDialog";
import { usePresence } from "../hooks/usePresence";

type Props = {
  open: boolean;
  onClose: () => void;
  onOpen?: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  className: string;
  exitMs?: number;
  children: (ctx: { titleId: string }) => ReactNode;
};

export function ModalDialog({
  open,
  onClose,
  onOpen,
  onKeyDown,
  className,
  exitMs = 120,
  children,
}: Props) {
  const { mounted, state } = usePresence(open, exitMs);
  const { titleId, dialogRef, onBackdropMouseDown } = useModalDialog({
    open,
    onClose,
    onOpen,
    onKeyDown,
  });

  if (!mounted) return null;

  return (
    <div
      ref={dialogRef}
      className={className}
      data-state={state}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={onBackdropMouseDown}
    >
      {children({ titleId })}
    </div>
  );
}
