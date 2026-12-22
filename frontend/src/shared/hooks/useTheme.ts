/** Reactive theme preference hook synced across Settings, Admin, and browser tabs. */

import { useCallback, useEffect, useState } from "react";
import {
  readThemePreference,
  saveThemePreference,
  subscribeTheme,
  type ThemePreference,
} from "../../core/theme";

export function useTheme() {
  const [theme, setThemeState] = useState<ThemePreference>(readThemePreference);

  useEffect(() => {
    return subscribeTheme(() => {
      setThemeState(readThemePreference());
    });
  }, []);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(saveThemePreference(next));
  }, []);

  return { theme, setTheme };
}
