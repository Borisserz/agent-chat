/** Interactive machined hardware pull-cord that toggles Light/Dark theme with radial wipe. */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import {
  getResolvedTheme,
  saveThemePreference,
  subscribeTheme,
  type ThemeTransitionOrigin,
} from "../../core/theme";
import {
  CORD_BEAD_COUNT,
  CORD_CLICK_THRESHOLD_PX,
  createCordState,
  kickCordClick,
  moveCordDrag,
  nudgeCordHover,
  releaseCordDrag,
  sampleCordGeometry,
  startCordDrag,
  stepCordState,
  type CordPlacement,
  type CordState,
} from "./cordPhysics";
import "../../styles/theme-cord.css";

export type ThemePullCordProps = {
  placement?: CordPlacement;
};

const SVG_WIDTH = 116;
const SVG_HEIGHT = 196;
const ANCHOR_X = SVG_WIDTH / 2;

const BEAD_INDICES = Array.from({ length: CORD_BEAD_COUNT }, (_, i) => i);

type DragSession = {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  dragged: boolean;
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
  );
}

export function ThemePullCord({ placement = "chat" }: ThemePullCordProps): ReactElement {
  const uid = useId().replace(/:/g, "");
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    typeof document !== "undefined" ? getResolvedTheme() : "dark",
  );
  const [dragging, setDragging] = useState(false);
  const [armed, setArmed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [rippleKey, setRippleKey] = useState(0);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const wireRef = useRef<SVGPathElement | null>(null);
  const beadRefs = useRef<Array<SVGCircleElement | null>>([]);
  const finialRef = useRef<SVGGElement | null>(null);
  const hitRef = useRef<SVGRectElement | null>(null);

  const stateRef = useRef<CordState>(createCordState(placement, ANCHOR_X));
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const lastHoverRef = useRef<{ x: number; t: number } | null>(null);
  const reducedRef = useRef<boolean>(prefersReducedMotion());

  useEffect(() => {
    setResolvedTheme(getResolvedTheme());
    return subscribeTheme(() => {
      setResolvedTheme(getResolvedTheme());
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reducedRef.current = media.matches;
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const drawCord = useCallback(() => {
    const state = stateRef.current;
    const geo = sampleCordGeometry(state);
    wireRef.current?.setAttribute("d", geo.path);
    for (let i = 0; i < geo.beads.length; i += 1) {
      const bead = beadRefs.current[i];
      const pt = geo.beads[i];
      if (!bead || !pt) continue;
      bead.setAttribute("cx", String(pt.x));
      bead.setAttribute("cy", String(pt.y));
    }
    finialRef.current?.setAttribute(
      "transform",
      `translate(${geo.tipX.toFixed(2)} ${geo.tipY.toFixed(2)}) rotate(${geo.pendantDeg.toFixed(2)})`,
    );
    hitRef.current?.setAttribute(
      "transform",
      `translate(${(geo.tipX - 18).toFixed(2)} ${(geo.tipY - 12).toFixed(2)})`,
    );
  }, []);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastFrameRef.current = null;
  }, []);

  const startLoop = useCallback(() => {
    if (rafRef.current !== null || reducedRef.current) {
      drawCord();
      return;
    }
    const tick = (now: number) => {
      const prev = lastFrameRef.current ?? now;
      lastFrameRef.current = now;
      const dt = Math.min(0.032, Math.max(0.001, (now - prev) / 1000));
      const { settled } = stepCordState(stateRef.current, dt);
      drawCord();
      if (settled) {
        stopLoop();
        return;
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };
    rafRef.current = window.requestAnimationFrame(tick);
  }, [drawCord, stopLoop]);

  // Reset cord rest length if placement ever changes, and clean up rAF on unmount.
  useLayoutEffect(() => {
    stateRef.current = createCordState(placement, ANCHOR_X);
    drawCord();
    return () => {
      stopLoop();
    };
  }, [placement, drawCord, stopLoop]);

  const getPendantViewportOrigin = useCallback((): ThemeTransitionOrigin => {
    const svg = svgRef.current;
    if (!svg) {
      return { x: window.innerWidth - 36, y: 36 };
    }
    const rect = svg.getBoundingClientRect();
    const state = stateRef.current;
    return {
      x: rect.left + state.tipX,
      y: rect.top + state.tipY + 11,
    };
  }, []);

  const toggleThemeAt = useCallback((origin: ThemeTransitionOrigin) => {
    const current = getResolvedTheme();
    const next = current === "dark" ? "light" : "dark";
    setResolvedTheme(next);
    if (!reducedRef.current) {
      setRippleKey((k) => k + 1);
    }
    saveThemePreference(next, origin);
  }, []);

  const toLocalPoint = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: ANCHOR_X, y: stateRef.current.restLength };
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<Element>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    event.preventDefault();
    event.stopPropagation();

    const target = event.currentTarget as HTMLElement | SVGElement;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }

    dragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      dragged: false,
    };
    setDragging(true);

    if (!reducedRef.current) {
      const local = toLocalPoint(event.clientX, event.clientY);
      startCordDrag(stateRef.current, local.x, local.y);
      setArmed(stateRef.current.armed);
      startLoop();
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<Element>) => {
    const session = dragRef.current;
    if (session && session.pointerId === event.pointerId) {
      const dist = Math.hypot(
        event.clientX - session.startClientX,
        event.clientY - session.startClientY,
      );
      if (dist >= CORD_CLICK_THRESHOLD_PX) {
        session.dragged = true;
      }
      if (reducedRef.current) {
        const pullY = event.clientY - session.startClientY;
        setArmed(pullY >= 22);
        return;
      }
      const local = toLocalPoint(event.clientX, event.clientY);
      moveCordDrag(stateRef.current, local.x, local.y);
      setArmed(stateRef.current.armed);
      startLoop();
      return;
    }

    // Subtle breeze sway on cursor brush when not dragging.
    if (reducedRef.current || event.pointerType !== "mouse") return;
    const now = performance.now();
    const prev = lastHoverRef.current;
    lastHoverRef.current = { x: event.clientX, t: now };
    if (!prev) return;
    const dtMs = Math.max(8, now - prev.t);
    const vx = ((event.clientX - prev.x) / dtMs) * 32;
    if (Math.abs(vx) >= 3) {
      nudgeCordHover(stateRef.current, vx);
      startLoop();
    }
  };

  const finishPointer = (event: ReactPointerEvent<Element>, cancelled: boolean) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;

    const target = event.currentTarget as HTMLElement | SVGElement;
    try {
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore synthetic events.
    }

    setDragging(false);

    if (reducedRef.current) {
      const shouldToggle = !cancelled && (!session.dragged || armed);
      setArmed(false);
      if (shouldToggle) {
        toggleThemeAt(getPendantViewportOrigin());
      }
      return;
    }

    if (cancelled) {
      releaseCordDrag(stateRef.current);
      setArmed(false);
      startLoop();
      return;
    }

    if (!session.dragged) {
      const origin = getPendantViewportOrigin();
      releaseCordDrag(stateRef.current);
      setArmed(false);
      kickCordClick(stateRef.current);
      startLoop();
      toggleThemeAt(origin);
      return;
    }

    const origin = getPendantViewportOrigin();
    const { triggered } = releaseCordDrag(stateRef.current);
    setArmed(false);
    startLoop();
    if (triggered) {
      toggleThemeAt(origin);
    }
  };

  const handleKeyboardClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    // Pointer interactions are handled cleanly in pointerdown/pointerup; detail === 0 is keyboard activation.
    if (event.detail !== 0) return;
    if (!reducedRef.current) {
      kickCordClick(stateRef.current);
      startLoop();
    }
    toggleThemeAt(getPendantViewportOrigin());
  };

  const isDark = resolvedTheme === "dark";
  const nextThemeLabel = isDark ? "светлой" : "тёмной";
  const ariaLabel = isDark
    ? "Переключить на светлую тему (потяните шнурок вниз или нажмите)"
    : "Переключить на тёмную тему (потяните шнурок вниз или нажмите)";
  const tipText = armed ? "Отпусти" : `Потяни для ${nextThemeLabel} темы`;

  const bodyGradId = isDark ? `tc-body-d-${uid}` : `tc-body-l-${uid}`;
  const beadGradId = isDark ? `tc-bead-d-${uid}` : `tc-bead-l-${uid}`;
  const restGeo = sampleCordGeometry(stateRef.current);

  const anchorClass = [
    "theme-cord-anchor",
    placement === "auth" ? "is-auth" : "is-chat",
    dragging ? "is-dragging" : "",
    armed ? "is-armed" : "",
    hovered ? "is-hover" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const inner = (
    <div
      className={anchorClass}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        lastHoverRef.current = null;
      }}
    >
      <button
        type="button"
        className="theme-cord-trigger"
        aria-label={ariaLabel}
        aria-pressed={!isDark}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onClick={handleKeyboardClick}
      />
      <span className="theme-cord-tip" aria-hidden="true">
        {tipText}
      </span>

      <svg
        ref={svgRef}
        className="theme-cord-svg"
        width={SVG_WIDTH}
        height={SVG_HEIGHT}
        viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`tc-body-d-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#1e2432" />
            <stop offset="38%" stopColor="#3c465c" />
            <stop offset="72%" stopColor="#262d3d" />
            <stop offset="100%" stopColor="#141822" />
          </linearGradient>
          <linearGradient id={`tc-body-l-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#c9d1df" />
            <stop offset="35%" stopColor="#f8fafd" />
            <stop offset="70%" stopColor="#d2d9e6" />
            <stop offset="100%" stopColor="#9aa5b8" />
          </linearGradient>
          <radialGradient id={`tc-bead-d-${uid}`} cx="35%" cy="30%" r="65%">
            <stop offset="0%" stopColor="#9aa6bf" />
            <stop offset="55%" stopColor="#3c4559" />
            <stop offset="100%" stopColor="#171b24" />
          </radialGradient>
          <radialGradient id={`tc-bead-l-${uid}`} cx="35%" cy="30%" r="65%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="55%" stopColor="#b9c3d4" />
            <stop offset="100%" stopColor="#6c778b" />
          </radialGradient>
        </defs>

        {/* Flush top escutcheon cap */}
        <rect className="theme-cord-cap" x={ANCHOR_X - 7} y={-2} width="14" height="5" rx="2.5" />

        {/* Flexible wire */}
        <path ref={wireRef} className="theme-cord-wire" d={restGeo.path} />

        {/* Metallic chain beads */}
        {BEAD_INDICES.map((i) => {
          const pt = restGeo.beads[i];
          return (
            <circle
              key={i}
              ref={(el) => {
                beadRefs.current[i] = el;
              }}
              className="theme-cord-bead"
              cx={pt?.x ?? ANCHOR_X}
              cy={pt?.y ?? 0}
              r="1.9"
              style={{ fill: `url(#${beadGradId})` }}
            />
          );
        })}

        {/* Weighted finial pendant */}
        <g
          ref={finialRef}
          transform={`translate(${restGeo.tipX} ${restGeo.tipY}) rotate(${restGeo.pendantDeg})`}
        >
          {/* Focus ring (visible only on keyboard :focus-visible) */}
          <rect
            className="theme-cord-focus-ring"
            x="-9.5"
            y="-2.5"
            width="19"
            height="27"
            rx="9.5"
          />
          {/* Armed detent ring */}
          <rect
            className="theme-cord-armed-ring"
            x="-8.5"
            y="-1.5"
            width="17"
            height="25"
            rx="8.5"
          />
          {/* Snap ripple ring fired when theme toggles */}
          {rippleKey > 0 ? (
            <circle
              key={rippleKey}
              className="theme-cord-ripple is-pulsing"
              cx="0"
              cy="11"
              r="10"
            />
          ) : null}

          {/* Small neck ferrule */}
          <rect
            x="-2.6"
            y="-1.2"
            width="5.2"
            height="3.2"
            rx="1.2"
            className="theme-cord-cap"
          />
          {/* Main machined pill body */}
          <rect
            className="theme-cord-finial"
            x="-6.4"
            y="1.2"
            width="12.8"
            height="20.4"
            rx="6.4"
            style={{ fill: `url(#${bodyGradId})` }}
          />
          {/* Subtle knurling grooves for tactile grip */}
          <line className="theme-cord-groove" x1="-3.6" y1="6.4" x2="3.6" y2="6.4" />
          <line className="theme-cord-groove-hi" x1="-3.6" y1="7.2" x2="3.6" y2="7.2" />
          <line className="theme-cord-groove" x1="-3.6" y1="16.4" x2="3.6" y2="16.4" />
          <line className="theme-cord-groove-hi" x1="-3.6" y1="17.2" x2="3.6" y2="17.2" />

          {/* Recessed indicator jewel */}
          <circle className="theme-cord-jewel-halo" cx="0" cy="11.4" r="4.3" />
          <circle className="theme-cord-jewel" cx="0" cy="11.4" r="2.2" />
        </g>

        {/* Wide invisible hit target tracking the pendant (makes grabbing effortless) */}
        <rect
          ref={hitRef}
          className="theme-cord-hit"
          transform={`translate(${restGeo.tipX - 18} ${restGeo.tipY - 12})`}
          width="36"
          height="46"
          rx="18"
          fill="transparent"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishPointer(e, false)}
          onPointerCancel={(e) => finishPointer(e, true)}
        />
      </svg>
    </div>
  );

  if (placement === "auth") {
    return inner;
  }

  return <div className="theme-cord-slot">{inner}</div>;
}
