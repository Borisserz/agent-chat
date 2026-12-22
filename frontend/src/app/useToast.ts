/** Transient toast state controller with monotonic id, dismiss, and pause-on-hover. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { ToastTone } from "../shared/ui/ToastBar";

export function useToast() {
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

  const showToast = useCallback(
    (msg: string, ms = 2200, tone: ToastTone = "default") => {
      activeRef.current = true;
      setToastId((prev) => prev + 1);
      setToastTone(tone);
      setToast(msg);
      scheduleDismiss(ms);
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
    if (!activeRef.current || remainingRef.current <= 0 || timerRef.current !== null) return;
    scheduleDismiss(remainingRef.current);
  }, [scheduleDismiss]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  return {
    toast,
    toastTone,
    toastId,
    showToast,
    dismissToast,
    pauseToast,
    resumeToast,
  };
}
