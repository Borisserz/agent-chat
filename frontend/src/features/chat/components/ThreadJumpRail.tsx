/** Quiet left-edge scrubbable rail for jumping between user prompts in long chats. */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { ChatMsg } from "../../../types/chat";
import {
  extractUserTurns,
  MIN_RAIL_STAGE_WIDTH,
  MIN_RAIL_TURNS,
  type ThreadTurn,
} from "../lib/threadJump";

type Props = {
  msgs: ChatMsg[];
  messagesRef: RefObject<HTMLDivElement | null>;
  onJump?: (messageId: string) => void;
};

type TipState = {
  turn: ThreadTurn;
  index: number;
  top: number;
};

type ScrubSession = {
  pointerId: number;
  startY: number;
  dragging: boolean;
  lastIndex: number;
};

const SCRUB_DRAG_THRESHOLD_PX = 3;

function findNearestIndex(centers: number[], clientY: number): number {
  if (centers.length === 0) return -1;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < centers.length; i += 1) {
    const dist = Math.abs(centers[i] - clientY);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function clampTipTop(rawTop: number, railHeight: number): number {
  if (railHeight <= 36) return Math.round(rawTop);
  return Math.round(Math.min(railHeight - 18, Math.max(18, rawTop)));
}

export const ThreadJumpRail = memo(function ThreadJumpRail({ msgs, messagesRef, onJump }: Props) {
  const turns = useMemo(() => extractUserTurns(msgs), [msgs]);
  const railRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const scrubRef = useRef<ScrubSession | null>(null);
  const scrubRafRef = useRef<number | null>(null);
  const pendingClientYRef = useRef<number>(0);
  const suppressClickRef = useRef(false);
  const tipWasOpenRef = useRef(false);
  const tipSnapRafRef = useRef<number | null>(null);
  const lastTipRef = useRef<TipState | null>(null);

  const [wideEnough, setWideEnough] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<TipState | null>(null);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [tipSnap, setTipSnap] = useState(false);

  const visible = turns.length >= MIN_RAIL_TURNS && wideEnough && overflowing;
  const firstTurnId = turns[0]?.id ?? null;
  const lastTurnId = turns[turns.length - 1]?.id ?? null;
  const isScrubbing = scrubIndex !== null;

  if (hovered) lastTipRef.current = hovered;
  const displayTip = hovered ?? lastTipRef.current;

  useEffect(() => {
    const wasOpen = tipWasOpenRef.current;
    const isOpen = hovered !== null;
    tipWasOpenRef.current = isOpen;

    if (tipSnapRafRef.current !== null) {
      window.cancelAnimationFrame(tipSnapRafRef.current);
      tipSnapRafRef.current = null;
    }

    if (isOpen && !wasOpen) {
      setTipSnap(true);
      tipSnapRafRef.current = window.requestAnimationFrame(() => {
        tipSnapRafRef.current = null;
        setTipSnap(false);
      });
    } else if (!isOpen) {
      setTipSnap(false);
    }
  }, [hovered]);

  useEffect(
    () => () => {
      if (scrubRafRef.current !== null) {
        window.cancelAnimationFrame(scrubRafRef.current);
        scrubRafRef.current = null;
      }
      if (tipSnapRafRef.current !== null) {
        window.cancelAnimationFrame(tipSnapRafRef.current);
        tipSnapRafRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (turns.length < MIN_RAIL_TURNS) {
      setWideEnough(false);
      setOverflowing(false);
      return;
    }
    const scroller = messagesRef.current;
    if (!scroller) return;

    const updateMetrics = () => {
      setWideEnough(scroller.clientWidth >= MIN_RAIL_STAGE_WIDTH);
      setOverflowing(scroller.scrollHeight - scroller.clientHeight > 24);
    };
    updateMetrics();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateMetrics, { passive: true });
      return () => window.removeEventListener("resize", updateMetrics);
    }

    const observer = new ResizeObserver(updateMetrics);
    observer.observe(scroller);
    for (const child of scroller.children) observer.observe(child);
    return () => observer.disconnect();
  }, [messagesRef, turns]);

  // Keep activeId valid when switching threads or appending new turns.
  useEffect(() => {
    if (turns.length === 0) {
      setActiveId(null);
      return;
    }
    setActiveId((prev) =>
      prev && turns.some((turn) => turn.id === prev) ? prev : lastTurnId,
    );
  }, [turns, lastTurnId]);

  useEffect(() => {
    if (!visible) {
      setHovered(null);
      setScrubIndex(null);
      scrubRef.current = null;
      return;
    }
    const scroller = messagesRef.current;
    if (!scroller) return;

    const syncEdgeActive = () => {
      if (scrubRef.current?.dragging) return;
      const { scrollTop, scrollHeight, clientHeight } = scroller;
      if (scrollTop <= 24 && firstTurnId) {
        setActiveId(firstTurnId);
      } else if (scrollHeight - scrollTop - clientHeight <= 32 && lastTurnId) {
        setActiveId(lastTurnId);
      }
    };

    const userIds = new Set(turns.map((turn) => turn.id));
    const intersecting = new Map<string, number>();
    let observer: IntersectionObserver | null = null;

    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          if (scrubRef.current?.dragging) return;
          for (const entry of entries) {
            const id = (entry.target as HTMLElement).dataset.msgId;
            if (!id || !userIds.has(id)) continue;
            if (entry.isIntersecting) {
              intersecting.set(id, entry.boundingClientRect.top);
            } else {
              intersecting.delete(id);
            }
          }
          if (intersecting.size > 0) {
            let bestId: string | null = null;
            let bestTop = Infinity;
            for (const [id, top] of intersecting) {
              if (top < bestTop) {
                bestTop = top;
                bestId = id;
              }
            }
            if (bestId) setActiveId(bestId);
          }
        },
        {
          root: scroller,
          rootMargin: "-12% 0px -68% 0px",
          threshold: 0,
        },
      );

      for (const turn of turns) {
        const node = scroller.querySelector(
          `[data-msg-row][data-msg-id="${CSS.escape(turn.id)}"]`,
        );
        if (node) observer.observe(node);
      }
    }

    scroller.addEventListener("scroll", syncEdgeActive, { passive: true });
    return () => {
      observer?.disconnect();
      scroller.removeEventListener("scroll", syncEdgeActive);
    };
  }, [visible, turns, firstTurnId, lastTurnId, messagesRef]);

  const showTip = useCallback((turn: ThreadTurn, index: number, target: HTMLElement) => {
    const rail = railRef.current;
    if (!rail) return;
    const railRect = rail.getBoundingClientRect();
    const btnRect = target.getBoundingClientRect();
    setHovered({
      turn,
      index,
      top: clampTipTop(btnRect.top - railRect.top + btnRect.height / 2, railRect.height),
    });
  }, []);

  const hideTip = useCallback(() => {
    if (scrubRef.current?.dragging) return;
    setHovered(null);
  }, []);

  const scrollToTurnElement = useCallback(
    (turn: ThreadTurn, behavior: ScrollBehavior) => {
      const scroller = messagesRef.current;
      if (!scroller) return;
      const node = scroller.querySelector(
        `[data-msg-row][data-msg-id="${CSS.escape(turn.id)}"]`,
      );
      if (!(node instanceof HTMLElement)) return;
      const nextTop =
        scroller.scrollTop +
        (node.getBoundingClientRect().top - scroller.getBoundingClientRect().top) -
        16;
      scroller.scrollTo({
        top: Math.max(0, nextTop),
        behavior,
      });
    },
    [messagesRef],
  );

  const jumpToTurn = useCallback(
    (turn: ThreadTurn) => {
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      setActiveId(turn.id);
      onJump?.(turn.id);
      scrollToTurnElement(turn, reduced ? "auto" : "smooth");
    },
    [onJump, scrollToTurnElement],
  );

  const resolveIndexFromClientY = useCallback(
    (clientY: number): { index: number; top: number } => {
      const rail = railRef.current;
      const centers: number[] = [];
      for (const turn of turns) {
        const el = btnRefs.current.get(turn.id);
        if (!el) return { index: -1, top: 0 };
        const rect = el.getBoundingClientRect();
        centers.push(rect.top + rect.height / 2);
      }
      const index = findNearestIndex(centers, clientY);
      if (index < 0 || !rail) return { index: -1, top: 0 };
      const railRect = rail.getBoundingClientRect();
      return {
        index,
        top: clampTipTop(centers[index] - railRect.top, railRect.height),
      };
    },
    [turns],
  );

  const applyScrubFrame = useCallback(() => {
    scrubRafRef.current = null;
    const session = scrubRef.current;
    if (!session) return;
    const { index, top } = resolveIndexFromClientY(pendingClientYRef.current);
    if (index < 0) return;
    const turn = turns[index];
    if (!turn) return;
    setHovered({ turn, index, top });
    setScrubIndex(index);
    if (session.lastIndex !== index) {
      session.lastIndex = index;
      setActiveId(turn.id);
      scrollToTurnElement(turn, "auto");
    }
  }, [resolveIndexFromClientY, scrollToTurnElement, turns]);

  const handleListPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const list = listRef.current;
      if (!list) return;
      const { index, top } = resolveIndexFromClientY(event.clientY);
      if (index < 0) return;
      const turn = turns[index];
      if (!turn) return;
      list.setPointerCapture?.(event.pointerId);
      scrubRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        dragging: false,
        lastIndex: index,
      };
      pendingClientYRef.current = event.clientY;
      setHovered({ turn, index, top });
    },
    [resolveIndexFromClientY, turns],
  );

  const handleListPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const session = scrubRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      pendingClientYRef.current = event.clientY;
      if (!session.dragging) {
        if (Math.abs(event.clientY - session.startY) < SCRUB_DRAG_THRESHOLD_PX) return;
        session.dragging = true;
      }
      if (scrubRafRef.current === null) {
        scrubRafRef.current = window.requestAnimationFrame(applyScrubFrame);
      }
    },
    [applyScrubFrame],
  );

  const finishScrub = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const session = scrubRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      scrubRef.current = null;
      if (scrubRafRef.current !== null) {
        window.cancelAnimationFrame(scrubRafRef.current);
        scrubRafRef.current = null;
      }
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignore if capture was already released by the browser.
      }
      setScrubIndex(null);

      if (cancelled) {
        setHovered(null);
        return;
      }

      const { index } = resolveIndexFromClientY(event.clientY);
      const turn = index >= 0 ? turns[index] : turns[session.lastIndex];
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);

      if (turn) {
        if (session.dragging) {
          setActiveId(turn.id);
          onJump?.(turn.id);
        } else {
          jumpToTurn(turn);
        }
      }
      setHovered(null);
    },
    [jumpToTurn, onJump, resolveIndexFromClientY, turns],
  );

  if (!visible) return null;

  const activeIndex = turns.findIndex((turn) => turn.id === activeId);
  const focusIndex = scrubIndex ?? hovered?.index ?? activeIndex;

  return (
    <nav
      ref={railRef}
      className="thread-jump-rail"
      aria-label="Навигация по вашим сообщениям"
    >
      <div
        ref={listRef}
        className={`thread-jump-list${isScrubbing ? " is-scrubbing" : ""}`}
        onScroll={hideTip}
        onPointerDown={handleListPointerDown}
        onPointerMove={handleListPointerMove}
        onPointerUp={(e) => finishScrub(e, false)}
        onPointerCancel={(e) => finishScrub(e, true)}
      >
        {turns.map((turn, idx) => {
          const isActive = turn.id === activeId;
          const dist = focusIndex >= 0 ? Math.abs(idx - focusIndex) : 99;
          const nearClass =
            dist === 0 && (isScrubbing || hovered?.index === idx)
              ? " is-focused"
              : dist === 1
                ? " is-near-1"
                : dist === 2
                  ? " is-near-2"
                  : "";
          return (
            <button
              key={turn.id}
              ref={(node) => {
                if (node) btnRefs.current.set(turn.id, node);
                else btnRefs.current.delete(turn.id);
              }}
              type="button"
              className={`thread-jump-btn${isActive ? " is-active" : ""}${nearClass}`}
              aria-label={`Перейти к запросу: ${turn.snippet}`}
              aria-current={isActive ? "location" : undefined}
              onClick={() => {
                if (suppressClickRef.current) return;
                setHovered(null);
                jumpToTurn(turn);
              }}
              onMouseEnter={(e) => {
                if (!scrubRef.current?.dragging) showTip(turn, idx, e.currentTarget);
              }}
              onMouseLeave={hideTip}
              onFocus={(e) => showTip(turn, idx, e.currentTarget)}
              onBlur={hideTip}
            >
              <span className="thread-jump-dot" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {displayTip ? (
        <div
          className={`thread-jump-tip${hovered ? " is-open" : ""}${isScrubbing ? " is-scrubbing" : ""}${tipSnap ? " is-snap" : ""}`}
          style={{ "--tip-y": `${displayTip.top}px` } as CSSProperties}
          aria-hidden="true"
        >
          <span className="thread-jump-tip-idx">{displayTip.turn.index}</span>
          <span className="thread-jump-tip-text">{displayTip.turn.snippet}</span>
        </div>
      ) : null}
    </nav>
  );
});
