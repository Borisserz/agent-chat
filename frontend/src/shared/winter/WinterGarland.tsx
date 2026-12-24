/** Interactive Nordic fairy-light catenary garland with damped pendulum physics. */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import { dispatchSnowBurst } from "./snowEngine";
import { useWinter } from "./useWinter";

export type WinterGarlandProps = {
  streaming?: boolean;
  placement?: "chat" | "auth";
};

type BulbColorKey = "amber" | "cobalt" | "pearl" | "mint" | "cranberry";

type BulbSpec = {
  index: number;
  x: number;
  y: number;
  color: BulbColorKey;
  fill: string;
};

type BulbPhysics = {
  angle: number;
  velocity: number;
  glow: number;
  waveStart: number;
  waveDuration: number;
  lastSparkAt: number;
};

const BULB_PALETTE: ReadonlyArray<{ key: BulbColorKey; fill: string }> = [
  { key: "amber", fill: "#f6c478" },
  { key: "cobalt", fill: "#6b9bf5" },
  { key: "pearl", fill: "#e8f1ff" },
  { key: "mint", fill: "#6ee7b7" },
  { key: "cranberry", fill: "#f28482" },
];

const SPRING_K = 52;
const DAMPING = 4.2;
const MAX_ANGLE = 0.72;
const WAVE_STEP_MS = 58;
const WAVE_DURATION_MS = 520;
const SPARK_COOLDOWN_MS = 260;
const GLOW_DECAY_RATE = 3.2;

const TEARDROP_PATH =
  "M 0 0 C -3.8 2.2 -4.8 6.4 -3.8 9.6 C -2.8 12.2 -1.4 13.4 0 13.4 C 1.4 13.4 2.8 12.2 3.8 9.6 C 4.8 6.4 3.8 2.2 0 0 Z";

function computeBulbCount(width: number): number {
  return Math.max(9, Math.min(19, Math.round(width / 78)));
}

function quadPoint(
  t: number,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
): { x: number; y: number } {
  const mt = 1 - t;
  return {
    x: mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
    y: mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
  };
}

