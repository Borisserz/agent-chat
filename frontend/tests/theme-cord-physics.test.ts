import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CORD_BEAD_COUNT,
  CORD_MAX_PULL_DOWN_PX,
  CORD_MAX_SWAY_X_PX,
  CORD_TRIGGER_PULL_PX,
  createCordState,
  kickCordClick,
  moveCordDrag,
  nudgeCordHover,
  releaseCordDrag,
  sampleCordGeometry,
  startCordDrag,
  stepCordState,
} from "../src/shared/theme-cord/cordPhysics";

describe("shared/theme-cord/cordPhysics", () => {
  it("initializes distinct rest lengths per placement and produces valid spline geometry", () => {
    const chat = createCordState("chat", 58);
    const auth = createCordState("auth", 58);

    assert.ok(auth.restLength > chat.restLength, "auth cord should hang lower than chat topbar cord");
    assert.equal(chat.tipX, 58);
    assert.equal(chat.tipY, chat.restLength);
    assert.equal(chat.armed, false);

    const geo = sampleCordGeometry(auth);
    assert.equal(geo.beads.length, CORD_BEAD_COUNT);
    assert.match(geo.path, /^M 58 0 Q /);
    for (const bead of geo.beads) {
      assert.ok(bead.y > 0 && bead.y < auth.restLength, "beads must sit along the cord span");
    }
  });

  it("softly clamps drag coordinates via tanh within configured limits", () => {
    const state = createCordState("auth", 58);
    startCordDrag(state, 58, state.restLength);
    moveCordDrag(state, 500, 999);

    assert.ok(state.dragTargetX - state.anchorX <= CORD_MAX_SWAY_X_PX);
    assert.ok(state.dragTargetY - state.restLength <= CORD_MAX_PULL_DOWN_PX);
    assert.equal(state.armed, true);

    moveCordDrag(state, -500, -300);
    assert.ok(state.anchorX - state.dragTargetX <= CORD_MAX_SWAY_X_PX);
    assert.ok(state.dragTargetY < state.restLength);
    assert.equal(state.armed, false);
  });

  it("arms and triggers only when pulled past CORD_TRIGGER_PULL_PX relative to grab point", () => {
    const state = createCordState("chat", 58);

    // Grabbing the lower end of the finial and nudging sideways must not falsely arm.
    const grabY = state.restLength + 20;
    startCordDrag(state, 58, grabY);
    assert.equal(state.armed, false);
    moveCordDrag(state, 84, grabY + 4);
    assert.equal(state.armed, false);
    const pokeRelease = releaseCordDrag(state);
    assert.equal(pokeRelease.triggered, false);

    // Gentle downward tug below threshold does not trigger.
    startCordDrag(state, 58, state.restLength + 10);
    moveCordDrag(state, 58, state.restLength + 10 + CORD_TRIGGER_PULL_PX * 0.45);
    assert.equal(state.armed, false);
    const gentleRelease = releaseCordDrag(state);
    assert.equal(gentleRelease.triggered, false);

    // Pull well past threshold arms and fires snap recoil on release.
    startCordDrag(state, 58, state.restLength + 10);
    moveCordDrag(state, 58, state.restLength + 10 + CORD_TRIGGER_PULL_PX * 2.2);
    assert.equal(state.armed, true);
    const triggerRelease = releaseCordDrag(state);
    assert.equal(triggerRelease.triggered, true);
    assert.equal(state.armed, false);
    assert.equal(state.dragging, false);
    assert.ok(state.vy < -100, "snap release should recoil upward");
  });

  it("imparts bounded motion on click kick and hover nudge and ignores hover while dragging", () => {
    const state = createCordState("auth", 58);
    kickCordClick(state);
    assert.ok(state.vy > 0);
    assert.ok(state.vx !== 0);

    const beforeDragVx = state.vx;
    startCordDrag(state, 58, state.restLength + 30);
    nudgeCordHover(state, 999);
    assert.equal(state.vx, beforeDragVx, "hover breeze must not fight active drag");
    releaseCordDrag(state);

    nudgeCordHover(state, 40);
    let settled = false;
    for (let i = 0; i < 600; i += 1) {
      const step = stepCordState(state, 1 / 60);
      if (step.settled) {
        settled = true;
        break;
      }
    }
    assert.equal(settled, true, "physics must sleep cleanly to 0% CPU");
    assert.equal(state.tipX, state.anchorX);
    assert.equal(state.tipY, state.restLength);
    assert.equal(state.pendantAngle, 0);
  });

  it("settles cleanly after a full snap-back release", () => {
    const state = createCordState("auth", 58);
    startCordDrag(state, 58, state.restLength);
    moveCordDrag(state, 92, state.restLength + 54);
    for (let i = 0; i < 20; i += 1) {
      stepCordState(state, 1 / 60);
    }
    const { triggered } = releaseCordDrag(state);
    assert.equal(triggered, true);

    let settled = false;
    for (let i = 0; i < 600; i += 1) {
      if (stepCordState(state, 1 / 60).settled) {
        settled = true;
        break;
      }
    }
    assert.equal(settled, true);
  });
});
