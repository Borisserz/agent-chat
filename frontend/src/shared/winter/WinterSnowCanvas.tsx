/** Scoped non-blocking snowfall canvas synced with winter preferences and theme. */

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
import "../../styles/winter.css";

const MAX_DPR = 2;
const HALO_SPRITE_SIZE = 64;
const haloSpriteCache = new Map<string, HTMLCanvasElement | null>();

function getHaloSprite(color: string): HTMLCanvasElement | null {
  if (haloSpriteCache.has(color)) {
    return haloSpriteCache.get(color) ?? null;
  }
  if (typeof document === "undefined") return null;
  try {
    const sprite = document.createElement("canvas");
    sprite.width = HALO_SPRITE_SIZE;
    sprite.height = HALO_SPRITE_SIZE;
    const sctx = sprite.getContext("2d");
    if (!sctx) {
      haloSpriteCache.set(color, null);
      return null;
    }
    const half = HALO_SPRITE_SIZE / 2;
    const grad = sctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, color);
    grad.addColorStop(1, "rgba(184, 212, 255, 0)");
    sctx.fillStyle = grad;
    sctx.beginPath();
    sctx.arc(half, half, half, 0, Math.PI * 2);
    sctx.fill();
    haloSpriteCache.set(color, sprite);
    return sprite;
  } catch {
    haloSpriteCache.set(color, null);
    return null;
  }
}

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

export type WinterSnowCanvasProps = {
  scope?: "chat" | "auth";
};

