/** Shared dismiss hook for popover/context menus (Escape, outside pointerdown, resize, scroll). */

import { useEffect, useRef, type RefObject } from "react";

type Options = {
  open: boolean;
  onClose: () => void;
  menuRef: RefObject<HTMLElement | null>;
  excludeRefs?: Array<RefObject<HTMLElement | null>>;
  closeOnExternalScroll?: boolean;
};

export function useMenuDismiss({
  open,
  onClose,
  menuRef,
  excludeRefs = [],
  closeOnExternalScroll = false,
}: Options) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const excludeRefsRef = useRef(excludeRefs);
  excludeRefsRef.current = excludeRefs;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (excludeRefsRef.current.some((ref) => ref.current?.contains(target))) return;
      onCloseRef.current();
    };
    const onResize = () => onCloseRef.current();
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onResize);
    if (closeOnExternalScroll) {
      window.addEventListener("scroll", onScroll, true);
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onResize);
      if (closeOnExternalScroll) {
        window.removeEventListener("scroll", onScroll, true);
      }
    };
  }, [open, menuRef, closeOnExternalScroll]);
}
