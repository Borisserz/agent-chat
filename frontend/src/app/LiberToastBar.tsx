/** Transient toast notification pill. */

import type { ToastTone } from "./useLiberToast";

type Props = {
  toast: string | null;
  toastTone?: ToastTone;
};

export function LiberToastBar({ toast, toastTone = "default" }: Props) {
  if (!toast) return null;
  const warn = toastTone === "warn" || /не\s+(?:удалось|получилось)/i.test(toast);
  return (
    <div
      className={`liber-toast${warn ? " is-warn" : ""}`}
      role="status"
      aria-live="assertive"
    >
      <span>{toast}</span>
    </div>
  );
}