function renderWorld(
  ctx: CanvasRenderingContext2D,
  world: SnowWorld,
  scope: "chat" | "auth",
): void {
  const dark = isDarkTheme();
  const isChat = scope === "chat";
  const mobile = world.width < 640;
  const sizeScale = isChat ? (dark ? 0.76 : 0.84) : 1;
  const alphaScale = isChat ? (dark ? 0.42 : 0.6) : dark ? 0.74 : 0.82;
  ctx.clearRect(0, 0, world.width, world.height);

  for (let i = 0; i < world.flakes.length; i += 1) {
    const flake = world.flakes[i];
    if (mobile && i % 3 === 2) continue;
    if (isChat && mobile && flake.depth === 2 && i % 2 === 1) continue;

    const coolTint = flake.shade > 0.5;
    const radius = flake.radius * sizeScale;
    if (flake.depth === 0) {
      ctx.globalAlpha = flake.alpha * (dark ? 0.72 : 0.74) * alphaScale;
      ctx.fillStyle = dark
        ? coolTint
          ? "#b8d4ff"
          : "#eef4ff"
        : coolTint
          ? "#8aa8db"
          : "#6e8ec4";
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, radius, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }

    if (flake.depth === 1) {
      if (dark) {
        ctx.globalAlpha = flake.alpha * (isChat ? 0.14 : 0.24) * alphaScale;
        ctx.fillStyle = "#b8d4ff";
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, radius * 1.75, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = flake.alpha * alphaScale;
        ctx.fillStyle = coolTint ? "#d4e5ff" : "#eef4ff";
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, radius, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.globalAlpha = flake.alpha * 0.82 * alphaScale;
        ctx.fillStyle = coolTint ? "#8aa8db" : "#6e8ec4";
        ctx.beginPath();
        ctx.arc(flake.x, flake.y, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = flake.alpha * 0.72 * alphaScale;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(flake.x - radius * 0.2, flake.y - radius * 0.2, radius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
      continue;
    }

    // Depth 2: crisp rotating 6-branch geometric crystal (softened behind chat text).
    const crystalRadius = isChat ? radius * 0.86 : radius * 0.94;
    if (dark) {
      const sprite = getHaloSprite(coolTint ? "#b8d4ff" : "#eef4ff");
      if (sprite) {
        const haloR = crystalRadius * 1.85;
        ctx.globalAlpha = flake.alpha * (isChat ? 0.08 : 0.18);
        ctx.drawImage(sprite, flake.x - haloR, flake.y - haloR, haloR * 2, haloR * 2);
      }

      ctx.globalAlpha = flake.alpha * (isChat ? 0.42 : 0.72);
      drawCrystal(
        ctx,
        flake.x,
        flake.y,
        crystalRadius,
        flake.angle,
        coolTint ? "#b8d4ff" : "#eef4ff",
        Math.max(0.9, crystalRadius * 0.14),
        "#eef4ff",
      );
    } else {
      ctx.globalAlpha = flake.alpha * (isChat ? 0.56 : 0.82);
      drawCrystal(
        ctx,
        flake.x,
        flake.y,
        crystalRadius,
        flake.angle,
        coolTint ? "#6e8ec4" : "#8aa8db",
        Math.max(0.95, crystalRadius * 0.16),
        "#ffffff",
      );
      ctx.globalAlpha = flake.alpha * (isChat ? 0.34 : 0.5);
      drawCrystal(
        ctx,
        flake.x - 0.35,
        flake.y - 0.35,
        crystalRadius * 0.92,
        flake.angle,
        "#ffffff",
        Math.max(0.6, crystalRadius * 0.08),
      );
    }
  }

  for (const p of world.bursts) {
    const ratio = Math.max(0, Math.min(1, p.life / p.maxLife));
    const fade = Math.pow(ratio, 1.35);
    if (dark) {
      ctx.globalAlpha = fade * 0.9;
      drawCrystal(
        ctx,
        p.x,
        p.y,
        p.radius * (0.6 + ratio * 0.55),
        p.angle,
        p.shade > 0.4 ? "#eef4ff" : "#b8d4ff",
        1.1,
        "#ffffff",
      );
    } else {
      ctx.globalAlpha = fade * 0.88;
      drawCrystal(
        ctx,
        p.x,
        p.y,
        p.radius * (0.6 + ratio * 0.55),
        p.angle,
        p.shade > 0.4 ? "#6e8ec4" : "#5679b5",
        1.2,
        "#ffffff",
      );
    }
  }

  ctx.globalAlpha = 1;
}

export function WinterSnowCanvas({
  scope = "chat",
}: WinterSnowCanvasProps = {}): ReactElement | null {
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

    const getBounds = () => {
      const target =
        scope === "auth" ? canvas : (canvas.parentElement ?? canvas);
      const rect = target.getBoundingClientRect();
      return {
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      };
    };

    const syncCanvasSize = () => {
      const { width, height } = getBounds();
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
    renderWorld(ctx, world, scope);

    let rafId = 0;
    let lastTime = performance.now();
    let lastPointerTime = lastTime;

    const tick = (now: number) => {
      rafId = 0;
      if (document.hidden || reducedMotion) return;
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      stepSnowWorld(world, dt);
      renderWorld(ctx, world, scope);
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

    let cachedRect = canvas.getBoundingClientRect();
    const updateRect = () => {
      cachedRect = canvas.getBoundingClientRect();
    };

    const onResize = () => {
      syncCanvasSize();
      updateRect();
      if (reducedMotion || document.hidden) {
        renderWorld(ctx, world, scope);
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(onResize)
        : null;
    if (resizeObserver) {
      resizeObserver.observe(canvas);
      if (scope === "chat" && canvas.parentElement) {
        resizeObserver.observe(canvas.parentElement);
      }
    }

    const onPointerMove = (event: PointerEvent) => {
      if (reducedMotion) return;
      const rect = cachedRect;
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      if (
        scope === "chat" &&
        (localX < 0 || localY < 0 || localX > rect.width || localY > rect.height)
      ) {
        setSnowPointer(world, 0, 0, false);
        return;
      }
      const now = performance.now();
      const dt = (now - lastPointerTime) / 1000;
      lastPointerTime = now;
      setSnowPointer(world, localX, localY, true, dt);
    };

    const onPointerLeave = () => {
      setSnowPointer(world, 0, 0, false);
    };

    const onBurst = (event: Event) => {
      if (reducedMotion) return;
      const detail = (event as CustomEvent<SnowBurstDetail>).detail;
      if (!detail || !Number.isFinite(detail.x) || !Number.isFinite(detail.y)) return;
      const rect = cachedRect;
      addSnowBurst(
        world,
        detail.x - rect.left,
        detail.y - rect.top,
        detail.count,
        detail.spread,
      );
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        updateRect();
        renderWorld(ctx, world, scope);
        startLoop();
      }
    };

    const themeObserver = new MutationObserver(() => {
      renderWorld(ctx, world, scope);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("scroll", updateRect, { passive: true, capture: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });
    window.addEventListener("blur", onPointerLeave);
    window.addEventListener(SNOW_BURST_EVENT, onBurst);
    document.addEventListener("visibilitychange", onVisibilityChange);

    startLoop();

    return () => {
      stopLoop();
      resizeObserver?.disconnect();
      themeObserver.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", updateRect, { capture: true });
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("blur", onPointerLeave);
      window.removeEventListener(SNOW_BURST_EVENT, onBurst);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [winter.enabled, reducedMotion, scope]);

  useEffect(() => {
    if (!winter.enabled || !worldRef.current) return;
    setSnowIntensity(worldRef.current, winter.intensity);
    if (reducedMotion) {
      const ctx = canvasRef.current?.getContext("2d");
      if (ctx) renderWorld(ctx, worldRef.current, scope);
    }
  }, [winter.enabled, winter.intensity, reducedMotion, scope]);

  if (!winter.enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      className={`winter-snow-canvas winter-snow-canvas--${scope}`}
      aria-hidden="true"
    />
  );
}
