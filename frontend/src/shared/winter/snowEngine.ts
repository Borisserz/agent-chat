/** Pure snowfall physics engine with parallax depth, wind gusts, pointer wake, and bursts. */

import type { SnowIntensity } from "../../core/winter";

export const SNOW_BURST_EVENT = "agent-chat:snow-burst";

export type SnowBurstDetail = {
  x: number;
  y: number;
  count?: number;
  spread?: number;
};

export function dispatchSnowBurst(
  x: number,
  y: number,
  count?: number,
  spread?: number,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SnowBurstDetail>(SNOW_BURST_EVENT, {
      detail: { x, y, count, spread },
    }),
  );
}

export type SnowDepth = 0 | 1 | 2;

export type SnowFlake = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseVy: number;
  radius: number;
  alpha: number;
  depth: SnowDepth;
  phase: number;
  swayAmp: number;
  swayFreq: number;
  angle: number;
  spin: number;
  shade: number;
};

export type SnowBurstParticle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  maxLife: number;
  angle: number;
  spin: number;
  shade: number;
};

export type SnowPointer = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  active: boolean;
};

export type SnowWorld = {
  width: number;
  height: number;
  intensity: SnowIntensity;
  time: number;
  wind: number;
  pointer: SnowPointer;
  flakes: SnowFlake[];
  bursts: SnowBurstParticle[];
  maxBursts: number;
};

type Rng = () => number;

type IntensityConfig = {
  minCount: number;
  maxCount: number;
  speedMult: number;
  windMult: number;
};

const INTENSITY_CONFIG: Record<SnowIntensity, IntensityConfig> = {
  light: { minCount: 32, maxCount: 45, speedMult: 0.85, windMult: 0.72 },
  medium: { minCount: 65, maxCount: 90, speedMult: 1.0, windMult: 1.0 },
  blizzard: { minCount: 120, maxCount: 160, speedMult: 1.55, windMult: 2.35 },
};

const MIN_VIEW_AREA = 360 * 640;
const MAX_VIEW_AREA = 2560 * 1440;
const WRAP_PAD = 24;
const WAKE_RADIUS = 110;
const WAKE_STRENGTH = 240;
const MAX_DT = 0.05;
const DEFAULT_MAX_BURSTS = 220;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function range(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng();
}

export function targetFlakeCount(
  width: number,
  height: number,
  intensity: SnowIntensity,
): number {
  const cfg = INTENSITY_CONFIG[intensity];
  const area = Math.max(0, width) * Math.max(0, height);
  const t = clamp((area - MIN_VIEW_AREA) / (MAX_VIEW_AREA - MIN_VIEW_AREA), 0, 1);
  return Math.round(cfg.minCount + (cfg.maxCount - cfg.minCount) * t);
}

function pickDepth(rng: Rng): SnowDepth {
  const roll = rng();
  if (roll < 0.48) return 0;
  if (roll < 0.82) return 1;
  return 2;
}

function createFlake(
  width: number,
  height: number,
  intensity: SnowIntensity,
  rng: Rng,
  spawnAtTop: boolean,
): SnowFlake {
  const depth = pickDepth(rng);
  const speedMult = INTENSITY_CONFIG[intensity].speedMult;
  const x = range(rng, -WRAP_PAD, Math.max(width, 1) + WRAP_PAD);
  const y = spawnAtTop ? range(rng, -WRAP_PAD * 1.6, -4) : range(rng, -WRAP_PAD, Math.max(height, 1) + WRAP_PAD);

  if (depth === 0) {
    const baseVy = range(rng, 14, 28) * speedMult;
    return {
      x,
      y,
      vx: 0,
      vy: baseVy,
      baseVy,
      radius: range(rng, 1.0, 2.0),
      alpha: range(rng, 0.25, 0.5),
      depth,
      phase: range(rng, 0, Math.PI * 2),
      swayAmp: range(rng, 6, 14),
      swayFreq: range(rng, 0.45, 0.9),
      angle: 0,
      spin: 0,
      shade: rng(),
    };
  }

  if (depth === 1) {
    const baseVy = range(rng, 28, 52) * speedMult;
    return {
      x,
      y,
      vx: 0,
      vy: baseVy,
      baseVy,
      radius: range(rng, 2.0, 3.6),
      alpha: range(rng, 0.46, 0.76),
      depth,
      phase: range(rng, 0, Math.PI * 2),
      swayAmp: range(rng, 12, 26),
      swayFreq: range(rng, 0.65, 1.25),
      angle: range(rng, 0, Math.PI * 2),
      spin: range(rng, -0.55, 0.55),
      shade: rng(),
    };
  }

  const baseVy = range(rng, 44, 76) * speedMult;
  return {
    x,
    y,
    vx: 0,
    vy: baseVy,
    baseVy,
    radius: range(rng, 4.2, 7.2),
    alpha: range(rng, 0.66, 0.94),
    depth,
    phase: range(rng, 0, Math.PI * 2),
    swayAmp: range(rng, 16, 34),
    swayFreq: range(rng, 0.75, 1.4),
    angle: range(rng, 0, Math.PI * 2),
    spin: range(rng, -0.85, 0.85),
    shade: rng(),
  };
}

