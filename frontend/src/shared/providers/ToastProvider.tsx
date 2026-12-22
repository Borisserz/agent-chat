/** Root transient toast provider rendering a single ToastBar with pause-on-hover and ref-stable API. */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ToastBar, type ToastTone } from "../ui/ToastBar";

export type ShowToast = (
  message: string,
  tone?: ToastTone,
  durationMs?: number,
) => void;

const ToastContext = createContext<ShowToast | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<string | null>(null);
  const [toastTone, setToastTone] = useState<ToastTone>("default");
  const [toastId, setToastId] = useState(0);
  const timerRef = useRef<number | null>(null);
  const remainingRef = useRef(0);
  const startedAtRef = useRef(0);
  const activeRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearTimer();
    activeRef.current = false;
    setToast(null);
    remainingRef.current = 0;
  }, [clearTimer]);

  const scheduleDismiss = useCallback(
    (ms: number) => {
      clearTimer();
      remainingRef.current = ms;
      startedAtRef.current = Date.now();
      timerRef.current = window.setTimeout(() => {
        activeRef.current = false;
        setToast(null);
        timerRef.current = null;
        remainingRef.current = 0;
      }, ms);
    },
    [clearTimer],
  );

  const showToast = useCallback<ShowToast>(
    (message, tone = "default", durationMs = 2200) => {
      activeRef.current = true;
      setToastId((prev) => prev + 1);
      setToastTone(tone);
      setToast(message);
      scheduleDismiss(durationMs);
    },
    [scheduleDismiss],
  );

  const pauseToast = useCallback(() => {
    if (timerRef.current === null) return;
    const elapsed = Date.now() - startedAtRef.current;
    remainingRef.current = Math.max(400, remainingRef.current - elapsed);
    clearTimer();
  }, [clearTimer]);

  const resumeToast = useCallback(() => {
    if (!activeRef.current || remainingRef.current <= 0 || timerRef.current !== null) {
      return;
    }
    scheduleDismiss(remainingRef.current);
  }, [scheduleDismiss]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  return (
    <ToastContext.Provider value={showToast}>
      {children}
      <ToastBar
        toast={toast}
        toastTone={toastTone}
        toastId={toastId}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
      />
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within ToastProvider");
  }
  return ctx;
}
