/** Live backend health probe (`GET /api/health`). */

import { useCallback, useEffect, useState } from "react";
import { systemApi } from "../api/endpoints";
import type { HealthSnapshot } from "../domain/chatTypes";

export function useHealthStatus() {
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [checking, setChecking] = useState(false);

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const snap = await systemApi.health();
      setHealth(snap);
      setHealthError(false);
    } catch {
      setHealth(null);
      setHealthError(true);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { health, healthError, checking, refresh };
}