function depthFactor(depth: SnowDepth): number {
  if (depth === 0) return 0.45;
  if (depth === 1) return 0.85;
  return 1.25;
}

export function createSnowWorld(
  width: number,
  height: number,
  intensity: SnowIntensity = "medium",
  rng: Rng = Math.random,
): SnowWorld {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const count = targetFlakeCount(safeW, safeH, intensity);
  const flakes: SnowFlake[] = [];
  for (let i = 0; i < count; i += 1) {
    flakes.push(createFlake(safeW, safeH, intensity, rng, false));
  }
  return {
    width: safeW,
    height: safeH,
    intensity,
    time: 0,
    wind: 0,
    pointer: { x: safeW / 2, y: safeH / 2, vx: 0, vy: 0, active: false },
    flakes,
    bursts: [],
    maxBursts: DEFAULT_MAX_BURSTS,
  };
}

function syncFlakeCount(world: SnowWorld, rng: Rng): void {
  const target = targetFlakeCount(world.width, world.height, world.intensity);
  if (world.flakes.length < target) {
    const missing = target - world.flakes.length;
    for (let i = 0; i < missing; i += 1) {
      world.flakes.push(createFlake(world.width, world.height, world.intensity, rng, false));
    }
  } else if (world.flakes.length > target) {
    world.flakes.length = target;
  }
}

export function resizeSnowWorld(
  world: SnowWorld,
  width: number,
  height: number,
  rng: Rng = Math.random,
): SnowWorld {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const scaleX = safeW / Math.max(1, world.width);
  const scaleY = safeH / Math.max(1, world.height);

  for (const flake of world.flakes) {
    flake.x *= scaleX;
    flake.y *= scaleY;
  }

  world.width = safeW;
  world.height = safeH;
  syncFlakeCount(world, rng);
  return world;
}

export function setSnowIntensity(
  world: SnowWorld,
  intensity: SnowIntensity,
  rng: Rng = Math.random,
): SnowWorld {
  if (world.intensity === intensity) return world;
  const prevSpeed = INTENSITY_CONFIG[world.intensity].speedMult;
  const nextSpeed = INTENSITY_CONFIG[intensity].speedMult;
  const ratio = nextSpeed / prevSpeed;

  world.intensity = intensity;
  for (const flake of world.flakes) {
    flake.baseVy *= ratio;
    flake.vy = flake.baseVy + (flake.vy - flake.baseVy) * 0.5;
  }
  syncFlakeCount(world, rng);
  return world;
}

export function setSnowPointer(
  world: SnowWorld,
  x: number,
  y: number,
  active: boolean,
  dt = 1 / 60,
): void {
  if (!active) {
    world.pointer.active = false;
    world.pointer.vx = 0;
    world.pointer.vy = 0;
    return;
  }
  const safeDt = Math.max(1 / 240, Math.min(0.1, dt));
  if (world.pointer.active) {
    world.pointer.vx = clamp((x - world.pointer.x) / safeDt, -900, 900);
    world.pointer.vy = clamp((y - world.pointer.y) / safeDt, -900, 900);
  } else {
    world.pointer.vx = 0;
    world.pointer.vy = 0;
  }
  world.pointer.x = x;
  world.pointer.y = y;
  world.pointer.active = true;
}

