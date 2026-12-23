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
import {
  DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS,
  IMAGE_EXTENSIONS,
} from "../documents/helpers";

const DEFAULT_APP_CONFIG: PublicConfig = {
  message_max_length: 8000,
  search_query_max_length: 200,
  chat_title_max_length: 120,
  folder_name_max_length: 40,
  signup_enabled: true,
  model_name: "",
  model_context_window: 40000,
  upload_max_file_bytes: 20 * 1024 * 1024,
  upload_max_files_per_chat: 10,
  upload_allowed_extensions: DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS,
  upload_allowed_image_extensions: IMAGE_EXTENSIONS,
  upload_max_image_bytes: 10 * 1024 * 1024,
  vision_max_images_per_turn: 4,
  document_context_max_tokens: 24_000,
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
      const next = await systemApi.config();
      setConfig({ ...DEFAULT_APP_CONFIG, ...next });
    } catch {
      // Keep the last known config on a transient refresh failure.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void systemApi
      .config()
      .then((next) => {
        if (!cancelled) setConfig({ ...DEFAULT_APP_CONFIG, ...next });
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
