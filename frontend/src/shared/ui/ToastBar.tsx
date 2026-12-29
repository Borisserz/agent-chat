/** Transient toast notification bar with 4 semantic tones, exit animation, dismiss, and pause-on-hover. */

import { useRef } from "react";
import { createPortal } from "react-dom";
import { usePresence } from "../hooks/usePresence";
import { IconAlertCircle, IconCheck, IconX } from "./icons";

export type ToastTone = "default" | "ok" | "warn" | "danger";

type Props = {
  toast: string | null;
  toastTone?: ToastTone;
  toastId?: number;
  onDismiss?: () => void;
  onPause?: () => void;
  onResume?: () => void;
};

export function ToastBar({
  toast,
  toastTone = "default",
  toastId = 0,
  onDismiss,
  onPause,
  onResume,
}: Props) {
  const { mounted, state } = usePresence(Boolean(toast), 120);
  const lastRef = useRef<{ text: string; tone: ToastTone; id: number } | null>(null);
  if (toast) {
    lastRef.current = { text: toast, tone: toastTone, id: toastId };
  }
  const shown = toast
    ? { text: toast, tone: toastTone, id: toastId }
    : lastRef.current;

  if (!mounted || !shown) return null;

  const isAlert = shown.tone === "warn" || shown.tone === "danger";

  const toastNode = (
    <div
      key={shown.id}
      className={`app-toast is-${shown.tone}`}
      data-state={state}
      role={isAlert ? "alert" : "status"}
      onMouseEnter={onPause}
      onMouseLeave={onResume}
      onFocus={onPause}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onResume?.();
        }
      }}
    >
      {shown.tone === "ok" ? (
        <IconCheck size={15} className="app-toast-ico" />
      ) : null}
      {shown.tone === "warn" || shown.tone === "danger" ? (
        <IconAlertCircle size={15} className="app-toast-ico" />
      ) : null}
      <span className="app-toast-text">{shown.text}</span>
      {onDismiss ? (
        <button
          type="button"
          className="app-toast-close"
          onClick={onDismiss}
          aria-label="Закрыть уведомление"
        >
          <IconX size={13} />
        </button>
      ) : null}
    </div>
  );

  return typeof document !== "undefined" ? createPortal(toastNode, document.body) : toastNode;
}