export function addSnowBurst(
  world: SnowWorld,
  x: number,
  y: number,
  count = 14,
  spread = 155,
  rng: Rng = Math.random,
): SnowWorld {
  const safeCount = Math.max(0, Math.min(64, Math.round(count)));
  const safeSpread = Math.max(20, spread);

  for (let i = 0; i < safeCount; i += 1) {
    const theta = (Math.PI * 2 * i) / Math.max(1, safeCount) + range(rng, -0.28, 0.28);
    const speed = range(rng, safeSpread * 0.32, safeSpread);
    const maxLife = range(rng, 0.52, 1.12);
    world.bursts.push({
      x: x + range(rng, -4, 4),
      y: y + range(rng, -4, 4),
      vx: Math.cos(theta) * speed,
      vy: Math.sin(theta) * speed - safeSpread * 0.2,
      radius: range(rng, 2.4, 5.4),
      life: maxLife,
      maxLife,
      angle: range(rng, 0, Math.PI * 2),
      spin: range(rng, -4.2, 4.2),
      shade: rng(),
    });
  }

  if (world.bursts.length > world.maxBursts) {
    world.bursts.splice(0, world.bursts.length - world.maxBursts);
  }
  return world;
}

export function stepSnowWorld(
  world: SnowWorld,
  rawDt: number,
  rng: Rng = Math.random,
): SnowWorld {
  const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, MAX_DT);
  if (dt <= 0) return world;

  world.time += dt;
  const cfg = INTENSITY_CONFIG[world.intensity];
  world.wind =
    (Math.sin(world.time * 0.31) * 14 +
      Math.sin(world.time * 0.79 + 1.4) * 7 +
      Math.sin(world.time * 1.47 + 0.6) * 3) *
    cfg.windMult;

  const wakeRadiusSq = WAKE_RADIUS * WAKE_RADIUS;
  const dragX = Math.exp(-3.2 * dt);
  const settleY = Math.exp(-2.8 * dt);
  const minX = -WRAP_PAD;
  const maxX = world.width + WRAP_PAD;
  const minY = -WRAP_PAD * 2;
  const maxY = world.height + WRAP_PAD;

  for (const flake of world.flakes) {
    const parallax = depthFactor(flake.depth);

    if (world.pointer.active) {
      const dx = flake.x - world.pointer.x;
      const dy = flake.y - world.pointer.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < wakeRadiusSq) {
        const dist = Math.max(8, Math.sqrt(distSq));
        const falloff = 1 - dist / WAKE_RADIUS;
        const power = falloff * falloff * WAKE_STRENGTH * parallax * dt;
        const nx = dx / dist;
        const ny = dy / dist;
        const swirlDir = flake.phase > Math.PI ? 1 : -1;
        flake.vx += (nx * 0.86 - ny * 0.44 * swirlDir) * power + world.pointer.vx * falloff * 0.08 * parallax * dt;
        flake.vy += (ny * 0.72 + nx * 0.36 * swirlDir) * power + world.pointer.vy * falloff * 0.05 * parallax * dt;
      }
    }

    const swayVel = Math.cos(world.time * flake.swayFreq + flake.phase) * flake.swayAmp;
    flake.x += (world.wind * parallax + swayVel + flake.vx) * dt;
    flake.y += flake.vy * dt;
    flake.angle += (flake.spin + flake.vx * 0.012) * dt;

    flake.vx *= dragX;
    flake.vy = flake.baseVy + (flake.vy - flake.baseVy) * settleY;

    if (flake.x > maxX) {
      flake.x = minX + ((flake.x - maxX) % Math.max(1, maxX - minX));
    } else if (flake.x < minX) {
      flake.x = maxX - ((minX - flake.x) % Math.max(1, maxX - minX));
    }

    if (flake.y > maxY) {
      flake.y = -WRAP_PAD * range(rng, 0.4, 1.1);
      flake.x = range(rng, minX, maxX);
      flake.vx *= 0.25;
      flake.vy = flake.baseVy;
    } else if (flake.y < minY) {
      flake.y = maxY - 2;
      flake.x = range(rng, minX, maxX);
    }
  }

  // Decay pointer velocity between discrete pointermove events.
  const pointerDecay = Math.exp(-8 * dt);
  world.pointer.vx *= pointerDecay;
  world.pointer.vy *= pointerDecay;

  const burstDrag = Math.exp(-2.8 * dt);
  let writeIdx = 0;
  for (let i = 0; i < world.bursts.length; i += 1) {
    const p = world.bursts[i];
    p.life -= dt;
    if (p.life <= 0) continue;
    p.vx = (p.vx + world.wind * 0.14 * dt) * burstDrag;
    p.vy = (p.vy + 68 * dt) * burstDrag;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.angle += p.spin * dt;
    world.bursts[writeIdx] = p;
    writeIdx += 1;
  }
  world.bursts.length = writeIdx;

  return world;
}
