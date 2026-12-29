/** Pure damped bead-chain & finial pendulum physics for the pull-cord theme switcher. */

export type CordPlacement = "chat" | "auth";

export type CordState = {
  placement: CordPlacement;
  anchorX: number;
  anchorY: number;
  restLength: number;
  tipX: number;
  tipY: number;
  vx: number;
  vy: number;
  midX: number;
  midY: number;
  midVx: number;
  midVy: number;
  pendantAngle: number;
  pendantVel: number;
  dragging: boolean;
  dragTargetX: number;
  dragTargetY: number;
  dragOffsetX: number;
  dragOffsetY: number;
  armed: boolean;
  wasArmed: boolean;
};

export type CordPoint = {
  x: number;
  y: number;
};

export type CordGeometry = {
  path: string;
  beads: CordPoint[];
  tipX: number;
  tipY: number;
  pendantDeg: number;
};

export const CORD_CLICK_THRESHOLD_PX = 6;
export const CORD_TRIGGER_PULL_PX = 22;
export const CORD_MAX_PULL_DOWN_PX = 58;
export const CORD_MAX_SWAY_X_PX = 38;
export const CORD_BEAD_COUNT = 6;

const REST_LENGTH: Record<CordPlacement, number> = {
  chat: 26,
  auth: 94,
};

// Soft tanh rubber-band scales so pulling feels weighted near limits.
const PULL_DOWN_SCALE_PX = 34;
const PULL_UP_LIMIT_PX = 10;
const PULL_UP_SCALE_PX = 10;
const SWAY_X_SCALE_PX = 28;

// Coupled damped spring parameters (crisp recoil with 2 gentle bounces).
const TIP_SPRING_K = 220;
const TIP_DAMPING = 10.5;
const MID_SPRING_K = 310;
const MID_DAMPING = 13.5;
const MID_BOW_GAIN = 0.018;
const DRAG_FOLLOW_K = 540;
const DRAG_FOLLOW_DAMPING = 38;

// Finial pendulum coupling so the weighted brass/slate pill lags naturally.
const PENDANT_SPRING_K = 96;
const PENDANT_DAMPING = 7.4;
const PENDANT_ACCEL_COUPLING = 0.0055;
const PENDANT_SLOPE_BLEND = 0.72;
const MAX_PENDANT_RAD = 0.62;
const MAX_PENDANT_VEL = 14;

// Mechanical click / breeze impulses.
const SNAP_UP_IMPULSE = 360;
const CLICK_DOWN_IMPULSE = 235;
const CLICK_SWAY_IMPULSE = 36;
const MAX_HOVER_IMPULSE = 55;

// Sleep thresholds for 0% CPU when settled.
const POS_EPS = 0.04;
const VEL_EPS = 0.08;
const ANGLE_EPS = 0.002;
const ANG_VEL_EPS = 0.006;

