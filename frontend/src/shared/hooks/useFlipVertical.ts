/** Minimal WAAPI vertical FLIP animation (0 KB) for EmptyState -> bottom Dock composer move. */

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export function useFlipVertical(
  ref: RefObject<HTMLElement | null>,
  isStartStage: boolean,
  duration = 220,
) {
  const prevTopRef = useRef<number | null>(null);
  const prevStageRef = useRef(isStartStage);

  useEffect(() => {
    const syncTop = () => {
      if (ref.current) {
        prevTopRef.current = ref.current.getBoundingClientRect().top;
      }
    };
    window.addEventListener("resize", syncTop, { passive: true });
    return () => window.removeEventListener("resize", syncTop);
  }, [ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const nextTop = el.getBoundingClientRect().top;
    const prevTop = prevTopRef.current;
    const leavingStart = prevStageRef.current && !isStartStage;

    prevTopRef.current = nextTop;
    prevStageRef.current = isStartStage;

    if (!leavingStart || prevTop === null) return;
    const deltaY = prevTop - nextTop;
    if (Math.abs(deltaY) < 4) return;

    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof el.animate !== "function") return;

    el.animate(
      [
        { transform: `translateY(${deltaY}px)` },
        { transform: "translateY(0)" },
      ],
      {
        duration,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      },
    );
  }, [ref, isStartStage, duration]);
}
