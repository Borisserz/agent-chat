/** Stick-to-bottom chat scrolling with smooth non-blocking stream follow and table anchoring. */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import type { ChatMsg } from "../../../types/chat";
import {
  canConsumeWheelScroll,
  computeScrollGap,
  nextStickOnScroll,
  nextStickOnWheel,
  scrollTopAfterMessageGrowth,
  stepSmoothScroll,
} from "../lib/chatScroll";

type Deps = {
  msgs: ChatMsg[];
  messagesRef: RefObject<HTMLDivElement | null>;
  stickBottom: MutableRefObject<boolean>;
  holdPosition?: boolean;
};

function activeTrailingTableHeader(el: HTMLElement): HTMLElement | null {
  const rows = el.querySelectorAll(":scope > [data-msg-row]");
  const last = rows[rows.length - 1];
  const blocks = last?.querySelectorAll(".msg-md-block");
  const lastBlock = blocks?.[blocks.length - 1];
  if (!lastBlock?.querySelector(".msg-table-wrap")) return null;
  const header = lastBlock.querySelector("thead");
  return header instanceof HTMLElement ? header : null;
}

function hasNestedVerticalScroll(
  target: EventTarget | null,
  root: HTMLElement,
  deltaY: number,
): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    if (node instanceof HTMLElement) {
      const overflowY = getComputedStyle(node).overflowY;
      if (
        (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
        canConsumeWheelScroll(
          { scrollHeight: node.scrollHeight, scrollTop: node.scrollTop, clientHeight: node.clientHeight },
          deltaY,
        )
      ) {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

export function useChatScroll({ msgs, messagesRef, stickBottom, holdPosition = false }: Deps) {
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const rafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const bottomPadRef = useRef(0);
  const msgsLengthRef = useRef(msgs.length);
  msgsLengthRef.current = msgs.length;
  const prevMsgCountRef = useRef(msgs.length);
  const prevFirstIdRef = useRef<string | null>(msgs[0]?.id ?? null);
  const touchStartYRef = useRef<number | null>(null);

  const stopScrollLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const syncScrollBottomFlag = useCallback(
    (el: HTMLDivElement) => {
      const show = !stickBottom.current && computeScrollGap(el) > 160 && msgsLengthRef.current > 0;
      setShowScrollBottom((prev) => (prev === show ? prev : show));
    },
    [stickBottom],
  );

  const writeScrollTop = useCallback((el: HTMLDivElement, top: number) => {
    el.scrollTop = top;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const follow = useCallback(
    (instant = false) => {
      const el = messagesRef.current;
      if (!el || !stickBottom.current) return;

      const header = activeTrailingTableHeader(el);
      if (header) {
        const headerTop = header.getBoundingClientRect().top - el.getBoundingClientRect().top;
        const target = scrollTopAfterMessageGrowth({
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          bottomPad: bottomPadRef.current,
          headerTopInView: headerTop,
        });
        if (Math.abs(target - el.scrollTop) > 1) {
          stopScrollLoop();
          writeScrollTop(el, target);
        }
        if (computeScrollGap(el) > 64) {
          stickBottom.current = false;
          syncScrollBottomFlag(el);
        }
        return;
      }

      const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (instant || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        stopScrollLoop();
        writeScrollTop(el, targetTop);
        syncScrollBottomFlag(el);
        return;
      }
      if (rafRef.current !== null) return;
      let prevTs = performance.now();
      const step = (ts: number) => {
        rafRef.current = null;
        const node = messagesRef.current;
        if (!node || !stickBottom.current) return;
        const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
        if (Math.abs(maxTop - node.scrollTop) <= 1) {
          writeScrollTop(node, maxTop);
          syncScrollBottomFlag(node);
          return;
        }
        writeScrollTop(node, stepSmoothScroll(node.scrollTop, maxTop, ts - prevTs));
        prevTs = ts;
        if (Math.abs(maxTop - node.scrollTop) > 1 && stickBottom.current) {
          rafRef.current = window.requestAnimationFrame(step);
        } else {
          syncScrollBottomFlag(node);
        }
      };
      rafRef.current = window.requestAnimationFrame(step);
    },
    [messagesRef, stickBottom, stopScrollLoop, syncScrollBottomFlag, writeScrollTop],
  );

  const scrollToBottom = useCallback(() => {
    stickBottom.current = true;
    setShowScrollBottom(false);
    follow(false);
  }, [stickBottom, follow]);

  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    lastScrollTopRef.current = el.scrollTop;
    bottomPadRef.current = Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;

    const disengage = () => {
      stickBottom.current = false;
      stopScrollLoop();
      syncScrollBottomFlag(el);
    };
    const onWheel = (e: WheelEvent) => {
      if (!hasNestedVerticalScroll(e.target, el, e.deltaY) && !nextStickOnWheel(e.deltaY, stickBottom.current)) {
        disengage();
      }
    };
    const onTouchStart = (e: TouchEvent) => {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      if (y == null || touchStartYRef.current == null) return;
      if (y - touchStartYRef.current > 4) disengage();
      touchStartYRef.current = y;
    };
    const onScroll = () => {
      const next = nextStickOnScroll(
        stickBottom.current,
        { scrollHeight: el.scrollHeight, scrollTop: el.scrollTop, clientHeight: el.clientHeight },
        lastScrollTopRef.current,
      );
      lastScrollTopRef.current = next.scrollTop;
      stickBottom.current = next.stick;
      if (!next.stick) stopScrollLoop();
      syncScrollBottomFlag(el);
    };

    const ro = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          bottomPadRef.current = Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;
          follow(false);
        });
    ro?.observe(el);

    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro?.disconnect();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("scroll", onScroll);
    };
  }, [follow, messagesRef, stickBottom, stopScrollLoop, syncScrollBottomFlag]);

  useEffect(() => {
    const el = messagesRef.current;
    const prevCount = prevMsgCountRef.current;
    const firstId = msgs[0]?.id ?? null;
    const threadSwitched = prevFirstIdRef.current !== firstId;
    prevMsgCountRef.current = msgs.length;
    prevFirstIdRef.current = firstId;

    if (msgs.length === 0) {
      stickBottom.current = true;
      setShowScrollBottom(false);
      stopScrollLoop();
      return;
    }

    const appendedUser =
      msgs.length > prevCount && msgs.slice(prevCount).some((m) => m.role === "user");
    if (holdPosition) {
      stickBottom.current = false;
    } else if (threadSwitched || appendedUser) {
      stickBottom.current = true;
      setShowScrollBottom(false);
    }

    const isInitialLoad = prevCount === 0 || threadSwitched;
    if (stickBottom.current) {
      follow(isInitialLoad && !msgs[msgs.length - 1]?.streaming);
    } else if (el) {
      syncScrollBottomFlag(el);
    }
  }, [msgs, messagesRef, stickBottom, follow, stopScrollLoop, syncScrollBottomFlag, holdPosition]);

  useEffect(() => () => stopScrollLoop(), [stopScrollLoop]);

  return { showScrollBottom, scrollToBottom };
}
