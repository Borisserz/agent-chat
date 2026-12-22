/** Auto-resize composer textarea up to 136px and toggle multiline class. */

import { useEffect, type RefObject } from "react";

export function useAutoResize(
  value: string,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  maxHeightPx = 136,
) {
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    const next = Math.min(el.scrollHeight, maxHeightPx);
    el.style.height = next > 0 ? `${next}px` : "auto";
    el.closest(".composer")?.classList.toggle("is-multiline", next > 32);
  }, [value, textareaRef, maxHeightPx]);
}
