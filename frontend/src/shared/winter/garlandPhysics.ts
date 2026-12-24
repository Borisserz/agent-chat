/** Pure damped rope + hanging-bulb pendulum physics for the winter garland. */

export type RopeNode = {
  t: number; // 0..1 normalized position along span
  restX: number;
  restY: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  bulbAngle: number;
  bulbVel: number;
  glow: number;
  waveStart: number;
  waveDuration: number;
  lastSparkAt: number;
};

export type GarlandWorld = {
  width: number;
  height: number;
  startY: number;
  sag: number;
  nodes: RopeNode[]; // 1-to-1 with bulbs
  dragIndex: number | null;
  dragT: number | null; // 0..1 grab position along wire
  dragTargetX: number;
  dragTargetY: number;
  maxPullDist: number; // peak pull distance during active drag
};

export const DRAG_CLICK_THRESHOLD_PX = 7;
export const RELIGHT_PULL_THRESHOLD_PX = 88;
export const SNOW_SHAKE_PULL_THRESHOLD_PX = 34;

const START_Y = 2;
const MARGIN_T = 0.045;
const SPAN_T = 1 - MARGIN_T * 2;
const MIN_WIDTH = 320;

// Soft rubber-band drag clamp limits (tanh saturation).
const MAX_PULL_DOWN_PX = 148;
const PULL_DOWN_SCALE_PX = 112;
const MAX_PULL_X_PX = 85;
const PULL_X_SCALE_PX = 95;

// Coupled elastic rope parameters (underdamped for 2-3 crisp bounces).
const ROPE_RESTORE_K = 165;
const ROPE_COUPLE_K = 260;
const ROPE_DAMPING = 4.6;
const DRAG_FOLLOW_K = 360;
const DRAG_FOLLOW_DAMPING = 32;
const DRAG_INITIAL_BLEND = 0.38;
const SNAP_IMPULSE_GAIN = 2.8;

// Hanging bulb pendulum parameters.
const BULB_SPRING_K = 52;
const BULB_DAMPING = 4.2;
const BULB_ACCEL_COUPLING = 0.0085;
const BULB_SLOPE_TILT = 0.08;
const MAX_BULB_ANGLE = 0.72;
const MAX_BULB_VEL = 16;

// Glow & wave timing (matches WinterGarland visual cues).
const GLOW_DECAY_RATE = 3.2;
const WAVE_STEP_MS = 58;
const WAVE_DURATION_MS = 520;

