/** Minimal WAAPI vertical FLIP animation (0 KB) for EmptyState -> bottom Dock composer move. */

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export function useFlipVertical(
  ref: RefObject<HTMLElement | null>,
  isStartStage: boolean,
  duration = 220,
) {
  const prevTopRef = useRef<number | null>(null);
  const prevStageRef = useRef(isStartStage);
  const animRef = useRef<Animation | null>(null);

  useEffect(() => {
    const syncTop = () => {
      if (ref.current && !animRef.current) {
        prevTopRef.current = ref.current.getBoundingClientRect().top;
      }
    };
    window.addEventListener("resize", syncTop, { passive: true });
    return () => window.removeEventListener("resize", syncTop);
  }, [ref]);

  useEffect(() => () => {
    animRef.current?.cancel();
    animRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const stageChanged = prevStageRef.current !== isStartStage;
    if (!stageChanged && animRef.current) return;

    let prevTop = prevTopRef.current;
    let wasAnimating = false;
    if (animRef.current) {
      prevTop = el.getBoundingClientRect().top;
      animRef.current.cancel();
      animRef.current = null;
      wasAnimating = true;
    }

    const nextTop = el.getBoundingClientRect().top;
    const leavingStart = prevStageRef.current && !isStartStage;

    prevTopRef.current = nextTop;
    prevStageRef.current = isStartStage;

    if ((!leavingStart && !(stageChanged && wasAnimating)) || prevTop === null) return;
    const deltaY = prevTop - nextTop;
    if (Math.abs(deltaY) < 4) return;

    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof el.animate !== "function") return;

    const anim = el.animate(
      [
        { transform: `translateY(${deltaY}px)` },
        { transform: "translateY(0)" },
      ],
      {
        duration,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      },
    );
    animRef.current = anim;
    anim.onfinish = () => {
      if (animRef.current === anim) animRef.current = null;
    };
    anim.oncancel = () => {
      if (animRef.current === anim) animRef.current = null;
    };
  }, [ref, isStartStage, duration]);
}
