/** App theme preference: light, dark, or follow the system. */

import { readStorage, STORAGE_KEYS, writeStorage } from "./storage";

export type ThemePreference = "light" | "dark" | "system";

const THEME_CHANGED_EVENT = "agent-chat:theme";

export function readThemePreference(): ThemePreference {
  const raw = readStorage(STORAGE_KEYS.theme);
  if (raw === "light" || raw === "dark" || raw === "system") return raw;
  return "system";
}

function resolveTheme(preference: ThemePreference): "light" | "dark" {
  if (preference === "light" || preference === "dark") return preference;
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function applyTheme(preference: ThemePreference = readThemePreference()): "light" | "dark" {
  const resolved = resolveTheme(preference);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

export function applyThemeWithTransition(
  preference: ThemePreference = readThemePreference(),
): void {
  if (typeof document === "undefined") {
    applyTheme(preference);
    return;
  }
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => unknown;
  };
  if (reduced || typeof doc.startViewTransition !== "function") {
    applyTheme(preference);
    return;
  }
  doc.startViewTransition(() => {
    applyTheme(preference);
  });
}

export function saveThemePreference(preference: ThemePreference): ThemePreference {
  writeStorage(STORAGE_KEYS.theme, preference);
  applyThemeWithTransition(preference);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(THEME_CHANGED_EVENT));
  }
  return preference;
}

export function subscribeTheme(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEYS.theme) {
      applyTheme();
      listener();
    }
  };
  window.addEventListener(THEME_CHANGED_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(THEME_CHANGED_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function watchSystemTheme(): () => void {
  if (typeof window === "undefined") return () => {};
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (!media) return () => {};
  const onChange = () => {
    if (readThemePreference() === "system") {
      applyTheme("system");
      window.dispatchEvent(new Event(THEME_CHANGED_EVENT));
    }
  };
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
