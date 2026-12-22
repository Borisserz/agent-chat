/** Public backend limits and flags loaded from GET /api/config. */

import { useEffect, useState } from "react";
import { systemApi } from "../api/endpoints";
import type { PublicConfig } from "../domain/chatTypes";

export const DEFAULT_APP_CONFIG: PublicConfig = {
  message_max_length: 8000,
  search_query_max_length: 200,
  chat_title_max_length: 120,
  folder_name_max_length: 40,
  signup_enabled: true,
  generation_poll_interval_ms: 400,
};

export function useAppConfig() {
  const [config, setConfig] = useState<PublicConfig>(DEFAULT_APP_CONFIG);

  useEffect(() => {
    let cancelled = false;
    void systemApi
      .config()
      .then((next) => {
        if (!cancelled) setConfig(next);
      })
      .catch(() => {
        if (!cancelled) setConfig(DEFAULT_APP_CONFIG);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return config;
}
