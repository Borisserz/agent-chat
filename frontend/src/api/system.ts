/** System API client (mirrors backend/app/api/routers/health.py). */

import type { HealthSnapshot, PublicConfig } from "../domain/system";
import { apiJson } from "./client";

export const systemApi = {
  health: () => apiJson<HealthSnapshot>("/api/health"),
  config: () => apiJson<PublicConfig>("/api/config"),
};