const MAX_DT = 0.032;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function fmt(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function softClampSigned(delta: number, maxAbs: number, scale: number): number {
  if (scale <= 0 || maxAbs <= 0) return 0;
  return Math.tanh(delta / scale) * maxAbs;
}

function clampDragPoint(
  anchorX: number,
  restLength: number,
  rawX: number,
  rawY: number,
): { x: number; y: number; pullDown: number } {
  const dx = rawX - anchorX;
  const dy = rawY - restLength;

  const clampedDx = softClampSigned(dx, CORD_MAX_SWAY_X_PX, SWAY_X_SCALE_PX);
  const clampedDy =
    dy >= 0
      ? Math.tanh(dy / PULL_DOWN_SCALE_PX) * CORD_MAX_PULL_DOWN_PX
      : -Math.tanh(-dy / PULL_UP_SCALE_PX) * PULL_UP_LIMIT_PX;

  return {
    x: anchorX + clampedDx,
    y: restLength + clampedDy,
    pullDown: Math.max(0, clampedDy),
  };
}

export function createCordState(placement: CordPlacement, anchorX: number): CordState {
  const restLength = REST_LENGTH[placement];
  return {
    placement,
    anchorX,
    anchorY: 0,
    restLength,
    tipX: anchorX,
    tipY: restLength,
    vx: 0,
    vy: 0,
    midX: anchorX,
    midY: restLength * 0.5,
    midVx: 0,
    midVy: 0,
    pendantAngle: 0,
    pendantVel: 0,
    dragging: false,
    dragTargetX: anchorX,
    dragTargetY: restLength,
    dragOffsetX: 0,
    dragOffsetY: 0,
    armed: false,
    wasArmed: false,
  };
}

export function startCordDrag(state: CordState, localX: number, localY: number): void {
  state.dragging = true;
  state.wasArmed = false;
  state.dragOffsetX = localX - state.tipX;
  state.dragOffsetY = localY - state.tipY;
  moveCordDrag(state, localX, localY);
}

export function moveCordDrag(state: CordState, localX: number, localY: number): void {
  const clamped = clampDragPoint(
    state.anchorX,
    state.restLength,
    localX - state.dragOffsetX,
    localY - state.dragOffsetY,
  );
  state.dragTargetX = clamped.x;
  state.dragTargetY = clamped.y;
  state.wasArmed = state.armed;
  state.armed = clamped.pullDown >= CORD_TRIGGER_PULL_PX;
}

export function releaseCordDrag(state: CordState): { triggered: boolean } {
  const triggered = state.armed;
  const dx = state.tipX - state.anchorX;

  state.dragging = false;
  state.armed = false;
  state.wasArmed = false;
  state.dragTargetX = state.anchorX;
  state.dragTargetY = state.restLength;
  state.dragOffsetX = 0;
  state.dragOffsetY = 0;

  if (triggered) {
    state.vy -= SNAP_UP_IMPULSE;
    const lateralRecoil =
      Math.abs(dx) < 1.2 ? 32 : clamp(-dx * 2.4, -85, 85);
    state.vx += lateralRecoil;
    state.midVx -= lateralRecoil * 0.35;
    state.pendantVel += clamp(lateralRecoil * 0.045, -4, 4);
  } else {
    state.vx += clamp(-dx * 1.1, -48, 48);
  }

  return { triggered };
}

export function kickCordClick(state: CordState): void {
  state.vy += CLICK_DOWN_IMPULSE;
  state.vx += CLICK_SWAY_IMPULSE;
  state.midVx -= CLICK_SWAY_IMPULSE * 0.25;
  state.pendantVel += 1.8;
}

export function nudgeCordHover(state: CordState, pointerVx: number): void {
  if (state.dragging) return;
  const impulse = clamp(pointerVx, -MAX_HOVER_IMPULSE, MAX_HOVER_IMPULSE);
  if (Math.abs(impulse) < 2) return;
  state.vx += impulse;
  state.midVx += impulse * 0.45;
  state.pendantVel -= impulse * 0.028;
}

export function stepCordState(
  state: CordState,
  rawDt: number,
): { settled: boolean; pullRatio: number } {
  const dt = clamp(rawDt, 0.001, MAX_DT);
  const restX = state.anchorX;
  const restY = state.restLength;

  const targetX = state.dragging ? state.dragTargetX : restX;
  const targetY = state.dragging ? state.dragTargetY : restY;
  const k = state.dragging ? DRAG_FOLLOW_K : TIP_SPRING_K;
  const d = state.dragging ? DRAG_FOLLOW_DAMPING : TIP_DAMPING;

  const ax = (targetX - state.tipX) * k - state.vx * d;
  const ay = (targetY - state.tipY) * k - state.vy * d;

  state.vx += ax * dt;
  state.vy += ay * dt;
  state.tipX += state.vx * dt;
  state.tipY += state.vy * dt;

  // Mid-chain flexible bow node lags slightly opposite lateral acceleration.
  const linearMidX = (state.anchorX + state.tipX) * 0.5;
  const linearMidY = (state.anchorY + state.tipY) * 0.5;
  const bowOffset = state.dragging ? 0 : clamp(-ax * MID_BOW_GAIN, -8, 8);
  const desiredMidX = linearMidX + bowOffset;
  const desiredMidY = linearMidY;

  const maxMid = (desiredMidX - state.midX) * MID_SPRING_K - state.midVx * MID_DAMPING;
  const mayMid = (desiredMidY - state.midY) * MID_SPRING_K - state.midVy * MID_DAMPING;
  state.midVx += maxMid * dt;
  state.midVy += mayMid * dt;
  state.midX += state.midVx * dt;
  state.midY += state.midVy * dt;

  // Finial hangs tangent to the lower half of the chain plus inertial swing.
  const segDx = state.tipX - state.midX;
  const segDy = Math.max(8, state.tipY - state.midY);
  const slopeAngle = Math.atan2(segDx, segDy) * -PENDANT_SLOPE_BLEND;
  const angAcc =
    (slopeAngle - state.pendantAngle) * PENDANT_SPRING_K -
    state.pendantVel * PENDANT_DAMPING -
    ax * PENDANT_ACCEL_COUPLING;

  state.pendantVel = clamp(state.pendantVel + angAcc * dt, -MAX_PENDANT_VEL, MAX_PENDANT_VEL);
  state.pendantAngle = clamp(
    state.pendantAngle + state.pendantVel * dt,
    -MAX_PENDANT_RAD,
    MAX_PENDANT_RAD,
  );

  const pullRatio = clamp((state.tipY - restY) / CORD_TRIGGER_PULL_PX, 0, 1.5);

  if (state.dragging) {
    return { settled: false, pullRatio };
  }

  const isSettled =
    Math.abs(state.tipX - restX) < POS_EPS &&
    Math.abs(state.tipY - restY) < POS_EPS &&
    Math.abs(state.vx) < VEL_EPS &&
    Math.abs(state.vy) < VEL_EPS &&
    Math.abs(state.midX - restX) < POS_EPS &&
    Math.abs(state.midY - restY * 0.5) < POS_EPS &&
    Math.abs(state.midVx) < VEL_EPS &&
    Math.abs(state.midVy) < VEL_EPS &&
    Math.abs(state.pendantAngle) < ANGLE_EPS &&
    Math.abs(state.pendantVel) < ANG_VEL_EPS;

  if (isSettled) {
    state.tipX = restX;
    state.tipY = restY;
    state.vx = 0;
    state.vy = 0;
    state.midX = restX;
    state.midY = restY * 0.5;
    state.midVx = 0;
    state.midVy = 0;
    state.pendantAngle = 0;
    state.pendantVel = 0;
    return { settled: true, pullRatio: 0 };
  }

  return { settled: false, pullRatio };
}

function quadPoint(
  t: number,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
): CordPoint {
  const mt = 1 - t;
  return {
    x: mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
    y: mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
  };
}

export function sampleCordGeometry(state: CordState): CordGeometry {
  // Derive quadratic control point so the spline passes smoothly through midX/midY at t = 0.5.
  const ctrlX = 2 * state.midX - 0.5 * (state.anchorX + state.tipX);
  const ctrlY = 2 * state.midY - 0.5 * (state.anchorY + state.tipY);

  const path = `M ${fmt(state.anchorX)} ${fmt(state.anchorY)} Q ${fmt(ctrlX)} ${fmt(ctrlY)} ${fmt(state.tipX)} ${fmt(state.tipY)}`;

  const beads: CordPoint[] = [];
  for (let i = 1; i <= CORD_BEAD_COUNT; i += 1) {
    const t = i / (CORD_BEAD_COUNT + 1);
    beads.push(
      quadPoint(t, state.anchorX, state.anchorY, ctrlX, ctrlY, state.tipX, state.tipY),
    );
  }

  const pendantDeg = (state.pendantAngle * 180) / Math.PI;

  return {
    path,
    beads,
    tipX: state.tipX,
    tipY: state.tipY,
    pendantDeg,
  };
}
