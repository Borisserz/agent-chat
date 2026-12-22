/** Shared accessible modal dialog shell backed by useModalDialog. */

import type { ReactNode } from "react";
import { useModalDialog } from "../hooks/useModalDialog";

type Props = {
  open: boolean;
  onClose: () => void;
  onOpen?: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  className: string;
  children: (ctx: { titleId: string }) => ReactNode;
};

export function ModalDialog({
  open,
  onClose,
  onOpen,
  onKeyDown,
  className,
  children,
}: Props) {
  const { titleId, dialogRef, onBackdropMouseDown } = useModalDialog({
    open,
    onClose,
    onOpen,
    onKeyDown,
  });

  if (!open) return null;

  return (
    <div
      ref={dialogRef}
      className={className}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={onBackdropMouseDown}
    >
      {children({ titleId })}
    </div>
  );
}
