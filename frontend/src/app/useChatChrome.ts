/** Document title, stick-to-bottom chat scroll, and composer autosize. */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import {
  computeScrollGap,
  nextStickOnScroll,
  nextStickOnWheel,
  scrollTopAfterMessageGrowth,
  stepSmoothScroll,
} from "../domain/chatScroll";
import type { ChatMsg } from "../domain/chatTypes";

type Deps = {
  chatTitle: string | null;
  msgs: ChatMsg[];
  chat: string;
  messagesRef: RefObject<HTMLDivElement | null>;
  bottomRef: RefObject<HTMLDivElement | null>;
  chatRef: RefObject<HTMLTextAreaElement | null>;
  stickBottom: MutableRefObject<boolean>;
};

function lastMessageTableHeader(el: HTMLElement): HTMLElement | null {
  const messages = el.querySelectorAll(":scope > .msg");
  const last = messages[messages.length - 1];
  const header = last?.querySelector("thead");
  return header instanceof HTMLElement ? header : null;
}

export function useChatChrome({
  chatTitle,
  msgs,
  chat,
  messagesRef,
  bottomRef,
  chatRef,
  stickBottom,
}: Deps) {
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const rafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const ignoreScrollUntilRef = useRef(0);
  const prevMsgCountRef = useRef(msgs.length);
  const touchStartYRef = useRef<number | null>(null);

  useEffect(() => {
    document.title = chatTitle ? `${chatTitle} · Agent Chat` : "Agent Chat";
  }, [chatTitle]);

  const stopScrollLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const syncScrollBottomFlag = useCallback(
    (el: HTMLDivElement) => {
      const gap = computeScrollGap(el);
      const show = !stickBottom.current && gap > 160 && msgs.length > 0;
      setShowScrollBottom((prev) => (prev === show ? prev : show));
    },
    [msgs.length, stickBottom],
  );

  const applyScrollTop = useCallback(
    (el: HTMLDivElement, targetTop: number) => {
      if (Math.abs(targetTop - el.scrollTop) <= 1) return;
      stopScrollLoop();
      programmaticScrollRef.current = true;
      ignoreScrollUntilRef.current = performance.now() + 48;
      el.scrollTop = targetTop;
      lastScrollTopRef.current = el.scrollTop;
      programmaticScrollRef.current = false;
    },
    [stopScrollLoop],
  );

  const pinToBottom = useCallback(() => {
    const el = messagesRef.current;
    if (!el || !stickBottom.current) return;
    const header = lastMessageTableHeader(el);
    const pad = Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;
    const headerTop = header
      ? header.getBoundingClientRect().top - el.getBoundingClientRect().top
      : null;
    applyScrollTop(
      el,
      scrollTopAfterMessageGrowth({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        bottomPad: pad,
        headerTopInView: headerTop,
      }),
    );
    if (header && computeScrollGap(el) > 64) {
      stickBottom.current = false;
      syncScrollBottomFlag(el);
    }
  }, [applyScrollTop, messagesRef, stickBottom, syncScrollBottomFlag]);

  const startSmoothFollow = useCallback(
    (instant = false) => {
      const el = messagesRef.current;
      if (!el) return;
      const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (
        instant ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ) {
        stopScrollLoop();
        programmaticScrollRef.current = true;
        ignoreScrollUntilRef.current = performance.now() + 48;
        el.scrollTop = targetTop;
        lastScrollTopRef.current = el.scrollTop;
        programmaticScrollRef.current = false;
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
          programmaticScrollRef.current = true;
          node.scrollTop = maxTop;
          lastScrollTopRef.current = node.scrollTop;
          programmaticScrollRef.current = false;
          syncScrollBottomFlag(node);
          return;
        }
        const nextTop = stepSmoothScroll(node.scrollTop, maxTop, dt);
        programmaticScrollRef.current = true;
        ignoreScrollUntilRef.current = performance.now() + 48;
        node.scrollTop = nextTop;
        lastScrollTopRef.current = node.scrollTop;
        programmaticScrollRef.current = false;
        if (Math.abs(maxTop - node.scrollTop) > 1 && stickBottom.current) {
          rafRef.current = window.requestAnimationFrame(step);
        } else {
          syncScrollBottomFlag(node);
        }
      };
      rafRef.current = window.requestAnimationFrame(step);
    },
    [messagesRef, stickBottom, stopScrollLoop, syncScrollBottomFlag],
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
      if (stickBottom.current) {
        stickBottom.current = false;
      }
      stopScrollLoop();
      syncScrollBottomFlag(el);
    };

    const onWheel = (e: WheelEvent) => {
      if (!nextStickOnWheel(e.deltaY, stickBottom.current)) {
        disengage();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    };

    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      if (y == null || touchStartYRef.current == null) return;
      if (y - touchStartYRef.current > 4) {
        disengage();
      }
      touchStartYRef.current = y;
    };

    const onScroll = () => {
      if (
        programmaticScrollRef.current ||
        performance.now() < ignoreScrollUntilRef.current
      ) {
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
    const ro = new ResizeObserver(() => {
      pinToBottom();
    });
    const watch = (node: Element) => ro.observe(node);
    watch(el);
    for (const child of el.children) watch(child);
    const mo = new MutationObserver(() => {
      for (const child of el.children) watch(child);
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
    if (msgs.length > prevCount) {
      const added = msgs.slice(prevCount);
      if (added.some((m) => m.role === "user")) {
        stickBottom.current = true;
        setShowScrollBottom(false);
      }
    }

    if (stickBottom.current && el && lastMessageTableHeader(el)) {
      pinToBottom();
    } else if (stickBottom.current) {
      startSmoothFollow(true);
    } else if (el) {
      syncScrollBottomFlag(el);
    }
    void bottomRef;
  }, [
    msgs,
    messagesRef,
    bottomRef,
    stickBottom,
    pinToBottom,
    startSmoothFollow,
    stopScrollLoop,
    syncScrollBottomFlag,
  ]);

  useEffect(() => () => stopScrollLoop(), [stopScrollLoop]);

  useEffect(() => {
    const el = chatRef.current;
    if (!el) return;
    el.style.height = "0px";
    const next = Math.min(el.scrollHeight, 136);
    el.style.height = next > 0 ? `${next}px` : "auto";
    el.closest(".composer")?.classList.toggle("is-multiline", next > 32);
  }, [chat, chatRef]);

  return { showScrollBottom, scrollToBottom };
}
