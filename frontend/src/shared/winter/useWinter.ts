/** Reactive winter preferences and reduced-motion preference hook. */

import { useCallback, useEffect, useState } from "react";
import {
  readWinterPreferences,
  subscribeWinter,
  updateWinterPreferences,
  type SnowIntensity,
  type WinterPreferences,
} from "../../core/winter";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function readReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

export function useWinter(): {
  winter: WinterPreferences;
  reducedMotion: boolean;
  setEnabled: (enabled: boolean) => void;
  setIntensity: (intensity: SnowIntensity) => void;
  setGarland: (garland: boolean) => void;
  setSnowman: (snowman: boolean) => void;
  updateWinter: (patch: Partial<WinterPreferences>) => void;
} {
  const [winter, setWinterState] = useState<WinterPreferences>(readWinterPreferences);
  const [reducedMotion, setReducedMotion] = useState<boolean>(readReducedMotion);

  useEffect(() => {
    return subscribeWinter(() => {
      setWinterState(readWinterPreferences());
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia(REDUCED_MOTION_QUERY);
    setReducedMotion(media.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const updateWinter = useCallback((patch: Partial<WinterPreferences>) => {
    setWinterState(updateWinterPreferences(patch));
  }, []);

  const setEnabled = useCallback((enabled: boolean) => {
    setWinterState(updateWinterPreferences({ enabled }));
  }, []);

  const setIntensity = useCallback((intensity: SnowIntensity) => {
    setWinterState(updateWinterPreferences({ intensity }));
  }, []);

  const setGarland = useCallback((garland: boolean) => {
    setWinterState(updateWinterPreferences({ garland }));
  }, []);

  const setSnowman = useCallback((snowman: boolean) => {
    setWinterState(updateWinterPreferences({ snowman }));
  }, []);

  return {
    winter,
    reducedMotion,
    setEnabled,
    setIntensity,
    setGarland,
    setSnowman,
    updateWinter,
  };
}
