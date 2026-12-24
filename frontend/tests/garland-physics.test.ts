import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSmoothWirePath,
  computeBulbCount,
  createGarlandWorld,
  DRAG_CLICK_THRESHOLD_PX,
  kickGarlandBulb,
  moveRopeDrag,
  releaseRopeDrag,
  RELIGHT_PULL_THRESHOLD_PX,
  resizeGarlandWorld,
  SNOW_SHAKE_PULL_THRESHOLD_PX,
  startRopeDrag,
  stepGarlandWorld,
  triggerGarlandWave,
} from "../src/shared/winter/garlandPhysics.ts";

describe("shared/winter/garlandPhysics", () => {
  it("exports interaction thresholds and initializes catenary nodes within bounds", () => {
    assert.equal(DRAG_CLICK_THRESHOLD_PX, 7);
    assert.equal(SNOW_SHAKE_PULL_THRESHOLD_PX, 34);
    assert.equal(RELIGHT_PULL_THRESHOLD_PX, 88);

    assert.equal(computeBulbCount(200), 9);
    assert.equal(computeBulbCount(1000), 13);
    assert.equal(computeBulbCount(2400), 19);

    const world = createGarlandWorld(1100, 40);
    assert.equal(world.startY, 2);
    assert.equal(world.sag, 16);
    assert.equal(world.nodes.length, computeBulbCount(1100));
    assert.equal(world.dragIndex, null);
    assert.equal(world.dragT, null);

    for (let i = 0; i < world.nodes.length; i += 1) {
      const node = world.nodes[i];
      assert.ok(node.t > 0 && node.t < 1);
      assert.ok(node.restX > 0 && node.restX < world.width);
      assert.ok(node.restY >= world.startY && node.restY <= world.startY + world.sag + 0.01);
      assert.equal(node.x, node.restX);
      assert.equal(node.y, node.restY);
      if (i > 0) {
        assert.ok(node.restX > world.nodes[i - 1].restX, "nodes must be ordered left to right");
      }
    }

    resizeGarlandWorld(world, 600, 36);
    assert.equal(world.width, 600);
    assert.equal(world.nodes.length, computeBulbCount(600));
    for (const node of world.nodes) {
      assert.ok(node.restX > 0 && node.restX < 600);
      assert.ok(node.restY >= world.startY);
    }
  });

  it("drags grabbed node with smooth neighbor falloff, soft clamp, and anchored endpoints", () => {
    const world = createGarlandWorld(1000, 40);
    const midIdx = Math.floor(world.nodes.length / 2);
    const mid = world.nodes[midIdx];

    startRopeDrag(world, mid.restX + 40, mid.restY + 70, midIdx);
    assert.equal(world.dragIndex, midIdx);
    assert.equal(world.dragT, mid.t);

    // Extreme downward and horizontal pull should saturate smoothly rather than exploding.
    moveRopeDrag(world, mid.restX + 800, mid.restY + 900);
    assert.ok(world.dragTargetY - mid.restY <= 148.5, `vertical pull exceeded clamp: ${world.dragTargetY - mid.restY}`);
    assert.ok(world.dragTargetX - mid.restX <= 85.5, `horizontal pull exceeded clamp: ${world.dragTargetX - mid.restX}`);
    assert.ok(world.dragTargetY >= world.startY);

    for (let i = 0; i < 40; i += 1) {
      stepGarlandWorld(world, 0.016, i * 16);
    }

    const grabbedDisp = world.nodes[midIdx].y - world.nodes[midIdx].restY;
    const nearDisp = world.nodes[midIdx - 1].y - world.nodes[midIdx - 1].restY;
    const farDisp = world.nodes[0].y - world.nodes[0].restY;

    assert.ok(grabbedDisp > 120, `expected grabbed node pulled deeply, got ${grabbedDisp}`);
    assert.ok(nearDisp > farDisp && farDisp > 0, `expected smooth monotonic falloff: ${nearDisp} > ${farDisp} > 0`);

    // Pulling far above top edge cannot move nodes above startY = 2.
    moveRopeDrag(world, mid.restX, -300);
    assert.ok(world.dragTargetY >= world.startY);
    for (let i = 0; i < 20; i += 1) {
      stepGarlandWorld(world, 0.016, 800 + i * 16);
    }
    for (const node of world.nodes) {
      assert.ok(node.y >= world.startY, `node lifted above startY: ${node.y}`);
    }

    // SVG endpoints stay strictly pinned at (0, startY) and (width, startY).
    const path = buildSmoothWirePath(world, 0);
    assert.ok(path.startsWith(`M 0 ${world.startY} C `), `unexpected start anchor: ${path.slice(0, 32)}`);
    assert.ok(path.endsWith(` ${world.width} ${world.startY}`), `unexpected end anchor: ${path.slice(-32)}`);
  });

  it("bounces on release, injects coupled bulb angular velocity, and sleeps at rest", () => {
    const world = createGarlandWorld(1000, 40);
    const midIdx = Math.floor(world.nodes.length / 2);
    const mid = world.nodes[midIdx];

    startRopeDrag(world, mid.restX + 60, mid.restY + 110, midIdx);
    for (let i = 0; i < 25; i += 1) {
      stepGarlandWorld(world, 0.016, i * 16);
    }

    const release = releaseRopeDrag(world);
    assert.equal(world.dragIndex, null);
    assert.equal(world.dragT, null);
    assert.equal(release.shouldShakeSnow, true);
    assert.equal(release.shouldRelightAll, true);

    let minOffset = Infinity;
    let maxOffset = -Infinity;
    let peakBulbVel = 0;
    let active = true;
    let frames = 0;

    for (let i = 0; i < 400; i += 1) {
      active = stepGarlandWorld(world, 0.016, 500 + i * 16);
      const dy = world.nodes[midIdx].y - world.nodes[midIdx].restY;
      if (dy < minOffset) minOffset = dy;
      if (dy > maxOffset) maxOffset = dy;
      const absVel = Math.abs(world.nodes[midIdx].bulbVel);
      if (absVel > peakBulbVel) peakBulbVel = absVel;
      frames = i + 1;
      if (!active) break;
    }

    assert.ok(maxOffset > 20, `expected positive pull offset, got ${maxOffset}`);
    assert.ok(minOffset < -2, `expected elastic bounce overshoot above rest, got ${minOffset}`);
    assert.ok(peakBulbVel > 0.5, `expected coupled bulb whip angular velocity, got ${peakBulbVel}`);
    assert.equal(active, false, `expected simulation to settle and return false within ${frames} frames`);

    for (const node of world.nodes) {
      assert.equal(node.x, node.restX);
      assert.equal(node.y, node.restY);
      assert.equal(node.vx, 0);
      assert.equal(node.vy, 0);
      assert.equal(node.bulbAngle, 0);
      assert.equal(node.bulbVel, 0);
      assert.equal(node.glow, 0);
      assert.equal(node.waveStart, 0);
    }
  });

  it("enforces snow-shake and relight thresholds accurately", () => {
    const world = createGarlandWorld(1000, 40);
    const midIdx = Math.floor(world.nodes.length / 2);
    const mid = world.nodes[midIdx];

    // Small drag below both thresholds.
    startRopeDrag(world, mid.restX, mid.restY + 20, midIdx);
    const small = releaseRopeDrag(world);
    assert.ok(small.pullDist < SNOW_SHAKE_PULL_THRESHOLD_PX);
    assert.equal(small.shouldShakeSnow, false);
    assert.equal(small.shouldRelightAll, false);

    // Medium drag shakes snow but does not relight all bulbs.
    startRopeDrag(world, mid.restX, mid.restY + 55, midIdx);
    const medium = releaseRopeDrag(world);
    assert.ok(medium.pullDist >= SNOW_SHAKE_PULL_THRESHOLD_PX);
    assert.ok(medium.pullDist < RELIGHT_PULL_THRESHOLD_PX);
    assert.equal(medium.shouldShakeSnow, true);
    assert.equal(medium.shouldRelightAll, false);

    // Deep drag crosses both thresholds.
    startRopeDrag(world, mid.restX, mid.restY + 180, midIdx);
    const deep = releaseRopeDrag(world);
    assert.ok(deep.pullDist >= RELIGHT_PULL_THRESHOLD_PX);
    assert.equal(deep.shouldShakeSnow, true);
    assert.equal(deep.shouldRelightAll, true);
  });

  it("propagates wave impulses, decays glow, and produces valid cubic Bezier wire paths", () => {
    const world = createGarlandWorld(960, 40);
    kickGarlandBulb(world, 2, 5.5, 1);
    assert.ok(world.nodes[2].bulbVel > 0);
    assert.equal(world.nodes[2].glow, 1);

    triggerGarlandWave(world, 3, 1000, 1);
    assert.ok(world.nodes[3].waveStart < world.nodes[6].waveStart);
    assert.ok(world.nodes[3].vy > 0);

    const activeDuringWave = stepGarlandWorld(world, 0.016, 1050);
    assert.equal(activeDuringWave, true);
    assert.ok(world.nodes[2].glow < 1 && world.nodes[2].glow > 0);

    const path = buildSmoothWirePath(world, 1.2);
    assert.match(path, /^M 0 3\.2( C [-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+)+$/);
    assert.equal(path.includes("NaN"), false);
    assert.equal(path.includes("Infinity"), false);
    // Number of cubic segments equals nodes + 1 (left anchor -> nodes -> right anchor).
    const segmentCount = (path.match(/ C /g) ?? []).length;
    assert.equal(segmentCount, world.nodes.length + 1);
  });
});
