/** Unified dialog chrome built on top of ModalDialog: consistent header, radius, motion, footer. */

import type { ReactNode, RefObject } from "react";
import { IconX } from "./icons";
import { ModalDialog } from "./ModalDialog";

type DialogSize = "sm" | "md" | "lg" | "xl";

type Props = {
  open: boolean;
  onClose: () => void;
  onOpen?: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  title: string;
  eyebrow?: string;
  subtitle?: string;
  size?: DialogSize;
  headerActions?: ReactNode;
  footer?: ReactNode;
  bodyRef?: RefObject<HTMLDivElement | null>;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
};

export function DialogShell({
  open,
  onClose,
  onOpen,
  onKeyDown,
  title,
  eyebrow,
  subtitle,
  size = "md",
  headerActions,
  footer,
  bodyRef,
  className,
  bodyClassName,
  children,
}: Props) {
  const overlayClass = className ? `ui-dialog ${className}` : "ui-dialog";
  const bodyClass = bodyClassName ? `ui-dialog-body ${bodyClassName}` : "ui-dialog-body";

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      onOpen={onOpen}
      onKeyDown={onKeyDown}
      className={overlayClass}
    >
      {({ titleId }) => (
        <div className={`ui-dialog-sheet is-${size}`} role="document">
          <header className="ui-dialog-head">
            <div className="ui-dialog-head-copy">
              {eyebrow ? <p className="ui-dialog-eyebrow">{eyebrow}</p> : null}
              <h2 id={titleId} className="ui-dialog-title">
                {title}
              </h2>
              {subtitle ? <p className="ui-dialog-subtitle">{subtitle}</p> : null}
            </div>
            {headerActions ? (
              <div className="ui-dialog-head-actions">
                {headerActions}
                <button
                  type="button"
                  className="ui-dialog-close"
                  onClick={onClose}
                  aria-label="Закрыть"
                  title="Закрыть (Esc)"
                >
                  <IconX size={16} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="ui-dialog-close"
                onClick={onClose}
                aria-label="Закрыть"
                title="Закрыть (Esc)"
              >
                <IconX size={16} />
              </button>
            )}
          </header>

          <div ref={bodyRef} className={bodyClass}>
            {children}
          </div>

          {footer ? <footer className="ui-dialog-foot">{footer}</footer> : null}
        </div>
      )}
    </ModalDialog>
  );
}
