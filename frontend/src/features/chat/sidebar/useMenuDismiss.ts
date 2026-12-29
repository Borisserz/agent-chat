/** Shared dismiss hook for popover/context menus (Escape, outside pointerdown, resize, scroll). */

import { useEffect, useRef, type RefObject } from "react";

type Options = {
  open: boolean;
  onClose: () => void;
  menuRef: RefObject<HTMLElement | null>;
  excludeRefs?: Array<RefObject<HTMLElement | null>>;
  closeOnExternalScroll?: boolean;
  triggerRef?: RefObject<HTMLElement | null>;
  manageFocus?: boolean;
};

export function useMenuDismiss({
  open,
  onClose,
  menuRef,
  excludeRefs = [],
  closeOnExternalScroll = false,
  triggerRef,
  manageFocus = false,
}: Options) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const excludeRefsRef = useRef(excludeRefs);
  excludeRefsRef.current = excludeRefs;

  useEffect(() => {
    if (!open) return;

    let rafId: number | null = null;
    if (manageFocus) {
      rafId = window.requestAnimationFrame(() => {
        const first = menuRef.current?.querySelector<HTMLElement>(
          '[role="menuitem"]:not(:disabled)',
        );
        first?.focus();
      });
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (manageFocus) {
          event.preventDefault();
          onCloseRef.current();
          triggerRef?.current?.focus();
        } else {
          onCloseRef.current();
        }
        return;
      }

      if (!manageFocus) return;
      const menu = menuRef.current;
      if (!menu || !menu.contains(event.target as Node | null)) return;
      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }
      const items = Array.from(
        menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
      );
      if (items.length === 0) return;
      event.preventDefault();
      const currentIndex = items.indexOf(document.activeElement as HTMLElement);
      let nextIndex = 0;
      if (event.key === "ArrowDown") {
        nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
      } else if (event.key === "ArrowUp") {
        nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = items.length - 1;
      }
      items[nextIndex]?.focus();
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
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onResize);
      if (closeOnExternalScroll) {
        window.removeEventListener("scroll", onScroll, true);
      }
    };
  }, [open, menuRef, triggerRef, manageFocus, closeOnExternalScroll]);
}