function buildGarlandLayout(width: number, height: number): {
  wirePath: string;
  braidPath: string;
  bulbs: BulbSpec[];
} {
  const safeW = Math.max(320, width);
  const startY = 2;
  const endY = 2;
  const sag = Math.min(18, Math.max(11, height * 0.4));
  // Control point at 2 * sag so midpoint t=0.5 dips cleanly to ~sag + 1.
  const controlY = startY + sag * 2;
  const wirePath = `M 0 ${startY} Q ${safeW / 2} ${controlY} ${safeW} ${endY}`;
  const braidPath = `M 0 ${startY + 1.4} Q ${safeW / 2} ${controlY - 1.4} ${safeW} ${endY + 1.4}`;

  const count = computeBulbCount(safeW);
  const bulbs: BulbSpec[] = [];
  const marginT = 0.045;
  const spanT = 1 - marginT * 2;

  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 0.5 : marginT + (spanT * i) / (count - 1);
    const pt = quadPoint(t, 0, startY, safeW / 2, controlY, safeW, endY);
    const paletteItem = BULB_PALETTE[i % BULB_PALETTE.length];
    bulbs.push({
      index: i,
      x: pt.x,
      y: pt.y,
      color: paletteItem.key,
      fill: paletteItem.fill,
    });
  }

  return { wirePath, braidPath, bulbs };
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function WinterGarland({
  streaming = false,
  placement = "chat",
}: WinterGarlandProps): ReactElement | null {
  const { winter, reducedMotion } = useWinter();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bulbGroupsRef = useRef<Array<SVGGElement | null>>([]);
  const halosRef = useRef<Array<SVGCircleElement | null>>([]);
  const physicsRef = useRef<BulbPhysics[]>([]);
  const rafRef = useRef<number>(0);
  const lastFrameRef = useRef<number>(0);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== "undefined" ? Math.max(360, window.innerWidth) : 1200,
    height: placement === "auth" ? 42 : 40,
  }));

  const enabled = winter.enabled && winter.garland;

  useEffect(() => {
    if (!enabled) return;
    const node = containerRef.current;
    if (!node) return;

    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0) {
        setSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: rect.width, height: rect.height || (placement === "auth" ? 42 : 40) },
        );
      }
    };

    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure, { passive: true });
      return () => window.removeEventListener("resize", measure);
    }

    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, placement]);

  const layout = useMemo(
    () => buildGarlandLayout(size.width, size.height),
    [size.width, size.height],
  );

  // Sync physics array length with bulb count while preserving active energy.
  useEffect(() => {
    const nextLen = layout.bulbs.length;
    const list = physicsRef.current;
    while (list.length < nextLen) {
      list.push({
        angle: 0,
        velocity: 0,
        glow: 0,
        waveStart: 0,
        waveDuration: 0,
        lastSparkAt: 0,
      });
    }
    if (list.length > nextLen) {
      list.length = nextLen;
    }
  }, [layout.bulbs.length]);

  const applyBulbVisual = (index: number, phys: BulbPhysics, now: number) => {
    const group = bulbGroupsRef.current[index];
    const halo = halosRef.current[index];
    if (!group) return;

    let waveGlow = 0;
    if (phys.waveDuration > 0 && now >= phys.waveStart) {
      const elapsed = now - phys.waveStart;
      if (elapsed <= phys.waveDuration) {
        waveGlow = Math.sin((elapsed / phys.waveDuration) * Math.PI);
      }
    }

    const totalGlow = clamp(Math.max(phys.glow, waveGlow), 0, 1);
    const deg = (phys.angle * 180) / Math.PI;
    group.setAttribute("transform", `rotate(${deg.toFixed(2)})`);
    group.classList.toggle("is-active", totalGlow > 0.14);

    if (halo) {
      const haloScale = 1 + totalGlow * 0.55;
      halo.setAttribute("r", (9.2 * haloScale).toFixed(2));
      halo.setAttribute("opacity", (0.32 + totalGlow * 0.58).toFixed(3));
    }
  };

  const stopLoop = () => {
    if (rafRef.current !== 0) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  };

  const startLoop = () => {
    if (reducedMotion || rafRef.current !== 0) return;
    lastFrameRef.current = performance.now();
    const step = (now: number) => {
      rafRef.current = 0;
      const dt = clamp((now - lastFrameRef.current) / 1000, 0, 0.032);
      lastFrameRef.current = now;

      let active = false;
      const list = physicsRef.current;
      const decay = Math.exp(-GLOW_DECAY_RATE * dt);

      for (let i = 0; i < list.length; i += 1) {
        const phys = list[i];
        const acc = -SPRING_K * phys.angle - DAMPING * phys.velocity;
        phys.velocity += acc * dt;
        phys.angle = clamp(phys.angle + phys.velocity * dt, -MAX_ANGLE, MAX_ANGLE);
        phys.glow *= decay;

        if (phys.waveDuration > 0 && now > phys.waveStart + phys.waveDuration) {
          phys.waveDuration = 0;
        }

        const wavePending = phys.waveDuration > 0 && now <= phys.waveStart + phys.waveDuration;
        if (
          Math.abs(phys.angle) >= 0.002 ||
          Math.abs(phys.velocity) >= 0.004 ||
          phys.glow >= 0.008 ||
          wavePending
        ) {
          active = true;
        } else {
          phys.angle = 0;
          phys.velocity = 0;
          phys.glow = 0;
        }

        applyBulbVisual(i, phys, now);
      }

      if (active && !document.hidden) {
        rafRef.current = window.requestAnimationFrame(step);
      }
    };

    rafRef.current = window.requestAnimationFrame(step);
  };

  useEffect(() => {
    return () => stopLoop();
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      stopLoop();
      const now = performance.now();
      for (let i = 0; i < physicsRef.current.length; i += 1) {
        const phys = physicsRef.current[i];
        phys.angle = 0;
        phys.velocity = 0;
        phys.glow = 0;
        phys.waveDuration = 0;
        applyBulbVisual(i, phys, now);
      }
    }
  }, [reducedMotion]);

  if (!enabled) return null;

  const kickBulb = (index: number, clientX: number, clientY: number, isClick: boolean) => {
    const phys = physicsRef.current[index];
    if (!phys) return;
    const now = performance.now();

    let dir = 1;
    if (lastPointerRef.current) {
      const dx = clientX - lastPointerRef.current.x;
      if (Math.abs(dx) > 0.5) dir = dx > 0 ? 1 : -1;
    } else if (index % 2 === 1) {
      dir = -1;
    }
    lastPointerRef.current = { x: clientX, y: clientY };

    if (isClick) {
      phys.velocity = clamp(phys.velocity + dir * 7.2, -11, 11);
      phys.glow = 1;
      for (let i = 0; i < physicsRef.current.length; i += 1) {
        const other = physicsRef.current[i];
        const dist = Math.abs(i - index);
        other.waveStart = now + dist * WAVE_STEP_MS;
        other.waveDuration = WAVE_DURATION_MS;
        if (i !== index) {
          const pushDir = i < index ? -1 : 1;
          other.velocity = clamp(other.velocity + pushDir * Math.max(0.8, 3.2 - dist * 0.35), -9, 9);
        }
      }
      if (!reducedMotion) {
        dispatchSnowBurst(clientX, clientY, 8, 120);
        startLoop();
      }
      return;
    }

    phys.velocity = clamp(phys.velocity + dir * 4.8, -9.5, 9.5);
    phys.glow = Math.max(phys.glow, 0.95);
    if (!reducedMotion) {
      if (now - phys.lastSparkAt >= SPARK_COOLDOWN_MS) {
        phys.lastSparkAt = now;
        dispatchSnowBurst(clientX, clientY, 4, 85);
      }
      startLoop();
    }
  };

  const handlePointerEnter = (index: number) => (event: PointerEvent<SVGGElement>) => {
    kickBulb(index, event.clientX, event.clientY, false);
  };

  const handlePointerMove = (index: number) => (event: PointerEvent<SVGGElement>) => {
    const prev = lastPointerRef.current;
    if (prev && Math.abs(event.clientX - prev.x) < 1.5) return;
    kickBulb(index, event.clientX, event.clientY, false);
  };

  const handleClick = (index: number) => (event: MouseEvent<SVGGElement>) => {
    event.stopPropagation();
    kickBulb(index, event.clientX, event.clientY, true);
  };

  // Avoid dragging non-existent inline animation; CSS drives streaming shimmer via --bulb-i.
  const handleKeyDown = (index: number) => (event: KeyboardEvent<SVGGElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    kickBulb(index, rect.left + rect.width / 2, rect.top + rect.height / 2, true);
  };

  const rootClassName = [
    "winter-garland",
    `winter-garland--${placement}`,
    streaming ? "is-streaming" : "",
    reducedMotion ? "is-reduced-motion" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={containerRef}
      className={rootClassName}
      style={{ pointerEvents: "none" }}
      aria-label="Новогодняя гирлянда"
    >
      <svg
        className="winter-garland-svg"
        width="100%"
        height="100%"
        viewBox={`0 0 ${size.width} ${size.height}`}
        preserveAspectRatio="xMidYMin meet"
        style={{ pointerEvents: "none", overflow: "visible" }}
      >
        <path
          className="winter-garland-wire"
          d={layout.wirePath}
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
        <path
          className="winter-garland-wire-braid"
          d={layout.braidPath}
          fill="none"
          vectorEffect="non-scaling-stroke"
        />

        {layout.bulbs.map((bulb) => {
          const bulbStyle = {
            ["--bulb-i" as string]: bulb.index,
            ["--bulb-color" as string]: bulb.fill,
          } as CSSProperties;

          return (
            <g
              key={bulb.index}
              className="winter-garland-bulb-anchor"
              transform={`translate(${bulb.x.toFixed(2)} ${bulb.y.toFixed(2)})`}
              style={bulbStyle}
            >
              <g
                ref={(el) => {
                  bulbGroupsRef.current[bulb.index] = el;
                }}
                className={`winter-garland-bulb winter-garland-bulb--${bulb.color}`}
              >
                <line
                  className="winter-garland-cord"
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="4.2"
                />
                <circle
                  ref={(el) => {
                    halosRef.current[bulb.index] = el;
                  }}
                  className="winter-garland-halo"
                  cx="0"
                  cy="14.2"
                  r="9.2"
                  opacity="0.32"
                  fill={bulb.fill}
                />
                <g className="winter-garland-socket" transform="translate(0 3.2)">
                  <rect x="-2.4" y="0" width="4.8" height="3.2" rx="0.9" />
                  <rect x="-1.7" y="3.0" width="3.4" height="1.5" rx="0.5" />
                </g>
                <g transform="translate(0 7.2)">
                  <path
                    className="winter-garland-glass"
                    d={TEARDROP_PATH}
                    fill={bulb.fill}
                  />
                  <ellipse
                    className="winter-garland-filament"
                    cx="0"
                    cy="5.4"
                    rx="1.2"
                    ry="2.2"
                  />
                  <path
                    className="winter-garland-specular"
                    d="M -2.1 4.2 C -2.6 6.2 -2.2 8.2 -1.4 9.5"
                    fill="none"
                  />
                </g>
              </g>

              <g
                className="winter-garland-hit"
                role="button"
                tabIndex={-1}
                aria-label="Ёлочная лампочка — нажать для сияния"
                style={{ pointerEvents: "auto", cursor: "pointer" }}
                onPointerEnter={handlePointerEnter(bulb.index)}
                onPointerMove={handlePointerMove(bulb.index)}
                onClick={handleClick(bulb.index)}
                onKeyDown={handleKeyDown(bulb.index)}
              >
                <rect x="-11" y="-2" width="22" height="28" fill="transparent" />
              </g>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
