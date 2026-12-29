/** Interactive Nordic fairy-light catenary garland with elastic rope physics and toggleable bulbs. */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import {
  DRAG_CLICK_THRESHOLD_PX,
  buildSmoothWirePath,
  createGarlandWorld,
  kickGarlandBulb,
  moveRopeDrag,
  releaseRopeDrag,
  resizeGarlandWorld,
  startRopeDrag,
  stepGarlandWorld,
  triggerGarlandWave,
  type GarlandWorld,
} from "./garlandPhysics";
import { dispatchSnowBurst } from "./snowEngine";
import { useWinter } from "./useWinter";
import "../../styles/winter.css";

export type WinterGarlandProps = {
  streaming?: boolean;
  placement?: "chat" | "auth";
};

type BulbColorKey = "amber" | "cobalt" | "pearl" | "mint" | "cranberry";

type DragSession = {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  bulbIndex: number | null;
  dragged: boolean;
};

const BULB_PALETTE: ReadonlyArray<{ key: BulbColorKey; fill: string }> = [
  { key: "amber", fill: "#f6c478" },
  { key: "cobalt", fill: "#6b9bf5" },
  { key: "pearl", fill: "#e8f1ff" },
  { key: "mint", fill: "#6ee7b7" },
  { key: "cranberry", fill: "#f28482" },
];

const BRAID_Y_OFFSET = 1.25;
const SPARK_COOLDOWN_MS = 260;

