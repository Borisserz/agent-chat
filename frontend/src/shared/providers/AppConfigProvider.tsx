/** Root provider loading public backend limits and flags once from GET /api/config. */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { systemApi } from "../../api";
import type { PublicConfig } from "../../types/system";

const DEFAULT_APP_CONFIG: PublicConfig = {
  message_max_length: 8000,
  search_query_max_length: 200,
  chat_title_max_length: 120,
  folder_name_max_length: 40,
  signup_enabled: true,
  model_name: "",
  model_context_window: 40000,
};

export type AppConfigContextValue = {
  config: PublicConfig;
  loaded: boolean;
  reload: () => Promise<void>;
};

const AppConfigContext = createContext<AppConfigContextValue | null>(null);

export function AppConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<PublicConfig>(DEFAULT_APP_CONFIG);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    try {
      setConfig(await systemApi.config());
    } catch {
      setConfig({ ...DEFAULT_APP_CONFIG, signup_enabled: false });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void systemApi
      .config()
      .then((next) => {
        if (!cancelled) setConfig(next);
      })
      .catch(() => {
        if (!cancelled) {
          setConfig({ ...DEFAULT_APP_CONFIG, signup_enabled: false });
        }
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<AppConfigContextValue>(
    () => ({ config, loaded, reload }),
    [config, loaded, reload],
  );

  return (
    <AppConfigContext.Provider value={value}>
      {children}
    </AppConfigContext.Provider>
  );
}

export function useAppConfig(): AppConfigContextValue {
  const ctx = useContext(AppConfigContext);
  if (!ctx) {
    throw new Error("useAppConfig must be used within AppConfigProvider");
  }
  return ctx;
}
