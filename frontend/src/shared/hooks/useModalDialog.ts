/** Shared modal behavior: focus trap, Escape handling, backdrop close, and ref-counted body scroll lock. */

import { useCallback, useEffect, useId, useRef, type MouseEvent, type RefObject } from "react";
import { useFocusTrap } from "./useFocusTrap";

let scrollLockCount = 0;
let previousBodyOverflow = "";
const openModalStack: symbol[] = [];

function lockBodyScroll(): void {
  if (typeof document === "undefined") return;
  if (scrollLockCount === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  scrollLockCount += 1;
}

function unlockBodyScroll(): void {
  if (typeof document === "undefined" || scrollLockCount === 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount === 0) {
    document.body.style.overflow = previousBodyOverflow;
  }
}

type Options = {
  open: boolean;
  onClose: () => void;
  onOpen?: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
};

export function useModalDialog({
  open,
  onClose,
  onOpen,
  onKeyDown,
  initialFocusRef,
}: Options) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const onOpenRef = useRef(onOpen);
  const onKeyDownRef = useRef(onKeyDown);
  const modalIdRef = useRef<symbol | null>(null);

  onCloseRef.current = onClose;
  onOpenRef.current = onOpen;
  onKeyDownRef.current = onKeyDown;

  const isTopModal = useCallback(
    () =>
      modalIdRef.current !== null &&
      openModalStack[openModalStack.length - 1] === modalIdRef.current,
    [],
  );

  useFocusTrap(dialogRef, { active: open, initialFocusRef, shouldTrap: isTopModal });

  useEffect(() => {
    if (!open) return;
    const modalId = Symbol("modal");
    modalIdRef.current = modalId;
    openModalStack.push(modalId);
    lockBodyScroll();
    onOpenRef.current?.();

    const handleKey = (event: KeyboardEvent) => {
      if (openModalStack[openModalStack.length - 1] !== modalId) return;
      if (event.key === "Escape") {
        if (event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      onKeyDownRef.current?.(event);
    };

    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("keydown", handleKey);
      const index = openModalStack.indexOf(modalId);
      if (index !== -1) openModalStack.splice(index, 1);
      if (modalIdRef.current === modalId) modalIdRef.current = null;
      unlockBodyScroll();
    };
  }, [open]);

  const onBackdropMouseDown = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) {
      onCloseRef.current();
    }
  }, []);

  return { titleId, dialogRef, onBackdropMouseDown };
}
