/** Full-viewport non-blocking snowfall canvas synced with winter preferences and theme. */

import { useEffect, useRef, type ReactElement } from "react";
import {
  addSnowBurst,
  createSnowWorld,
  resizeSnowWorld,
  setSnowIntensity,
  setSnowPointer,
  SNOW_BURST_EVENT,
  stepSnowWorld,
  type SnowBurstDetail,
  type SnowWorld,
} from "./snowEngine";
import { useWinter } from "./useWinter";

const MAX_DPR = 2;

function isDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.theme === "dark";
}

function drawCrystal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  angle: number,
  strokeStyle: string,
  lineWidth: number,
  coreFill?: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";

  const barbStart = radius * 0.52;
  const barbLen = radius * 0.34;
  const step = Math.PI / 3;

  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = i * step;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    ctx.moveTo(0, 0);
    ctx.lineTo(ca * radius, sa * radius);

    const bx = ca * barbStart;
    const by = sa * barbStart;
    const leftAngle = a - 0.58;
    const rightAngle = a + 0.58;
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(leftAngle) * barbLen, by + Math.sin(leftAngle) * barbLen);
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(rightAngle) * barbLen, by + Math.sin(rightAngle) * barbLen);
  }
  ctx.stroke();

  if (coreFill) {
    ctx.fillStyle = coreFill;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(0.85, radius * 0.2), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function renderWorld(ctx: CanvasRenderingContext2D, world: SnowWorld): void {
  const dark = isDarkTheme();
  ctx.clearRect(0, 0, world.width, world.height);

  for (const flake of world.flakes) {
    const coolTint = flake.shade > 0.5;
    if (flake.depth === 0) {
      ctx.globalAlpha = dark ? flake.alpha * 0.72 : flake.alpha * 0.74;
      ctx.fillStyle = dark
        ? coolTint
          ? "#b8d4ff"
          : "#eef4ff"
        : coolTint
          ? "#8aa8db"
          : "#6e8ec4";
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }

    if (flake.depth === 1) {
      if (dark) {
        ctx.globalAlpha = flake.alpha * 0.28;
        ctx.fillStyle = "#b8d4ff";
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, flake.radius * 1.9, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = flake.alpha;
        ctx.fillStyle = coolTint ? "#d4e5ff" : "#eef4ff";
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.globalAlpha = flake.alpha * 0.85;
        ctx.fillStyle = coolTint ? "#8aa8db" : "#6e8ec4";
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = flake.alpha * 0.78;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(flake.x - flake.radius * 0.2, flake.y - flake.radius * 0.2, flake.radius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
      continue;
    }

    // Depth 2: crisp rotating 6-branch geometric crystal.
    if (dark) {
      ctx.save();
      ctx.globalAlpha = flake.alpha * 0.22;
      const halo = ctx.createRadialGradient(
        flake.x,
        flake.y,
        0,
        flake.x,
        flake.y,
        flake.radius * 1.95,
      );
      halo.addColorStop(0, coolTint ? "#b8d4ff" : "#eef4ff");
      halo.addColorStop(1, "rgba(184, 212, 255, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.radius * 1.95, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.globalAlpha = flake.alpha;
      drawCrystal(
        ctx,
        flake.x,
        flake.y,
        flake.radius,
        flake.angle,
        coolTint ? "#b8d4ff" : "#eef4ff",
        Math.max(1, flake.radius * 0.16),
        "#eef4ff",
      );
    } else {
      ctx.globalAlpha = flake.alpha * 0.9;
      drawCrystal(
        ctx,
        flake.x,
        flake.y,
        flake.radius,
        flake.angle,
        coolTint ? "#6e8ec4" : "#8aa8db",
        Math.max(1.05, flake.radius * 0.18),
        "#ffffff",
      );
      ctx.globalAlpha = flake.alpha * 0.55;
      drawCrystal(
        ctx,
        flake.x - 0.35,
        flake.y - 0.35,
        flake.radius * 0.92,
        flake.angle,
        "#ffffff",
        Math.max(0.65, flake.radius * 0.08),
      );
    }
  }

  for (const p of world.bursts) {
    const ratio = Math.max(0, Math.min(1, p.life / p.maxLife));
    const fade = Math.pow(ratio, 1.35);
    if (dark) {
      ctx.globalAlpha = fade * 0.96;
      drawCrystal(
        ctx,
        p.x,
        p.y,
        p.radius * (0.6 + ratio * 0.55),
        p.angle,
        p.shade > 0.4 ? "#eef4ff" : "#b8d4ff",
        1.15,
        "#ffffff",
      );
    } else {
      ctx.globalAlpha = fade * 0.92;
      drawCrystal(
        ctx,
        p.x,
        p.y,
        p.radius * (0.6 + ratio * 0.55),
        p.angle,
        p.shade > 0.4 ? "#6e8ec4" : "#5679b5",
        1.25,
        "#ffffff",
      );
    }
  }

  ctx.globalAlpha = 1;
}

export function WinterSnowCanvas(): ReactElement | null {
  const { winter, reducedMotion } = useWinter();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<SnowWorld | null>(null);
  const intensityRef = useRef(winter.intensity);

  intensityRef.current = winter.intensity;

  useEffect(() => {
    if (!winter.enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const getViewport = () => ({
      width: Math.max(1, window.innerWidth),
      height: Math.max(1, window.innerHeight),
    });

    const syncCanvasSize = () => {
      const { width, height } = getViewport();
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (worldRef.current) {
        resizeSnowWorld(worldRef.current, width, height);
      } else {
        worldRef.current = createSnowWorld(width, height, intensityRef.current);
      }
    };

    syncCanvasSize();
    const world = worldRef.current!;
    setSnowIntensity(world, intensityRef.current);
    renderWorld(ctx, world);

    let rafId = 0;
    let lastTime = performance.now();
    let lastPointerTime = lastTime;

    const tick = (now: number) => {
      rafId = 0;
      if (document.hidden || reducedMotion) return;
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      stepSnowWorld(world, dt);
      renderWorld(ctx, world);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (reducedMotion || document.hidden || rafId !== 0) return;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onResize = () => {
      syncCanvasSize();
      if (reducedMotion || document.hidden) {
        renderWorld(ctx, world);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (reducedMotion) return;
      const now = performance.now();
      const dt = (now - lastPointerTime) / 1000;
      lastPointerTime = now;
      setSnowPointer(world, event.clientX, event.clientY, true, dt);
    };

    const onPointerLeave = () => {
      setSnowPointer(world, 0, 0, false);
    };

    const onBurst = (event: Event) => {
      if (reducedMotion) return;
      const detail = (event as CustomEvent<SnowBurstDetail>).detail;
      if (!detail || !Number.isFinite(detail.x) || !Number.isFinite(detail.y)) return;
      addSnowBurst(world, detail.x, detail.y, detail.count, detail.spread);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        renderWorld(ctx, world);
        startLoop();
      }
    };

    const themeObserver = new MutationObserver(() => {
      renderWorld(ctx, world);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });
    window.addEventListener("blur", onPointerLeave);
    window.addEventListener(SNOW_BURST_EVENT, onBurst);
    document.addEventListener("visibilitychange", onVisibilityChange);

    startLoop();

    return () => {
      stopLoop();
      themeObserver.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("blur", onPointerLeave);
      window.removeEventListener(SNOW_BURST_EVENT, onBurst);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [winter.enabled, reducedMotion]);

  useEffect(() => {
    if (!winter.enabled || !worldRef.current) return;
    setSnowIntensity(worldRef.current, winter.intensity);
    if (reducedMotion) {
      const ctx = canvasRef.current?.getContext("2d");
      if (ctx) renderWorld(ctx, worldRef.current);
    }
  }, [winter.enabled, winter.intensity, reducedMotion]);

  if (!winter.enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      className="winter-snow-canvas"
      aria-hidden="true"
    />
  );
}