// Sleep thresholds so RAF rests at 0% CPU once settled.
const POS_EPS = 0.04;
const VEL_EPS = 0.08;
const ANGLE_EPS = 0.0015;
const ANG_VEL_EPS = 0.004;
const GLOW_EPS = 0.005;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function fmt(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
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

function computeGeometry(width: number, height: number): {
  safeW: number;
  safeH: number;
  startY: number;
  sag: number;
  controlY: number;
} {
  const safeW = Math.max(MIN_WIDTH, width);
  const safeH = Math.max(24, height);
  const startY = START_Y;
  const sag = Math.min(18, Math.max(11, safeH * 0.4));
  // Control point at 2 * sag so midpoint dips cleanly along the gentle catenary.
  const controlY = startY + sag * 2;
  return { safeW, safeH, startY, sag, controlY };
}

function catenaryPoint(
  t: number,
  safeW: number,
  startY: number,
  controlY: number,
): { x: number; y: number } {
  return quadPoint(t, 0, startY, safeW / 2, controlY, safeW, startY);
}

function createNode(t: number, x: number, y: number): RopeNode {
  return {
    t,
    restX: x,
    restY: y,
    x,
    y,
    vx: 0,
    vy: 0,
    bulbAngle: 0,
    bulbVel: 0,
    glow: 0,
    waveStart: 0,
    waveDuration: 0,
    lastSparkAt: 0,
  };
}

/** Smooth pinned-endpoint arch peaking at 1.0 at dragT with zero slope kink. */
function dragProfileWeight(nodeT: number, dragT: number): number {
  const safeT = clamp(nodeT, 0, 1);
  const safeDragT = clamp(dragT, MARGIN_T, 1 - MARGIN_T);
  const u = safeT <= safeDragT ? safeT / safeDragT : (1 - safeT) / (1 - safeDragT);
  const smoothStep = 0.5 - 0.5 * Math.cos(Math.PI * u);
  const gentleSlope = Math.sin((Math.PI * u) / 2);
  return clamp(0.62 * smoothStep + 0.38 * gentleSlope, 0, 1);
}

function computeDragTargetForNode(
  world: GarlandWorld,
  node: RopeNode,
  dragT: number,
  dispX: number,
  dispY: number,
): { x: number; y: number } {
  const wy = dragProfileWeight(node.t, dragT);
  const wx = wy * (0.45 + 0.55 * wy);
  return {
    x: clamp(node.restX + dispX * wx, 2, world.width - 2),
    y: Math.max(world.startY, node.restY + dispY * wy),
  };
}

function clampDragPosition(
  world: GarlandWorld,
  dragT: number,
  localX: number,
  localY: number,
): { targetX: number; targetY: number; anchorX: number; anchorY: number; pullDist: number } {
  const controlY = world.startY + world.sag * 2;
  const anchor = catenaryPoint(dragT, world.width, world.startY, controlY);
  const rawDx = localX - anchor.x;
  const rawDy = localY - anchor.y;

  const clampedDx = MAX_PULL_X_PX * Math.tanh(rawDx / PULL_X_SCALE_PX);
  const maxUp = Math.max(0, anchor.y - world.startY);
  const clampedDy =
    rawDy >= 0
      ? MAX_PULL_DOWN_PX * Math.tanh(rawDy / PULL_DOWN_SCALE_PX)
      : -maxUp * Math.tanh(-rawDy / Math.max(12, maxUp));

  const targetX = clamp(anchor.x + clampedDx, 2, world.width - 2);
  const targetY = Math.max(world.startY, anchor.y + clampedDy);
  const pullDist = Math.hypot(targetX - anchor.x, targetY - anchor.y);

  return { targetX, targetY, anchorX: anchor.x, anchorY: anchor.y, pullDist };
}

function findClosestNodeIndex(nodes: RopeNode[], dragT: number): number | null {
  if (nodes.length === 0) return null;
  let bestIndex = 0;
  let bestDist = Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const dist = Math.abs(nodes[i].t - dragT);
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
    }
  }
  return bestIndex;
}

export function computeBulbCount(width: number): number {
  return Math.max(9, Math.min(19, Math.round(Math.max(MIN_WIDTH, width) / 78)));
}

export function createGarlandWorld(width: number, height: number): GarlandWorld {
  const { safeW, safeH, startY, sag, controlY } = computeGeometry(width, height);
  const count = computeBulbCount(safeW);
  const nodes: RopeNode[] = [];

  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 0.5 : MARGIN_T + (SPAN_T * i) / (count - 1);
    const pt = catenaryPoint(t, safeW, startY, controlY);
    nodes.push(createNode(t, pt.x, pt.y));
  }

  return {
    width: safeW,
    height: safeH,
    startY,
    sag,
    nodes,
    dragIndex: null,
    dragT: null,
    dragTargetX: safeW / 2,
    dragTargetY: startY + sag,
    maxPullDist: 0,
  };
}

export function resizeGarlandWorld(world: GarlandWorld, width: number, height: number): void {
  const { safeW, safeH, startY, sag, controlY } = computeGeometry(width, height);
  const count = computeBulbCount(safeW);
  const prevNodes = world.nodes;

  world.width = safeW;
  world.height = safeH;
  world.startY = startY;
  world.sag = sag;

  if (count === prevNodes.length) {
    for (let i = 0; i < count; i += 1) {
      const node = prevNodes[i];
      const t = count === 1 ? 0.5 : MARGIN_T + (SPAN_T * i) / (count - 1);
      const pt = catenaryPoint(t, safeW, startY, controlY);
      const dx = node.x - node.restX;
      const dy = node.y - node.restY;
      node.t = t;
      node.restX = pt.x;
      node.restY = pt.y;
      node.x = pt.x + dx;
      node.y = Math.max(startY, pt.y + dy);
    }
    return;
  }

  const nextNodes: RopeNode[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 0.5 : MARGIN_T + (SPAN_T * i) / (count - 1);
    const pt = catenaryPoint(t, safeW, startY, controlY);
    const node = createNode(t, pt.x, pt.y);
    const prev = prevNodes[i];
    if (prev) {
      node.bulbAngle = prev.bulbAngle;
      node.bulbVel = prev.bulbVel;
      node.glow = prev.glow;
      node.waveStart = prev.waveStart;
      node.waveDuration = prev.waveDuration;
      node.lastSparkAt = prev.lastSparkAt;
    }
    nextNodes.push(node);
  }
  world.nodes = nextNodes;

  if (world.dragIndex !== null && world.dragIndex >= count) {
    world.dragIndex = count - 1;
  }
}

