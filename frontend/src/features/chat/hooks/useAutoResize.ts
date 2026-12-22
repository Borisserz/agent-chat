/** Auto-resize composer textarea up to maxHeightPx and return multiline state. */

import { useEffect, useState, type RefObject } from "react";

export function useAutoResize(
  value: string,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  maxHeightPx = 136,
): boolean {
  const [multiline, setMultiline] = useState(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    const next = Math.min(el.scrollHeight, maxHeightPx);
    el.style.height = next > 0 ? `${next}px` : "auto";
    setMultiline(next > 32);
  }, [value, textareaRef, maxHeightPx]);

  return multiline;
}
