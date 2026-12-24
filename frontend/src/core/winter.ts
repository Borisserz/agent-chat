/** Seasonal winter ambiance preferences: snowfall, fairy garland, and snowman. */

import { readStorage, STORAGE_KEYS, writeStorage } from "./storage";

export type SnowIntensity = "light" | "medium" | "blizzard";

export type WinterPreferences = {
  enabled: boolean;
  intensity: SnowIntensity;
  garland: boolean;
  snowman: boolean;
};

const WINTER_CHANGED_EVENT = "agent-chat:winter";

function isSnowIntensity(value: unknown): value is SnowIntensity {
  return value === "light" || value === "medium" || value === "blizzard";
}

export function isWinterSeason(date: Date = new Date()): boolean {
  const month = date.getMonth();
  return month === 11 || month === 0 || month === 1;
}

export function defaultWinterPreferences(date: Date = new Date()): WinterPreferences {
  return {
    enabled: isWinterSeason(date),
    intensity: "medium",
    garland: true,
    snowman: true,
  };
}

export function readWinterPreferences(): WinterPreferences {
  const defaults = defaultWinterPreferences();
  const raw = readStorage(STORAGE_KEYS.winter);
  if (!raw) return defaults;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return defaults;
  }

  const record = parsed as Record<string, unknown>;
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : defaults.enabled,
    intensity: isSnowIntensity(record.intensity) ? record.intensity : defaults.intensity,
    garland: typeof record.garland === "boolean" ? record.garland : defaults.garland,
    snowman: typeof record.snowman === "boolean" ? record.snowman : defaults.snowman,
  };
}

export function applyWinter(
  prefs: WinterPreferences = readWinterPreferences(),
): WinterPreferences {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.winter = prefs.enabled ? "on" : "off";
    document.documentElement.dataset.winterIntensity = prefs.intensity;
  }
  return prefs;
}

export function saveWinterPreferences(prefs: WinterPreferences): WinterPreferences {
  const next: WinterPreferences = {
    enabled: Boolean(prefs.enabled),
    intensity: isSnowIntensity(prefs.intensity) ? prefs.intensity : "medium",
    garland: Boolean(prefs.garland),
    snowman: Boolean(prefs.snowman),
  };
  writeStorage(STORAGE_KEYS.winter, JSON.stringify(next));
  applyWinter(next);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(WINTER_CHANGED_EVENT));
  }
  return next;
}

export function updateWinterPreferences(
  patch: Partial<WinterPreferences>,
): WinterPreferences {
  const current = readWinterPreferences();
  return saveWinterPreferences({
    enabled: patch.enabled ?? current.enabled,
    intensity: patch.intensity ?? current.intensity,
    garland: patch.garland ?? current.garland,
    snowman: patch.snowman ?? current.snowman,
  });
}

export function subscribeWinter(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEYS.winter) {
      applyWinter();
      listener();
    }
  };
  window.addEventListener(WINTER_CHANGED_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(WINTER_CHANGED_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}
