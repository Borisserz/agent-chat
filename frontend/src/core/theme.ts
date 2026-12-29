/** App theme preference: light, dark, or follow the system. */

import { readStorage, STORAGE_KEYS, writeStorage } from "./storage";

export type ThemePreference = "light" | "dark" | "system";
export type ThemeTransitionOrigin = { x: number; y: number };

const THEME_CHANGED_EVENT = "agent-chat:theme";

export function readThemePreference(): ThemePreference {
  const raw = readStorage(STORAGE_KEYS.theme);
  if (raw === "light" || raw === "dark" || raw === "system") return raw;
  return "system";
}

export function getResolvedTheme(
  preference: ThemePreference = readThemePreference(),
): "light" | "dark" {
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
  const resolved = getResolvedTheme(preference);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

function clearRadialWipeProps(root: HTMLElement): void {
  delete root.dataset.themeTransition;
  root.style.removeProperty("--theme-wipe-x");
  root.style.removeProperty("--theme-wipe-y");
  root.style.removeProperty("--theme-wipe-r");
}

function applyThemeWithTransition(
  preference: ThemePreference = readThemePreference(),
  origin?: ThemeTransitionOrigin,
): void {
  if (typeof document === "undefined") {
    applyTheme(preference);
    return;
  }
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) =>
      | {
          ready?: Promise<unknown>;
          updateCallbackDone?: Promise<unknown>;
          finished?: Promise<unknown>;
        }
      | undefined;
  };
  if (reduced || typeof doc.startViewTransition !== "function") {
    applyTheme(preference);
    return;
  }

  const root = document.documentElement;
  const useRadial =
    Boolean(origin) &&
    Number.isFinite(origin?.x) &&
    Number.isFinite(origin?.y) &&
    typeof window !== "undefined";

  if (useRadial && origin) {
    const maxR = Math.ceil(
      Math.hypot(
        Math.max(origin.x, window.innerWidth - origin.x),
        Math.max(origin.y, window.innerHeight - origin.y),
      ),
    );
    root.dataset.themeTransition = "radial";
    root.style.setProperty("--theme-wipe-x", `${Math.round(origin.x)}px`);
    root.style.setProperty("--theme-wipe-y", `${Math.round(origin.y)}px`);
    root.style.setProperty("--theme-wipe-r", `${maxR}px`);
  } else {
    clearRadialWipeProps(root);
  }

  try {
    const vt = doc.startViewTransition(() => {
      applyTheme(preference);
    });
    // Suppress AbortError rejections when rapid toggles supersede an in-flight transition.
    vt?.ready?.catch(() => {});
    vt?.updateCallbackDone?.catch(() => {});
    if (useRadial) {
      Promise.resolve(vt?.finished)
        .catch(() => {})
        .finally(() => {
          clearRadialWipeProps(root);
        });
    } else {
      vt?.finished?.catch(() => {});
    }
  } catch {
    if (useRadial) clearRadialWipeProps(root);
    applyTheme(preference);
  }
}

export function saveThemePreference(
  preference: ThemePreference,
  origin?: ThemeTransitionOrigin,
): ThemePreference {
  writeStorage(STORAGE_KEYS.theme, preference);
  applyThemeWithTransition(preference, origin);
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
