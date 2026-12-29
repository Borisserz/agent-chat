/** Floating "Цитировать" + "Копировать" toolbar that appears over prose selections inside .messages. */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { usePresence } from "../../../shared/hooks/usePresence";
import { IconCheck, IconCopy } from "../../../shared/ui/icons";
import { computeQuotePopoverCoords, type PopoverBounds } from "../lib/quoteText";
import styles from "./QuotePopover.module.css";

type Props = {
  messagesRef: RefObject<HTMLDivElement | null>;
  chatKey: string | null;
  enabled: boolean;
  onQuote: (selectedText: string) => void;
};

type PopoverState = {
  text: string;
  top: number;
  left: number;
  caretX: number;
  placement: "above" | "below";
};

const POPOVER_FALLBACK_WIDTH = 216;
const POPOVER_FALLBACK_HEIGHT = 32;
const SELECTION_DEBOUNCE_MS = 110;
const PRESENCE_EXIT_MS = 120;
const COPY_FEEDBACK_MS = 750;
const CARET_EDGE_PADDING = 14;

const EXCLUDED_SELECTOR = [
  "input",
  "textarea",
  "button",
  "summary",
  ".msg-actions",
  ".md-code-head",
  ".msg-intent-summary",
  ".msg-attachments",
  ".msg-error-block",
  ".empty-hero",
].join(", ");

const CONTENT_SELECTOR = ".msg-md, .msg-body";

function closestElement(node: Node | null): Element | null {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

function isQuotableEndpoint(node: Node | null, root: HTMLElement): boolean {
  const el = closestElement(node);
  if (!el || !root.contains(el)) return false;
  if (el.closest(EXCLUDED_SELECTOR)) return false;
  return Boolean(el.closest(CONTENT_SELECTOR));
}

function readSelectionRect(range: Range): DOMRect | null {
  const rect = range.getBoundingClientRect();
  if (rect.width > 0 || rect.height > 0) return rect;
  const rects = range.getClientRects();
  return rects.length > 0 ? rects[0] : null;
}

function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(pointer: coarse)").matches === true
  );
}

function computeCaretX(
  selectionRect: { left: number; width: number },
  popoverLeft: number,
  popoverWidth: number,
): number {
  const centerX = selectionRect.left + selectionRect.width / 2;
  const raw = centerX - popoverLeft;
  const minX = Math.min(CARET_EDGE_PADDING, popoverWidth / 2);
  const maxX = Math.max(minX, popoverWidth - CARET_EDGE_PADDING);
  return Math.min(Math.max(raw, minX), maxX);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy.
    }
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function QuoteGlyph({ className }: { className?: string }) {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M10 11H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.6-1.5 4.4-4 5M19 11h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6c0 2.6-1.5 4.4-4 5"
      />
    </svg>
  );
}

