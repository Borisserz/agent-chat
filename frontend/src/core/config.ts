/** Environment feature flags. */

function readEnv(): Record<string, string | undefined> {
  const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  return metaEnv && typeof metaEnv === "object" ? metaEnv : {};
}

function flagOn(raw: string | undefined, defaultValue = false): boolean {
  if (raw == null || raw === "") return defaultValue;
  return raw === "1" || raw.toLowerCase() === "true";
}

const env = readEnv();

export const FEATURES = {
  apiBaseUrl: (env.VITE_API_BASE_URL || "").trim().replace(/\/+$/, ""),
  enableAuth: flagOn(env.VITE_ENABLE_AUTH, true),
} as const;
