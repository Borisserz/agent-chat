import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addSnowBurst,
  createSnowWorld,
  resizeSnowWorld,
  setSnowIntensity,
  setSnowPointer,
  SNOW_BURST_EVENT,
  stepSnowWorld,
  targetFlakeCount,
} from "../src/shared/winter/snowEngine.ts";

function makeRng(seed = 123456789): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("shared/winter/snowEngine", () => {
  it("exports stable burst event name and scales flake counts by intensity", () => {
    assert.equal(SNOW_BURST_EVENT, "agent-chat:snow-burst");

    const light = targetFlakeCount(1440, 900, "light");
    const medium = targetFlakeCount(1440, 900, "medium");
    const blizzard = targetFlakeCount(1440, 900, "blizzard");

    assert.ok(light >= 32 && light <= 45, `light count out of range: ${light}`);
    assert.ok(medium >= 65 && medium <= 90, `medium count out of range: ${medium}`);
    assert.ok(blizzard >= 120 && blizzard <= 160, `blizzard count out of range: ${blizzard}`);
    assert.ok(light < medium && medium < blizzard);

    const rng = makeRng(42);
    const world = createSnowWorld(1440, 900, "light", rng);
    assert.equal(world.flakes.length, light);

    const depths = new Set(world.flakes.map((f) => f.depth));
    assert.ok(depths.has(0) && depths.has(1) && depths.has(2), "must include all 3 parallax depth planes");

    setSnowIntensity(world, "blizzard", rng);
    assert.equal(world.flakes.length, blizzard);

    setSnowIntensity(world, "medium", rng);
    assert.equal(world.flakes.length, medium);

    resizeSnowWorld(world, 640, 480, rng);
    assert.equal(world.flakes.length, targetFlakeCount(640, 480, "medium"));
  });

  it("wraps flakes cleanly across horizontal and vertical bounds during simulation", () => {
    const rng = makeRng(7);
    const world = createSnowWorld(800, 600, "medium", rng);

    world.flakes[0].x = 823;
    world.flakes[0].vx = 180;
    world.flakes[1].x = -23;
    world.flakes[1].vx = -180;
    world.flakes[2].y = 623;
    world.flakes[2].vy = 140;

    stepSnowWorld(world, 0.04, rng);

    assert.ok(world.flakes[0].x < 100, `expected horizontal wrap right->left, got ${world.flakes[0].x}`);
    assert.ok(world.flakes[1].x > 700, `expected horizontal wrap left->right, got ${world.flakes[1].x}`);
    assert.ok(world.flakes[2].y < 0, `expected vertical wrap bottom->top, got ${world.flakes[2].y}`);
  });

  it("applies aerodynamic pointer wake repulsion around cursor within radius", () => {
    const rng = makeRng(99);
    const world = createSnowWorld(1000, 800, "light", rng);

    const nearRight = world.flakes[0];
    nearRight.x = 530;
    nearRight.y = 400;
    nearRight.vx = 0;
    nearRight.depth = 2;

    const farAway = world.flakes[1];
    farAway.x = 900;
    farAway.y = 100;
    farAway.vx = 0;
    farAway.depth = 2;

    setSnowPointer(world, 500, 400, true, 0.016);
    stepSnowWorld(world, 0.03, rng);

    assert.ok(nearRight.vx > 0, `expected flake right of cursor to be repelled right, got vx=${nearRight.vx}`);
    assert.equal(farAway.vx, 0, "flake outside wake radius should receive zero pointer impulse");
  });

  it("emits burst particles, caps total count, moves them, and decays them to zero", () => {
    const rng = makeRng(2026);
    const world = createSnowWorld(1024, 768, "medium", rng);

    addSnowBurst(world, 512, 384, 16, 150, rng);
    assert.equal(world.bursts.length, 16);

    const startX = world.bursts[0].x;
    const startY = world.bursts[0].y;
    const startLife = world.bursts[0].life;

    stepSnowWorld(world, 0.04, rng);
    assert.ok(world.bursts[0].life < startLife, "burst particle life must decrease");
    assert.ok(
      world.bursts[0].x !== startX || world.bursts[0].y !== startY,
      "burst particle must travel on step",
    );

    // Step long enough for every particle to expire completely.
    for (let i = 0; i < 40; i += 1) {
      stepSnowWorld(world, 0.05, rng);
    }
    assert.equal(world.bursts.length, 0);

    // Verify burst particle cap prevents runaway allocations.
    for (let i = 0; i < 10; i += 1) {
      addSnowBurst(world, 200, 200, 40, 120, rng);
    }
    assert.ok(world.bursts.length <= world.maxBursts);
  });
});