export const QuotePopover = memo(function QuotePopover({
  messagesRef,
  chatKey,
  enabled,
  onQuote,
}: Props) {
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [copied, setCopied] = useState(false);
  const lastPopoverRef = useRef<PopoverState | null>(null);
  if (popover) {
    lastPopoverRef.current = popover;
  }
  const presence = usePresence(Boolean(popover), PRESENCE_EXIT_MS);

  const popoverRef = useRef<HTMLDivElement>(null);
  const lastAnchorRef = useRef<Pick<PopoverBounds, "selectionRect" | "containerRect"> | null>(null);
  const pointerSelectingRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const onQuoteRef = useRef(onQuote);
  onQuoteRef.current = onQuote;

  const clearTimers = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearTimers();
    clearCopyTimer();
    lastAnchorRef.current = null;
    setCopied(false);
    setPopover(null);
  }, [clearTimers, clearCopyTimer]);

  const evaluateSelection = useCallback(() => {
    const root = messagesRef.current;
    if (!enabled || !root) {
      setPopover(null);
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setPopover(null);
      return;
    }
    const rawText = selection.toString();
    if (!rawText.trim()) {
      setPopover(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (
      !isQuotableEndpoint(range.startContainer, root) ||
      !isQuotableEndpoint(range.endContainer, root)
    ) {
      setPopover(null);
      return;
    }
    const rect = readSelectionRect(range);
    if (!rect) {
      setPopover(null);
      return;
    }
    const containerRect = root.getBoundingClientRect();
    // Hide if the selected text is scrolled completely outside the visible messages viewport.
    if (rect.bottom < containerRect.top || rect.top > containerRect.bottom) {
      setPopover(null);
      return;
    }
    const selectionRect = {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      width: rect.width,
    };
    const boundsContainerRect = {
      top: containerRect.top,
      bottom: containerRect.bottom,
      left: containerRect.left,
      right: containerRect.right,
    };
    lastAnchorRef.current = { selectionRect, containerRect: boundsContainerRect };
    const measuredWidth = popoverRef.current?.offsetWidth || POPOVER_FALLBACK_WIDTH;
    const measuredHeight = popoverRef.current?.offsetHeight || POPOVER_FALLBACK_HEIGHT;
    const coords = computeQuotePopoverCoords({
      selectionRect,
      containerRect: boundsContainerRect,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      popoverSize: {
        width: measuredWidth,
        height: measuredHeight,
      },
      preferBelow: isCoarsePointer(),
    });
    const caretX = computeCaretX(selectionRect, coords.left, measuredWidth);
    clearCopyTimer();
    setCopied(false);
    setPopover({
      text: rawText,
      top: coords.top,
      left: coords.left,
      caretX,
      placement: coords.placement,
    });
  }, [enabled, messagesRef, clearCopyTimer]);

  // Re-clamp once mounted with actual rendered dimensions so edges never clip.
  useLayoutEffect(() => {
    if (!popover || !popoverRef.current || !lastAnchorRef.current) return;
    const actualWidth = popoverRef.current.offsetWidth;
    const actualHeight = popoverRef.current.offsetHeight;
    if (actualWidth <= 0 || actualHeight <= 0) return;
    const coords = computeQuotePopoverCoords({
      selectionRect: lastAnchorRef.current.selectionRect,
      containerRect: lastAnchorRef.current.containerRect,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      popoverSize: {
        width: actualWidth,
        height: actualHeight,
      },
      preferBelow: isCoarsePointer(),
    });
    const caretX = computeCaretX(
      lastAnchorRef.current.selectionRect,
      coords.left,
      actualWidth,
    );
    if (
      Math.abs(coords.left - popover.left) > 0.5 ||
      Math.abs(coords.top - popover.top) > 0.5 ||
      Math.abs(caretX - popover.caretX) > 0.5 ||
      coords.placement !== popover.placement
    ) {
      setPopover((prev) =>
        prev
          ? {
              ...prev,
              top: coords.top,
              left: coords.left,
              caretX,
              placement: coords.placement,
            }
          : null,
      );
    }
  }, [popover]);

  useEffect(() => {
    dismiss();
  }, [chatKey, enabled, dismiss]);

  useEffect(() => () => clearCopyTimer(), [clearCopyTimer]);

  useEffect(() => {
    if (!enabled) return;

    const scheduleEval = (delayMs: number) => {
      clearTimers();
      if (delayMs === 0) {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          evaluateSelection();
        });
      } else {
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null;
          evaluateSelection();
        }, delayMs);
      }
    };

    const onMouseDown = (event: MouseEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && popoverRef.current?.contains(target)) {
        return;
      }
      const root = messagesRef.current;
      if (event.button === 0 && target && root?.contains(target)) {
        pointerSelectingRef.current = true;
      }
      dismiss();
    };

    const onMouseUp = (event: MouseEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && popoverRef.current?.contains(target)) {
        pointerSelectingRef.current = false;
        return;
      }
      const wasSelecting = pointerSelectingRef.current;
      pointerSelectingRef.current = false;
      const root = messagesRef.current;
      if (wasSelecting || (target && root?.contains(target))) {
        scheduleEval(0);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      if (
        event.shiftKey ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        scheduleEval(0);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        dismiss();
      }
    };

    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.toString().trim()) {
        dismiss();
        return;
      }
      if (pointerSelectingRef.current) return;
      scheduleEval(SELECTION_DEBOUNCE_MS);
    };

    const onScrollOrResize = () => {
      dismiss();
    };

    const onWindowBlur = () => {
      pointerSelectingRef.current = false;
    };

    const root = messagesRef.current;
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    root?.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("blur", onWindowBlur);

    return () => {
      clearTimers();
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
      root?.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [enabled, messagesRef, clearTimers, dismiss, evaluateSelection]);

  const readChosenText = useCallback(() => {
    const liveText = window.getSelection()?.toString() ?? "";
    return liveText.trim() ? liveText : popover?.text ?? lastPopoverRef.current?.text ?? "";
  }, [popover?.text]);

  const triggerQuote = useCallback(() => {
    const chosen = readChosenText();
    if (!chosen.trim()) {
      dismiss();
      return;
    }
    window.getSelection()?.removeAllRanges();
    dismiss();
    onQuoteRef.current(chosen);
  }, [dismiss, readChosenText]);

  const triggerCopy = useCallback(() => {
    const chosen = readChosenText();
    if (!chosen.trim()) {
      dismiss();
      return;
    }
    void copyTextToClipboard(chosen).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearCopyTimer();
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
        setPopover(null);
      }, COPY_FEEDBACK_MS);
    });
  }, [clearCopyTimer, dismiss, readChosenText]);

  const handleActionMouseDown = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    // Prevent mouseDown from collapsing the active selection before onClick runs.
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleQuoteClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      triggerQuote();
    },
    [triggerQuote],
  );

  const handleCopyClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      triggerCopy();
    },
    [triggerCopy],
  );

  const display = lastPopoverRef.current;
  if (!presence.mounted || !display) return null;

  const style = {
    top: `${display.top}px`,
    left: `${display.left}px`,
    "--caret-x": `${display.caretX}px`,
  } as CSSProperties;

  return (
    <div
      ref={popoverRef}
      className={styles.popover}
      data-placement={display.placement}
      data-state={presence.state}
      style={style}
      role="toolbar"
      aria-label="Действия с выделенным текстом"
      aria-hidden={presence.state === "closing" || undefined}
    >
      <div className={styles.toolbar}>
        <button
          type="button"
          className={styles.button}
          onMouseDown={handleActionMouseDown}
          onClick={handleQuoteClick}
          title="Цитировать выделенный текст"
        >
          <QuoteGlyph className={styles.icon} />
          <span>Цитировать</span>
        </button>
        <span className={styles.divider} aria-hidden="true" />
        <button
          type="button"
          className={`${styles.button}${copied ? ` ${styles.buttonCopied}` : ""}`}
          onMouseDown={handleActionMouseDown}
          onClick={handleCopyClick}
          title={copied ? "Скопировано" : "Копировать выделенный текст"}
          aria-label={copied ? "Скопировано" : "Копировать выделенный текст"}
        >
          <span className={styles.copyIconSlot} aria-hidden="true">
            <IconCopy size={13} className={styles.icoCopy} />
            <IconCheck size={13} className={styles.icoCheck} />
          </span>
          <span>{copied ? "Скопировано" : "Копировать"}</span>
        </button>
      </div>
    </div>
  );
});