export function startRopeDrag(
  world: GarlandWorld,
  localX: number,
  localY: number,
  bulbIndex?: number,
): void {
  const validBulb =
    typeof bulbIndex === "number" &&
    Number.isInteger(bulbIndex) &&
    bulbIndex >= 0 &&
    bulbIndex < world.nodes.length;

  const dragT = validBulb
    ? world.nodes[bulbIndex].t
    : clamp(localX / Math.max(MIN_WIDTH, world.width), MARGIN_T, 1 - MARGIN_T);

  world.dragIndex = validBulb ? bulbIndex : findClosestNodeIndex(world.nodes, dragT);
  world.dragT = dragT;
  world.maxPullDist = 0;

  moveRopeDrag(world, localX, localY);
}

export function moveRopeDrag(world: GarlandWorld, localX: number, localY: number): void {
  if (world.dragT === null) return;

  const { targetX, targetY, anchorX, anchorY, pullDist } = clampDragPosition(
    world,
    world.dragT,
    localX,
    localY,
  );

  world.dragTargetX = targetX;
  world.dragTargetY = targetY;
  world.maxPullDist = Math.max(world.maxPullDist, pullDist);

  const dispX = targetX - anchorX;
  const dispY = targetY - anchorY;

  // Drive nodes quickly toward the smooth drag curve while keeping slight spring lag.
  for (let i = 0; i < world.nodes.length; i += 1) {
    const node = world.nodes[i];
    const desired = computeDragTargetForNode(world, node, world.dragT, dispX, dispY);
    const errX = desired.x - node.x;
    const errY = desired.y - node.y;
    const stepX = errX * DRAG_INITIAL_BLEND;
    const stepY = errY * DRAG_INITIAL_BLEND;

    node.x = clamp(node.x + stepX, 2, world.width - 2);
    node.y = Math.max(world.startY, node.y + stepY);
    node.vx = clamp(node.vx * 0.45 + stepX * 18, -1200, 1200);
    node.vy = clamp(node.vy * 0.45 + stepY * 18, -1200, 1200);
    node.bulbVel = clamp(node.bulbVel - stepX * 0.14, -MAX_BULB_VEL, MAX_BULB_VEL);
  }
}

export function releaseRopeDrag(world: GarlandWorld): {
  pullDist: number;
  shouldRelightAll: boolean;
  shouldShakeSnow: boolean;
  releaseX: number;
  releaseY: number;
} {
  const pullDist = world.maxPullDist;
  const releaseX = world.dragTargetX;
  const releaseY = world.dragTargetY;

  world.dragIndex = null;
  world.dragT = null;
  world.maxPullDist = 0;

  for (let i = 0; i < world.nodes.length; i += 1) {
    const node = world.nodes[i];
    const dx = node.restX - node.x;
    const dy = node.restY - node.y;
    node.vx += dx * SNAP_IMPULSE_GAIN;
    node.vy += dy * SNAP_IMPULSE_GAIN;
    node.bulbVel = clamp(node.bulbVel - dx * SNAP_IMPULSE_GAIN * 0.012, -MAX_BULB_VEL, MAX_BULB_VEL);
  }

  return {
    pullDist,
    shouldRelightAll: pullDist >= RELIGHT_PULL_THRESHOLD_PX,
    shouldShakeSnow: pullDist >= SNOW_SHAKE_PULL_THRESHOLD_PX,
    releaseX,
    releaseY,
  };
}

export function kickGarlandBulb(
  world: GarlandWorld,
  index: number,
  impulse: number,
  glow?: number,
): void {
  const node = world.nodes[index];
  if (!node) return;
  node.bulbVel = clamp(node.bulbVel + impulse, -MAX_BULB_VEL, MAX_BULB_VEL);
  // Subtle lateral kick on the rope node itself makes brushing a bulb feel alive.
  node.vx += impulse * 4.5;
  if (typeof glow === "number") {
    node.glow = Math.max(node.glow, clamp(glow, 0, 1));
  }
}

