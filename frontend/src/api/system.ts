/** System API client (mirrors backend/app/api/routers/health.py). */

import type { HealthSnapshot, PublicConfig } from "../types/system";
import { apiJson } from "./client";

export const systemApi = {
  health: (signal?: AbortSignal) =>
    apiJson<HealthSnapshot>("/api/health", signal ? { signal } : undefined),
  config: () => apiJson<PublicConfig>("/api/config"),
};
