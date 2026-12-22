import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ModalDialog } from "./ModalDialog";

interface ConfirmOptions {
  title: string;
  eyebrow?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface NormalizedConfirmOptions {
  title: string;
  eyebrow: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
}

function normalizeConfirmOptions(
  raw: ConfirmOptions,
): NormalizedConfirmOptions {
  const isDanger =
    raw.danger !== undefined
      ? Boolean(raw.danger)
      : /удалить|delete|remove/i.test(
          `${raw.title} ${raw.message} ${raw.confirmLabel || ""}`,
        );

  return {
    title: raw.title,
    eyebrow: raw.eyebrow?.trim() || "Подтверждение",
    message: raw.message,
    confirmLabel:
      raw.confirmLabel?.trim() || (isDanger ? "Удалить" : "Подтвердить"),
    cancelLabel: raw.cancelLabel?.trim() || "Отмена",
    danger: isDanger,
  };
}

interface ConfirmState {
  options: NormalizedConfirmOptions;
  resolve: (value: boolean) => void;
}

const ConfirmContext = createContext<
  ((opts: ConfirmOptions) => Promise<boolean>) | null
>(null);

export function useConfirm(): (opts: ConfirmOptions) => Promise<boolean> {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    return () => Promise.resolve(false);
  }
  return ctx;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ConfirmState | null>(null);

  const confirm = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    const normalized = normalizeConfirmOptions(opts);
    return new Promise<boolean>((resolve) => {
      setActive((prev) => {
        prev?.resolve(false);
        return { options: normalized, resolve };
      });
    });
  }, []);

  const handleCancel = useCallback(() => {
    if (active) {
      active.resolve(false);
      setActive(null);
    }
  }, [active]);

  const handleConfirm = useCallback(() => {
    if (active) {
      active.resolve(true);
      setActive(null);
    }
  }, [active]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmDialog
        open={Boolean(active)}
        options={active?.options ?? null}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    </ConfirmContext.Provider>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  options: NormalizedConfirmOptions | null;
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmDialog({ open, options, onConfirm, onCancel }: ConfirmDialogProps) {
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const lastOptionsRef = useRef<NormalizedConfirmOptions | null>(options);
  if (options) lastOptionsRef.current = options;
  const shown = options ?? lastOptionsRef.current;

  useEffect(() => {
    if (open) cancelBtnRef.current?.focus();
  }, [open]);

  if (!shown) return null;

  return (
    <ModalDialog
      open={open}
      onClose={onCancel}
      onKeyDown={(e) => {
        if (e.key === "Enter" && document.activeElement !== cancelBtnRef.current) {
          e.preventDefault();
          onConfirm();
        }
      }}
      className="confirm-modal"
    >
      {({ titleId }) => (
        <div className="confirm-sheet" role="document">
          <header className="confirm-head">
            <p className="confirm-eyebrow">{shown.eyebrow}</p>
            <h3 id={titleId} className="confirm-title">
              {shown.title}
            </h3>
          </header>

          <div className="confirm-body">
            <p className="confirm-message">{shown.message}</p>
          </div>

          <footer className="confirm-actions">
            <button
              ref={cancelBtnRef}
              type="button"
              className="confirm-btn is-cancel"
              onClick={onCancel}
            >
              {shown.cancelLabel}
            </button>
            <button
              type="button"
              className={`confirm-btn ${shown.danger ? "is-danger" : "is-primary"}`}
              onClick={onConfirm}
            >
              {shown.confirmLabel}
            </button>
          </footer>
        </div>
      )}
    </ModalDialog>
  );
}
