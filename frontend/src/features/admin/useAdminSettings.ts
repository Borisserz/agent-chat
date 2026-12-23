/** Shared loader and save lifecycle hook for admin runtime settings forms. */

import { useCallback, useState } from "react";
import { adminApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { useAsyncResource } from "../../shared/hooks/useAsyncResource";
import type { AdminSettings, AdminSettingsUpdate } from "../../types/admin";

type Options = {
  errorFallback: string;
  keepPreviousData?: boolean;
  onError: (value: string | null) => void;
  onHydrate: (settings: AdminSettings, meta?: { fromSave?: boolean }) => void;
  onSaved?: () => void;
};

export function useAdminSettings({
  errorFallback,
  keepPreviousData = false,
  onError,
  onHydrate,
  onSaved,
}: Options) {
  const [savedNotice, setSavedNotice] = useState(false);

  const {
    data: settings,
    setData: setSettings,
    loading,
    reload,
  } = useAsyncResource<AdminSettings>(
    () => adminApi.settings(),
    [],
    {
      errorFallback,
      keepPreviousData,
      onError,
      onSuccess: (next) => onHydrate(next, { fromSave: false }),
    },
  );

  const saveSettings = useCallback(
    async (
      payload: AdminSettingsUpdate,
      saveErrorFallback: string,
    ): Promise<AdminSettings | null> => {
      setSavedNotice(false);
      onError(null);
      try {
        const next = await adminApi.saveSettings(payload);
        setSettings(next);
        onHydrate(next, { fromSave: true });
        setSavedNotice(true);
        onSaved?.();
        return next;
      } catch (err) {
        onError(getErrorMessage(err, saveErrorFallback));
        return null;
      }
    },
    [onError, onHydrate, onSaved, setSettings],
  );

  const clearSavedNotice = useCallback(() => {
    setSavedNotice(false);
  }, []);

  return {
    settings,
    loading,
    reload,
    savedNotice,
    clearSavedNotice,
    saveSettings,
  };
}
