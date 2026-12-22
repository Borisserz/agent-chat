/** App theme preference: light, dark, or follow the system. */

import { readStorage, writeStorage } from "./storage";

export type ThemePreference = "light" | "dark" | "system";

export const THEME_STORAGE_KEY = "agentChat.theme";

export function readThemePreference(): ThemePreference {
  const raw = readStorage(THEME_STORAGE_KEY);
  if (raw === "light" || raw === "dark" || raw === "system") return raw;
  return "system";
}

export function resolveTheme(preference: ThemePreference): "light" | "dark" {
  if (preference === "light" || preference === "dark") return preference;
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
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

export function saveThemePreference(preference: ThemePreference): ThemePreference {
  writeStorage(THEME_STORAGE_KEY, preference);
  applyTheme(preference);
  window.dispatchEvent(new Event("agent-chat:theme"));
  return preference;
}

export function watchSystemTheme(): () => void {
  if (typeof window === "undefined") return () => {};
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (readThemePreference() === "system") applyTheme("system");
  };
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