export function triggerGarlandWave(
  world: GarlandWorld,
  originIndex: number,
  now: number,
  strength = 1,
): void {
  const count = world.nodes.length;
  if (count === 0) return;
  const clampedOrigin = clamp(Math.round(originIndex), 0, count - 1);
  const safeStrength = clamp(strength, 0.1, 2);

  for (let i = 0; i < count; i += 1) {
    const node = world.nodes[i];
    const dist = Math.abs(i - clampedOrigin);
    const falloff = Math.max(0.28, 1 - dist * 0.07);
    const dir = i < clampedOrigin ? -1 : i > clampedOrigin ? 1 : 1;

    node.waveStart = now + dist * WAVE_STEP_MS;
    node.waveDuration = WAVE_DURATION_MS;
    node.glow = Math.max(node.glow, clamp(0.85 * falloff * safeStrength, 0, 1));
    node.bulbVel = clamp(node.bulbVel + dir * 4.2 * falloff * safeStrength, -MAX_BULB_VEL, MAX_BULB_VEL);
    node.vy += 46 * falloff * safeStrength;
  }
}

export function stepGarlandWorld(world: GarlandWorld, dt: number, now: number): boolean {
  const safeDt = Math.max(0, Math.min(0.032, Number.isFinite(dt) ? dt : 0));
  const nodes = world.nodes;
  const count = nodes.length;
  const isDragging = world.dragT !== null;

  if (count === 0) return false;

  const subSteps = 2;
  const h = safeDt / subSteps;

  if (h > 0) {
    const controlY = world.startY + world.sag * 2;
    const dragAnchor = isDragging
      ? catenaryPoint(world.dragT!, world.width, world.startY, controlY)
      : null;
    const dragDispX = dragAnchor ? world.dragTargetX - dragAnchor.x : 0;
    const dragDispY = dragAnchor ? world.dragTargetY - dragAnchor.y : 0;

    // Precompute acceleration arrays on the stack-friendly loop to avoid stale neighbor reads.
    const axList = new Array<number>(count);
    const ayList = new Array<number>(count);
    const prevXList = new Array<number>(count);
    const prevYList = new Array<number>(count);

    for (let step = 0; step < subSteps; step += 1) {
      for (let i = 0; i < count; i += 1) {
        const node = nodes[i];
        prevXList[i] = node.x;
        prevYList[i] = node.y;

        if (isDragging && dragAnchor) {
          const desired = computeDragTargetForNode(world, node, world.dragT!, dragDispX, dragDispY);
          axList[i] = (desired.x - node.x) * DRAG_FOLLOW_K - node.vx * DRAG_FOLLOW_DAMPING;
          ayList[i] = (desired.y - node.y) * DRAG_FOLLOW_K - node.vy * DRAG_FOLLOW_DAMPING;
        } else {
          // Displacement from rest so the curved catenary stays in exact equilibrium at zero force.
          const dispX = node.x - node.restX;
          const dispY = node.y - node.restY;

          const left = i > 0 ? nodes[i - 1] : null;
          const right = i < count - 1 ? nodes[i + 1] : null;
          const leftDispX = left ? left.x - left.restX : 0;
          const leftDispY = left ? left.y - left.restY : 0;
          const rightDispX = right ? right.x - right.restX : 0;
          const rightDispY = right ? right.y - right.restY : 0;

          const coupleX = leftDispX + rightDispX - 2 * dispX;
          const coupleY = leftDispY + rightDispY - 2 * dispY;

          axList[i] = -ROPE_RESTORE_K * dispX + ROPE_COUPLE_K * coupleX - ROPE_DAMPING * node.vx;
          ayList[i] = -ROPE_RESTORE_K * dispY + ROPE_COUPLE_K * coupleY - ROPE_DAMPING * node.vy;
        }
      }

      for (let i = 0; i < count; i += 1) {
        const node = nodes[i];
        const ax = axList[i];
        const ay = ayList[i];

        node.vx += ax * h;
        node.vy += ay * h;
        node.x = clamp(node.x + node.vx * h, 2, world.width - 2);
        node.y = Math.max(world.startY, node.y + node.vy * h);

        if (node.y === world.startY && node.vy < 0) {
          node.vy = -node.vy * 0.25;
        }

        // Hanging bulb pendulum coupled to dynamic rope slope change & horizontal acceleration.
        const lx = i > 0 ? prevXList[i - 1] : 0;
        const ly = i > 0 ? prevYList[i - 1] : world.startY;
        const rx = i < count - 1 ? prevXList[i + 1] : world.width;
        const ry = i < count - 1 ? prevYList[i + 1] : world.startY;
        const rlx = i > 0 ? nodes[i - 1].restX : 0;
        const rly = i > 0 ? nodes[i - 1].restY : world.startY;
        const rrx = i < count - 1 ? nodes[i + 1].restX : world.width;
        const rry = i < count - 1 ? nodes[i + 1].restY : world.startY;
        const currentSlope = Math.atan2(ry - ly, Math.max(1, rx - lx));
        const restSlope = Math.atan2(rry - rly, Math.max(1, rrx - rlx));
        const slopeTilt = (currentSlope - restSlope) * BULB_SLOPE_TILT;

        const bulbAcc =
          -BULB_SPRING_K * (node.bulbAngle - slopeTilt) -
          BULB_DAMPING * node.bulbVel -
          ax * BULB_ACCEL_COUPLING;

        node.bulbVel = clamp(node.bulbVel + bulbAcc * h, -MAX_BULB_VEL, MAX_BULB_VEL);
        node.bulbAngle += node.bulbVel * h;

        if (node.bulbAngle > MAX_BULB_ANGLE) {
          node.bulbAngle = MAX_BULB_ANGLE;
          if (node.bulbVel > 0) node.bulbVel *= -0.25;
        } else if (node.bulbAngle < -MAX_BULB_ANGLE) {
          node.bulbAngle = -MAX_BULB_ANGLE;
          if (node.bulbVel < 0) node.bulbVel *= -0.25;
        }
      }
    }
  }

  const glowDecay = safeDt > 0 ? Math.exp(-GLOW_DECAY_RATE * safeDt) : 1;
  let active = isDragging;

  for (let i = 0; i < count; i += 1) {
    const node = nodes[i];
    if (node.glow > 0) {
      node.glow *= glowDecay;
      if (node.glow < GLOW_EPS) node.glow = 0;
    }

    if (node.waveStart > 0 && now >= node.waveStart + node.waveDuration) {
      node.waveStart = 0;
      node.waveDuration = 0;
    }

    if (
      Math.abs(node.x - node.restX) > POS_EPS ||
      Math.abs(node.y - node.restY) > POS_EPS ||
      Math.abs(node.vx) > VEL_EPS ||
      Math.abs(node.vy) > VEL_EPS ||
      Math.abs(node.bulbAngle) > ANGLE_EPS ||
      Math.abs(node.bulbVel) > ANG_VEL_EPS ||
      node.glow > GLOW_EPS ||
      node.waveStart > 0
    ) {
      active = true;
    }
  }

  if (!active) {
    for (let i = 0; i < count; i += 1) {
      const node = nodes[i];
      node.x = node.restX;
      node.y = node.restY;
      node.vx = 0;
      node.vy = 0;
      node.bulbAngle = 0;
      node.bulbVel = 0;
      node.glow = 0;
      node.waveStart = 0;
      node.waveDuration = 0;
    }
  }

  return active;
}

export function buildSmoothWirePath(world: GarlandWorld, yOffset = 0): string {
  const pts: Array<{ x: number; y: number }> = [
    { x: 0, y: world.startY + yOffset },
  ];

  for (let i = 0; i < world.nodes.length; i += 1) {
    pts.push({ x: world.nodes[i].x, y: world.nodes[i].y + yOffset });
  }

  pts.push({ x: world.width, y: world.startY + yOffset });

  let d = `M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
  const lastIdx = pts.length - 1;

  for (let i = 0; i < lastIdx; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(lastIdx, i + 2)];

    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${fmt(c1x)} ${fmt(c1y)} ${fmt(c2x)} ${fmt(c2y)} ${fmt(p2.x)} ${fmt(p2.y)}`;
  }

  return d;
}
