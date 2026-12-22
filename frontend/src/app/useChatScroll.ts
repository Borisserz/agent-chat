/** Stick-to-bottom chat scrolling with smooth non-blocking stream follow and table pinning. */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import type { ChatMsg } from "../domain/chat";
import {
  computeScrollGap,
  nextStickOnScroll,
  nextStickOnWheel,
  scrollTopAfterMessageGrowth,
  stepSmoothScroll,
} from "../domain/chatScroll";

type Deps = {
  msgs: ChatMsg[];
  messagesRef: RefObject<HTMLDivElement | null>;
  stickBottom: MutableRefObject<boolean>;
};

function lastMessageTableHeader(el: HTMLElement): HTMLElement | null {
  const messages = el.querySelectorAll(":scope > .msg");
  const last = messages[messages.length - 1];
  const header = last?.querySelector("thead");
  return header instanceof HTMLElement ? header : null;
}

export function useChatScroll({ msgs, messagesRef, stickBottom }: Deps) {
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const rafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const ignoreScrollUntilRef = useRef(0);
  const prevMsgCountRef = useRef(msgs.length);
  const touchStartYRef = useRef<number | null>(null);

  const stopScrollLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const syncScrollBottomFlag = useCallback(
    (el: HTMLDivElement) => {
      const show = !stickBottom.current && computeScrollGap(el) > 160 && msgs.length > 0;
      setShowScrollBottom((prev) => (prev === show ? prev : show));
    },
    [msgs.length, stickBottom],
  );

  const setScrollTopProgrammatically = useCallback(
    (el: HTMLDivElement, targetTop: number) => {
      programmaticScrollRef.current = true;
      ignoreScrollUntilRef.current = performance.now() + 48;
      el.scrollTop = targetTop;
      lastScrollTopRef.current = el.scrollTop;
      programmaticScrollRef.current = false;
    },
    [],
  );

  const pinToBottom = useCallback(() => {
    const el = messagesRef.current;
    if (!el || !stickBottom.current) return;
    const header = lastMessageTableHeader(el);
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
      if (programmaticScrollRef.current || performance.now() < ignoreScrollUntilRef.current) {
        lastScrollTopRef.current = el.scrollTop;
        return;
      }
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
    const ro = new ResizeObserver(pinToBottom);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    const mo = new MutationObserver(() => {
      for (const child of el.children) ro.observe(child);
      pinToBottom();
    });
    mo.observe(el, { childList: true });
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [messagesRef, pinToBottom]);

  useEffect(() => {
    const el = messagesRef.current;
    const prevCount = prevMsgCountRef.current;
    prevMsgCountRef.current = msgs.length;
    if (msgs.length === 0) {
      stickBottom.current = true;
      setShowScrollBottom(false);
      stopScrollLoop();
      return;
    }
    if (msgs.length > prevCount && msgs.slice(prevCount).some((m) => m.role === "user")) {
      stickBottom.current = true;
      setShowScrollBottom(false);
    }
    if (stickBottom.current && el && lastMessageTableHeader(el)) {
      pinToBottom();
    } else if (stickBottom.current) {
      startSmoothFollow(true);
    } else if (el) {
      syncScrollBottomFlag(el);
    }
  }, [msgs, messagesRef, stickBottom, pinToBottom, startSmoothFollow, stopScrollLoop, syncScrollBottomFlag]);

  useEffect(() => () => stopScrollLoop(), [stopScrollLoop]);

  return { showScrollBottom, scrollToBottom };
}
