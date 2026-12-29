/** System API client (mirrors backend/app/api/routers/health.py). */

import type { HealthSnapshot, HomeGreeting, PublicConfig } from "../types/system";
import { apiJson } from "./client";

export const systemApi = {
  health: (signal?: AbortSignal) =>
    apiJson<HealthSnapshot>("/api/health", signal ? { signal } : undefined),
  config: () => apiJson<PublicConfig>("/api/config"),
  greeting: (hour: number, signal?: AbortSignal) =>
    apiJson<HomeGreeting>(
      `/api/greeting?hour=${hour}`,
      signal ? { signal } : undefined,
    ),
};
