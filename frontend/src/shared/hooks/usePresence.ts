/** Keeps a component mounted briefly after `open` flips false so exit animations can play. */

import { useEffect, useState } from "react";

export function usePresence(
  open: boolean,
  exitMs = 120,
): { mounted: boolean; state: "open" | "closing" } {
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || exitMs <= 0) {
      setMounted(false);
      return;
    }
    const id = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(id);
  }, [open, mounted, exitMs]);

  return {
    mounted: open || mounted,
    state: open ? "open" : "closing",
  };
}
