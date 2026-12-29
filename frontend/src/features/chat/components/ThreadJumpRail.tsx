/** Quiet left-edge dot rail for jumping between user prompts in long chats. */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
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

type HoveredTurn = {
  turn: ThreadTurn;
  top: number;
};

export const ThreadJumpRail = memo(function ThreadJumpRail({ msgs, messagesRef, onJump }: Props) {
  const turns = useMemo(() => extractUserTurns(msgs), [msgs]);
  const railRef = useRef<HTMLElement>(null);
  const [wideEnough, setWideEnough] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<HoveredTurn | null>(null);

  const visible = turns.length >= MIN_RAIL_TURNS && wideEnough && overflowing;
  const firstTurnId = turns[0]?.id ?? null;
  const lastTurnId = turns[turns.length - 1]?.id ?? null;

  useEffect(() => {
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
      return;
    }
    const scroller = messagesRef.current;
    if (!scroller) return;

    const syncEdgeActive = () => {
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

  const showTip = useCallback((turn: ThreadTurn, target: HTMLElement) => {
    const rail = railRef.current;
    if (!rail) return;
    const railRect = rail.getBoundingClientRect();
    const btnRect = target.getBoundingClientRect();
    setHovered({
      turn,
      top: btnRect.top - railRect.top + btnRect.height / 2,
    });
  }, []);

  const hideTip = useCallback(() => {
    setHovered(null);
  }, []);

  const jumpToTurn = useCallback(
    (turn: ThreadTurn) => {
      const scroller = messagesRef.current;
      if (!scroller) return;
      const node = scroller.querySelector(
        `[data-msg-row][data-msg-id="${CSS.escape(turn.id)}"]`,
      );
      if (!(node instanceof HTMLElement)) return;
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const nextTop =
        scroller.scrollTop +
        (node.getBoundingClientRect().top - scroller.getBoundingClientRect().top) -
        16;
      setActiveId(turn.id);
      onJump?.(turn.id);
      scroller.scrollTo({
        top: Math.max(0, nextTop),
        behavior: reduced ? "auto" : "smooth",
      });
    },
    [messagesRef, onJump],
  );

  if (!visible) return null;

  return (
    <nav
      ref={railRef}
      className="thread-jump-rail"
      aria-label="Навигация по вашим сообщениям"
    >
      <div className="thread-jump-list" onScroll={hideTip}>
        {turns.map((turn) => {
          const isActive = turn.id === activeId;
          return (
            <button
              key={turn.id}
              type="button"
              className={`thread-jump-btn${isActive ? " is-active" : ""}`}
              aria-label={`Перейти к запросу: ${turn.snippet}`}
              aria-current={isActive ? "location" : undefined}
              onClick={() => {
                hideTip();
                jumpToTurn(turn);
              }}
              onMouseEnter={(e) => showTip(turn, e.currentTarget)}
              onMouseLeave={hideTip}
              onFocus={(e) => showTip(turn, e.currentTarget)}
              onBlur={hideTip}
            >
              <span className="thread-jump-dot" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {hovered ? (
        <div
          className="thread-jump-tip"
          style={{ top: `${hovered.top}px` }}
          aria-hidden="true"
        >
          <span className="thread-jump-tip-text">{hovered.turn.snippet}</span>
        </div>
      ) : null}
    </nav>
  );
});
