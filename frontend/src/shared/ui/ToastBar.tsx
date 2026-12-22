/** Transient toast notification bar. */

export type ToastTone = "default" | "warn";

type Props = {
  toast: string | null;
  toastTone?: ToastTone;
};

export function ToastBar({ toast, toastTone = "default" }: Props) {
  if (!toast) return null;
  return (
    <div
      className={`app-toast${toastTone === "warn" ? " is-warn" : ""}`}
      role={toastTone === "warn" ? "alert" : "status"}
    >
      {toast}
    </div>
  );
}
