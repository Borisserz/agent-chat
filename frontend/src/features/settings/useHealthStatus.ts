/** Live backend health probe (`GET /api/health`), fetched lazily when Settings opens. */

import { useCallback, useEffect, useRef, useState } from "react";
import { systemApi } from "../../api";
import { isAbortError } from "../../core/errors";
import type { HealthSnapshot } from "../../types/system";

export function useHealthStatus(autoProbe = false) {
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [checking, setChecking] = useState(false);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setChecking(true);
    try {
      const snap = await systemApi.health(controller.signal);
      if (seq !== seqRef.current) return;
      setHealth(snap);
      setHealthError(false);
    } catch (err) {
      if (seq !== seqRef.current || isAbortError(err)) return;
      setHealth(null);
      setHealthError(true);
    } finally {
      if (seq === seqRef.current) {
        abortRef.current = null;
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    if (autoProbe) {
      void refresh();
    }
  }, [autoProbe, refresh]);

  useEffect(
    () => () => {
      seqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    },
    [],
  );

  return { health, healthError, checking, refresh };
}
