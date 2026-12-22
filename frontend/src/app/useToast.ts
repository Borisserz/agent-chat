/** Transient toast state controller. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { ToastTone } from "../shared/ui/ToastBar";

export function useToast() {
  const [toast, setToast] = useState<string | null>(null);
  const [toastTone, setToastTone] = useState<ToastTone>("default");
  const timerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (msg: string, ms = 2200, tone: ToastTone = "default") => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      setToastTone(tone);
      setToast(msg);
      timerRef.current = window.setTimeout(() => {
        setToast(null);
        setToastTone("default");
        timerRef.current = null;
      }, ms);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return { toast, toastTone, showToast };
}