const TEARDROP_PATH =
  "M 0 0 C -3.8 2.2 -4.8 6.4 -3.8 9.6 C -2.8 12.2 -1.4 13.4 0 13.4 C 1.4 13.4 2.8 12.2 3.8 9.6 C 4.8 6.4 3.8 2.2 0 0 Z";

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
  const svgRef = useRef<SVGSVGElement | null>(null);
  const wirePathRef = useRef<SVGPathElement | null>(null);
  const braidPathRef = useRef<SVGPathElement | null>(null);
  const wireHitPathRef = useRef<SVGPathElement | null>(null);
  const anchorGroupsRef = useRef<Array<SVGGElement | null>>([]);
  const bulbGroupsRef = useRef<Array<SVGGElement | null>>([]);
  const halosRef = useRef<Array<SVGCircleElement | null>>([]);

  const [size, setSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== "undefined" ? Math.max(360, window.innerWidth) : 1200,
    height: placement === "auth" ? 42 : 40,
  }));
  const [offBulbs, setOffBulbs] = useState<ReadonlySet<number>>(() => new Set<number>());

  const worldRef = useRef<GarlandWorld | null>(null);
  const offBulbsRef = useRef<ReadonlySet<number>>(offBulbs);
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const rafRef = useRef<number>(0);
  const lastFrameRef = useRef<number>(0);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  offBulbsRef.current = offBulbs;
  reducedMotionRef.current = reducedMotion;

  const enabled = winter.enabled && winter.garland;

  const initialSnapshot = useMemo(() => {
    const temp = createGarlandWorld(size.width, size.height);
    const wirePath = buildSmoothWirePath(temp, 0);
    const braidPath = buildSmoothWirePath(temp, BRAID_Y_OFFSET);
    const bulbs = temp.nodes.map((node, index) => {
      const paletteItem = BULB_PALETTE[index % BULB_PALETTE.length];
      return {
        index,
        x: node.restX,
        y: node.restY,
        color: paletteItem.key,
        fill: paletteItem.fill,
      };
    });
    return { wirePath, braidPath, bulbs };
  }, [size.width, size.height]);

  const applyWorldToDOM = (now: number) => {
    const world = worldRef.current;
    if (!world) return;

    const wireD = buildSmoothWirePath(world, 0);
    const braidD = buildSmoothWirePath(world, BRAID_Y_OFFSET);

    if (wirePathRef.current) wirePathRef.current.setAttribute("d", wireD);
    if (braidPathRef.current) braidPathRef.current.setAttribute("d", braidD);
    if (wireHitPathRef.current) wireHitPathRef.current.setAttribute("d", wireD);

    const offSet = offBulbsRef.current;

    for (let i = 0; i < world.nodes.length; i += 1) {
      const node = world.nodes[i];
      const anchor = anchorGroupsRef.current[i];
      const group = bulbGroupsRef.current[i];
      const halo = halosRef.current[i];
      const isOff = offSet.has(i);

      if (anchor) {
        anchor.setAttribute("transform", `translate(${node.x.toFixed(2)} ${node.y.toFixed(2)})`);
      }

      let waveGlow = 0;
      if (!isOff && node.waveDuration > 0 && now >= node.waveStart) {
        const elapsed = now - node.waveStart;
        if (elapsed <= node.waveDuration) {
          waveGlow = Math.sin((elapsed / node.waveDuration) * Math.PI);
        }
      }

      const totalGlow = isOff ? 0 : clamp(Math.max(node.glow, waveGlow), 0, 1);

      if (group) {
        const deg = (node.bulbAngle * 180) / Math.PI;
        group.setAttribute("transform", `rotate(${deg.toFixed(2)})`);
        group.classList.toggle("is-active", !isOff && totalGlow > 0.14);
        group.classList.toggle("is-off", isOff);
      }

      if (halo) {
        if (isOff) {
          halo.setAttribute("r", "9.20");
          halo.setAttribute("opacity", "0");
          halo.style.opacity = "0";
        } else {
          const haloScale = 1 + totalGlow * 0.55;
          const nextOpacity = (0.32 + totalGlow * 0.58).toFixed(3);
          halo.setAttribute("r", (9.2 * haloScale).toFixed(2));
          halo.setAttribute("opacity", nextOpacity);
          halo.style.opacity = totalGlow > 0.01 ? nextOpacity : "";
        }
      }
    }
  };

  const stopLoop = () => {
    if (rafRef.current !== 0) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  };

  const startLoop = () => {
    if (reducedMotionRef.current || rafRef.current !== 0) return;
    lastFrameRef.current = performance.now();

    const step = (now: number) => {
      rafRef.current = 0;
      const world = worldRef.current;
      if (!world || reducedMotionRef.current) return;

      const dt = clamp((now - lastFrameRef.current) / 1000, 0, 0.032);
      lastFrameRef.current = now;

      const active = stepGarlandWorld(world, dt, now);
      applyWorldToDOM(now);

      if ((active || dragSessionRef.current?.dragged) && !document.hidden) {
        rafRef.current = window.requestAnimationFrame(step);
      }
    };

    rafRef.current = window.requestAnimationFrame(step);
  };

  const clearDragState = () => {
    cleanupDragRef.current?.();
    containerRef.current?.classList.remove("is-dragging");
  };

  useEffect(() => {
    if (!enabled) {
      stopLoop();
      clearDragState();
      return;
    }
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

  // Keep live physics world synced with measured size and trim out-of-range off bulb indices.
  useLayoutEffect(() => {
    if (!enabled) return;
    if (!worldRef.current) {
      worldRef.current = createGarlandWorld(size.width, size.height);
    } else {
      resizeGarlandWorld(worldRef.current, size.width, size.height);
    }

    const count = worldRef.current.nodes.length;
    anchorGroupsRef.current.length = count;
    bulbGroupsRef.current.length = count;
    halosRef.current.length = count;

    let pruned = false;
    const currentOff = offBulbsRef.current;
    for (const idx of currentOff) {
      if (idx < 0 || idx >= count) {
        pruned = true;
        break;
      }
    }
    if (pruned) {
      const next = new Set<number>();
      for (const idx of currentOff) {
        if (idx >= 0 && idx < count) next.add(idx);
      }
      offBulbsRef.current = next;
      setOffBulbs(next);
    }

    applyWorldToDOM(performance.now());
  }, [enabled, size.width, size.height, offBulbs, streaming]);

  useEffect(() => {
    return () => {
      stopLoop();
      clearDragState();
    };
  }, []);

  useEffect(() => {
    if (!reducedMotion) return;
    stopLoop();
    clearDragState();
    const world = worldRef.current;
    if (world) {
      world.dragIndex = null;
      world.dragT = null;
      world.maxPullDist = 0;
      for (const node of world.nodes) {
        node.x = node.restX;
        node.y = node.restY;
        node.vx = 0;
        node.vy = 0;
        node.bulbAngle = 0;
        node.bulbVel = 0;
        node.glow = 0;
        node.waveDuration = 0;
      }
      applyWorldToDOM(performance.now());
    }
  }, [reducedMotion]);

  if (!enabled) return null;

  const toLocalCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current;
    const world = worldRef.current;
    if (!svg) return { x: clientX, y: clientY };
    const rect = svg.getBoundingClientRect();
    if (!world || rect.width <= 0 || rect.height <= 0) {
      return { x: clientX - rect.left, y: clientY - rect.top };
    }
    return {
      x: ((clientX - rect.left) / rect.width) * world.width,
      y: ((clientY - rect.top) / rect.height) * world.height,
    };
  };

  const computeSwipeDir = (index: number, clientX: number, clientY: number): number => {
    let dir = index % 2 === 1 ? -1 : 1;
    if (lastPointerRef.current) {
      const dx = clientX - lastPointerRef.current.x;
      if (Math.abs(dx) > 0.5) dir = dx > 0 ? 1 : -1;
    }
    lastPointerRef.current = { x: clientX, y: clientY };
    return dir;
  };

  const toggleBulb = (index: number, clientX: number, clientY: number) => {
    const next = new Set(offBulbsRef.current);
    const turningOff = !next.has(index);
    if (turningOff) {
      next.add(index);
    } else {
      next.delete(index);
    }
    offBulbsRef.current = next;
    setOffBulbs(next);

    const world = worldRef.current;
    const dir = computeSwipeDir(index, clientX, clientY);

    if (world) {
      const node = world.nodes[index];
      if (turningOff) {
        kickGarlandBulb(world, index, dir * 3.8, 0);
        if (node) {
          node.glow = 0;
          node.waveDuration = 0;
        }
        if (!reducedMotionRef.current) {
          dispatchSnowBurst(clientX, clientY, 3, 55);
          startLoop();
        }
      } else {
        kickGarlandBulb(world, index, dir * 5.2, 1);
        const now = performance.now();
        const startIdx = Math.max(0, index - 2);
        const endIdx = Math.min(world.nodes.length - 1, index + 2);
        for (let i = startIdx; i <= endIdx; i += 1) {
          const neighbor = world.nodes[i];
          if (!neighbor) continue;
          const dist = Math.abs(i - index);
          if (!offBulbsRef.current.has(i)) {
            neighbor.waveStart = now + dist * 45;
            neighbor.waveDuration = 360;
          }
          if (i !== index) {
            const pushDir = i < index ? -1 : 1;
            neighbor.bulbVel = clamp(neighbor.bulbVel + pushDir * (2.2 - dist * 0.55), -9, 9);
          }
        }
        if (!reducedMotionRef.current) {
          dispatchSnowBurst(clientX, clientY, 7, 105);
          startLoop();
        }
      }
      applyWorldToDOM(performance.now());
    }
  };

  const emitSnowShower = (world: GarlandWorld, releaseX: number, shouldRelightAll: boolean) => {
    const svgRect = svgRef.current?.getBoundingClientRect();
    if (!svgRect || world.width <= 0 || world.height <= 0) return;

    const scaleX = svgRect.width / world.width;
    const scaleY = svgRect.height / world.height;
    const count = Math.min(5, Math.max(3, world.nodes.length));
    const candidates = world.nodes
      .map((node) => ({ node, dist: Math.abs(node.x - releaseX) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, count);

    for (const item of candidates) {
      const screenX = svgRect.left + item.node.x * scaleX;
      const screenY = svgRect.top + (item.node.y + 12) * scaleY;
      dispatchSnowBurst(screenX, screenY, shouldRelightAll ? 7 : 5, 130);
    }
  };

  const beginPointerSession = (
    event: ReactPointerEvent<Element>,
    bulbIndex: number | null,
    immediateDrag: boolean,
  ) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    clearDragState();

    const session: DragSession = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      bulbIndex,
      dragged: false,
    };
    dragSessionRef.current = session;
    lastPointerRef.current = { x: event.clientX, y: event.clientY };

    const cleanup = () => {
      window.removeEventListener("pointermove", handleWindowMove);
      window.removeEventListener("pointerup", handleWindowUp);
      window.removeEventListener("pointercancel", handleWindowCancel);
      dragSessionRef.current = null;
      cleanupDragRef.current = null;
    };

    const handleWindowMove = (moveEvent: globalThis.PointerEvent) => {
      const active = dragSessionRef.current;
      if (!active || moveEvent.pointerId !== active.pointerId) return;

      const world = worldRef.current;
      if (!active.dragged) {
        if (reducedMotionRef.current) return;
        const dist = Math.hypot(
          moveEvent.clientX - active.startClientX,
          moveEvent.clientY - active.startClientY,
        );
        if (dist < DRAG_CLICK_THRESHOLD_PX) return;

        active.dragged = true;
        if (world) {
          const startLocal = toLocalCoords(active.startClientX, active.startClientY);
          startRopeDrag(world, startLocal.x, startLocal.y, active.bulbIndex ?? undefined);
          const curLocal = toLocalCoords(moveEvent.clientX, moveEvent.clientY);
          moveRopeDrag(world, curLocal.x, curLocal.y);
        }
        containerRef.current?.classList.add("is-dragging");
        applyWorldToDOM(performance.now());
        startLoop();
        return;
      }

      if (world) {
        const local = toLocalCoords(moveEvent.clientX, moveEvent.clientY);
        moveRopeDrag(world, local.x, local.y);
        startLoop();
      }
    };

    const finishSession = (endEvent: globalThis.PointerEvent, cancelled: boolean) => {
      const active = dragSessionRef.current;
      if (!active || endEvent.pointerId !== active.pointerId) return;
      cleanup();

      const world = worldRef.current;
      if (active.dragged) {
        containerRef.current?.classList.remove("is-dragging");
        if (world) {
          const result = releaseRopeDrag(world);
          const now = performance.now();

          if (!cancelled && result.shouldShakeSnow && !reducedMotionRef.current) {
            emitSnowShower(world, result.releaseX, result.shouldRelightAll);
          }

          if (!cancelled && result.shouldRelightAll) {
            const hadOff = offBulbsRef.current.size > 0;
            if (hadOff) {
              const relit = new Set<number>();
              offBulbsRef.current = relit;
              setOffBulbs(relit);
            }

            let originIndex = Math.floor(world.nodes.length / 2);
            let bestDist = Infinity;
            for (let i = 0; i < world.nodes.length; i += 1) {
              const d = Math.abs(world.nodes[i].x - result.releaseX);
              if (d < bestDist) {
                bestDist = d;
                originIndex = i;
              }
            }
            triggerGarlandWave(world, originIndex, now, hadOff ? 1 : 0.85);
          }

          applyWorldToDOM(now);
          if (!reducedMotionRef.current) {
            startLoop();
          }
        }
        return;
      }

      if (!cancelled && active.bulbIndex !== null) {
        toggleBulb(active.bulbIndex, endEvent.clientX, endEvent.clientY);
      }
    };

    const handleWindowUp = (upEvent: globalThis.PointerEvent) => finishSession(upEvent, false);
    const handleWindowCancel = (cancelEvent: globalThis.PointerEvent) =>
      finishSession(cancelEvent, true);

    cleanupDragRef.current = cleanup;
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowUp);
    window.addEventListener("pointercancel", handleWindowCancel);

    if (immediateDrag && !reducedMotionRef.current && worldRef.current) {
      session.dragged = true;
      const local = toLocalCoords(event.clientX, event.clientY);
      startRopeDrag(worldRef.current, local.x, local.y, bulbIndex ?? undefined);
      containerRef.current?.classList.add("is-dragging");
      applyWorldToDOM(performance.now());
      startLoop();
    }
  };

  const hoverBulb = (index: number, clientX: number, clientY: number) => {
    if (dragSessionRef.current?.dragged) return;
    const world = worldRef.current;
    if (!world) return;
    const node = world.nodes[index];
    if (!node) return;
    const now = performance.now();
    const dir = computeSwipeDir(index, clientX, clientY);
    const isOff = offBulbsRef.current.has(index);

    kickGarlandBulb(world, index, dir * 4.8, isOff ? 0 : 0.95);
    if (isOff) {
      node.glow = 0;
    }

    if (!reducedMotionRef.current) {
      if (!isOff && now - node.lastSparkAt >= SPARK_COOLDOWN_MS) {
        node.lastSparkAt = now;
        dispatchSnowBurst(clientX, clientY, 4, 85);
      }
      startLoop();
    }
  };

  const handleWirePointerDown = (event: ReactPointerEvent<SVGPathElement>) => {
    if (reducedMotionRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    beginPointerSession(event, null, true);
  };

  const handleBulbPointerDown = (index: number) => (event: ReactPointerEvent<SVGGElement>) => {
    event.stopPropagation();
    event.preventDefault();
    beginPointerSession(event, index, false);
  };

  const handlePointerEnter = (index: number) => (event: ReactPointerEvent<SVGGElement>) => {
    hoverBulb(index, event.clientX, event.clientY);
  };

  const handlePointerMove = (index: number) => (event: ReactPointerEvent<SVGGElement>) => {
    const prev = lastPointerRef.current;
    if (prev && Math.abs(event.clientX - prev.x) < 1.5) return;
    hoverBulb(index, event.clientX, event.clientY);
  };

  const handleBulbClick = (event: MouseEvent<SVGGElement>) => {
    event.stopPropagation();
  };

  const handleKeyDown = (index: number) => (event: KeyboardEvent<SVGGElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    toggleBulb(index, rect.left + rect.width / 2, rect.top + rect.height / 2);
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
        ref={svgRef}
        className="winter-garland-svg"
        width="100%"
        height="100%"
        viewBox={`0 0 ${size.width} ${size.height}`}
        preserveAspectRatio="xMidYMin meet"
        style={{ pointerEvents: "none", overflow: "visible" }}
      >
        <path
          ref={wirePathRef}
          className="winter-garland-wire"
          d={initialSnapshot.wirePath}
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
        <path
          ref={braidPathRef}
          className="winter-garland-wire-braid"
          d={initialSnapshot.braidPath}
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
        <path
          ref={wireHitPathRef}
          className="winter-garland-wire-hit"
          d={initialSnapshot.wirePath}
          fill="none"
          stroke="transparent"
          strokeWidth={16}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          onPointerDown={handleWirePointerDown}
        />

        {initialSnapshot.bulbs.map((bulb) => {
          const isOff = offBulbs.has(bulb.index);
          const bulbStyle = {
            ["--bulb-i" as string]: bulb.index,
            ["--bulb-color" as string]: bulb.fill,
          } as CSSProperties;

          return (
            <g
              key={bulb.index}
              ref={(el) => {
                anchorGroupsRef.current[bulb.index] = el;
              }}
              className="winter-garland-bulb-anchor"
              transform={`translate(${bulb.x.toFixed(2)} ${bulb.y.toFixed(2)})`}
              style={bulbStyle}
            >
              <g
                ref={(el) => {
                  bulbGroupsRef.current[bulb.index] = el;
                }}
                className={`winter-garland-bulb winter-garland-bulb--${bulb.color}${isOff ? " is-off" : ""}`}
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
                  opacity={isOff ? "0" : "0.32"}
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
                aria-pressed={!isOff}
                aria-label={
                  isOff
                    ? "Ёлочная лампочка выключена — нажать для включения"
                    : "Ёлочная лампочка — нажать для выключения или потянуть гирлянду"
                }
                style={{ pointerEvents: "auto" }}
                onPointerDown={handleBulbPointerDown(bulb.index)}
                onPointerEnter={handlePointerEnter(bulb.index)}
                onPointerMove={handlePointerMove(bulb.index)}
                onClick={handleBulbClick}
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
