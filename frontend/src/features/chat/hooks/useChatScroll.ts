/** Stick-to-bottom chat scrolling with smooth non-blocking stream follow and active table pinning. */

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
};

/**
 * Only returns the active table's thead when the LAST rendered markdown block
 * inside the last message is a table. Once prose continues after a table,
 * auto-scroll smoothly resumes instead of freezing forever.
 */
function activeTrailingTableHeader(el: HTMLElement): HTMLElement | null {
  const messages = el.querySelectorAll(":scope > [data-msg-row]");
  const last = messages[messages.length - 1];
  if (!last) return null;
  const blocks = last.querySelectorAll(".msg-md-block");
  const lastBlock = blocks[blocks.length - 1];
  if (!lastBlock || !lastBlock.querySelector(".msg-table-wrap")) return null;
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
          {
            scrollHeight: node.scrollHeight,
            scrollTop: node.scrollTop,
            clientHeight: node.clientHeight,
          },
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

export function useChatScroll({ msgs, messagesRef, stickBottom }: Deps) {
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const rafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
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

  const setScrollTopProgrammatically = useCallback((el: HTMLDivElement, targetTop: number) => {
    el.scrollTop = targetTop;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const pinToBottom = useCallback(() => {
    const el = messagesRef.current;
    if (!el || !stickBottom.current) return;
    const header = activeTrailingTableHeader(el);
    const pad = Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;
    const headerTop = header
      ? header.getBoundingClientRect().top - el.getBoundingClientRect().top
      : null;
    const targetTop = scrollTopAfterMessageGrowth({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      bottomPad: pad,
      headerTopInView: headerTop,
    });
    if (Math.abs(targetTop - el.scrollTop) > 1) {
      stopScrollLoop();
      setScrollTopProgrammatically(el, targetTop);
    }
    if (header && computeScrollGap(el) > 64) {
      stickBottom.current = false;
      syncScrollBottomFlag(el);
    }
  }, [messagesRef, setScrollTopProgrammatically, stickBottom, stopScrollLoop, syncScrollBottomFlag]);

  const startSmoothFollow = useCallback(
    (instant = false) => {
      const el = messagesRef.current;
      if (!el) return;
      const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (instant || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        stopScrollLoop();
        setScrollTopProgrammatically(el, targetTop);
        syncScrollBottomFlag(el);
        return;
      }
      if (rafRef.current !== null) return;
      let prevTs = performance.now();
      const step = (ts: number) => {
        rafRef.current = null;
        const node = messagesRef.current;
        if (!node || !stickBottom.current) return;
        const dt = ts - prevTs;
        prevTs = ts;
        const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
        if (Math.abs(maxTop - node.scrollTop) <= 1) {
          setScrollTopProgrammatically(node, maxTop);
          syncScrollBottomFlag(node);
          return;
        }
        setScrollTopProgrammatically(node, stepSmoothScroll(node.scrollTop, maxTop, dt));
        if (Math.abs(maxTop - node.scrollTop) > 1 && stickBottom.current) {
          rafRef.current = window.requestAnimationFrame(step);
        } else {
          syncScrollBottomFlag(node);
        }
      };
      rafRef.current = window.requestAnimationFrame(step);
    },
    [messagesRef, setScrollTopProgrammatically, stickBottom, stopScrollLoop, syncScrollBottomFlag],
  );

  const scrollToBottom = useCallback(() => {
    stickBottom.current = true;
    setShowScrollBottom(false);
    startSmoothFollow(false);
  }, [stickBottom, startSmoothFollow]);

  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    lastScrollTopRef.current = el.scrollTop;

    const disengage = () => {
      stickBottom.current = false;
      stopScrollLoop();
      syncScrollBottomFlag(el);
    };

    const onWheel = (e: WheelEvent) => {
      if (hasNestedVerticalScroll(e.target, el, e.deltaY)) return;
      if (!nextStickOnWheel(e.deltaY, stickBottom.current)) disengage();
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
        {
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
          clientHeight: el.clientHeight,
        },
        lastScrollTopRef.current,
      );
      lastScrollTopRef.current = next.scrollTop;
      if (!next.stick) {
        stickBottom.current = false;
        stopScrollLoop();
      } else {
        stickBottom.current = true;
      }
      syncScrollBottomFlag(el);
    };

    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("scroll", onScroll);
    };
  }, [messagesRef, stickBottom, stopScrollLoop, syncScrollBottomFlag]);

  useEffect(() => {
    const el = messagesRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observed = new Set<Element>();

    const followGrowth = () => {
      if (!stickBottom.current) return;
      if (activeTrailingTableHeader(el)) {
        pinToBottom();
      } else {
        startSmoothFollow(false);
      }
    };

    const ro = new ResizeObserver(followGrowth);
    ro.observe(el);

    const syncChildren = () => {
      const current = new Set(Array.from(el.children));
      for (const node of observed) {
        if (!current.has(node)) {
          ro.unobserve(node);
          observed.delete(node);
        }
      }
      for (const node of current) {
        if (!observed.has(node)) {
          ro.observe(node);
          observed.add(node);
        }
      }
    };

    syncChildren();
    const mo = new MutationObserver(() => {
      syncChildren();
      followGrowth();
    });
    mo.observe(el, { childList: true });
    return () => {
      mo.disconnect();
      ro.disconnect();
      observed.clear();
    };
  }, [messagesRef, pinToBottom, startSmoothFollow, stickBottom]);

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
    if (threadSwitched || appendedUser) {
      stickBottom.current = true;
      setShowScrollBottom(false);
    }

    const lastMsg = msgs[msgs.length - 1];
    const isInitialLoad = prevCount === 0 || threadSwitched;

    if (stickBottom.current && el && activeTrailingTableHeader(el)) {
      pinToBottom();
    } else if (stickBottom.current) {
      startSmoothFollow(isInitialLoad && !lastMsg?.streaming);
    } else if (el) {
      syncScrollBottomFlag(el);
    }
  }, [msgs, messagesRef, stickBottom, pinToBottom, startSmoothFollow, stopScrollLoop, syncScrollBottomFlag]);

  useEffect(() => () => stopScrollLoop(), [stopScrollLoop]);

  return { showScrollBottom, scrollToBottom };
}
