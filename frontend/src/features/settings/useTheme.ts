/** Reactive theme preference hook synced across Settings and browser tabs. */

import { useCallback, useEffect, useState } from "react";
import {
  readThemePreference,
  saveThemePreference,
  subscribeTheme,
  type ThemePreference,
  type ThemeTransitionOrigin,
} from "../../core/theme";

export function useTheme() {
  const [theme, setThemeState] = useState<ThemePreference>(readThemePreference);

  useEffect(() => {
    return subscribeTheme(() => {
      setThemeState(readThemePreference());
    });
  }, []);

  const setTheme = useCallback(
    (next: ThemePreference, origin?: ThemeTransitionOrigin) => {
      setThemeState(saveThemePreference(next, origin));
    },
    [],
  );

  return { theme, setTheme };
}
