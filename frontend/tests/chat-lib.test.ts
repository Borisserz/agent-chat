import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deriveChatTitle,
  historyInFolder,
  sortFolders,
  toChatMsgs,
  withGeneratingState,
} from "../src/features/chat/lib/chatMappers.ts";
import {
  canConsumeWheelScroll,
  computeScrollGap,
  nextStickOnScroll,
  nextStickOnWheel,
  scrollTopAfterMessageGrowth,
  stepSmoothScroll,
} from "../src/features/chat/lib/chatScroll.ts";
import { estimateChatContext } from "../src/features/chat/lib/contextEstimate.ts";
import { createStreamPacer } from "../src/features/chat/lib/streamPacer.ts";
import { clampMenuPoint } from "../src/features/chat/sidebar/menuPosition.ts";

describe("chat/lib/chatMappers", () => {
  it("maps messages and adds generating state cleanly", () => {
    const msgs = toChatMsgs([{ id: "1", role: "user", text: "Привет" }]);
    assert.deepEqual(msgs, [{ id: "1", role: "user", text: "Привет" }]);

    const pending = withGeneratingState(msgs, true);
    assert.equal(pending.length, 2);
    assert.equal(pending[1].role, "bot");
    assert.equal(pending[1].pending, true);
    assert.equal(pending[1].streaming, true);

    const streamingBot = withGeneratingState(
      [{ id: "b1", role: "bot", text: "Часть" }],
      true,
    );
    assert.equal(streamingBot.length, 1);
    assert.equal(streamingBot[0].pending, false);
    assert.equal(streamingBot[0].streaming, true);
  });

  it("derives chat titles and sorts/filters folders", () => {
    assert.equal(deriveChatTitle("   "), "Новый чат");
    assert.equal(deriveChatTitle("  Привет   мир  "), "Привет мир");
    const long = "а".repeat(60);
    assert.equal(deriveChatTitle(long).endsWith("…"), true);
    assert.equal(deriveChatTitle(long).length, 48);

    const sorted = sortFolders([
      { id: "2", name: "Яблоко", createdAt: 1 },
      { id: "1", name: "Архив", createdAt: 2 },
    ]);
    assert.deepEqual(
      sorted.map((f) => f.name),
      ["Архив", "Яблоко"],
    );

    const filtered = historyInFolder(
      [
        { id: "a", title: "1", savedAt: 1, folderId: "f1" },
        { id: "b", title: "2", savedAt: 2, folderId: "f2" },
      ],
      "f1",
    );
    assert.deepEqual(
      filtered.map((h) => h.id),
      ["a"],
    );
  });
});

describe("chat/lib/chatScroll", () => {
  it("computes scroll gaps and stick transitions", () => {
    assert.equal(
      computeScrollGap({ scrollHeight: 1000, scrollTop: 600, clientHeight: 300 }),
      100,
    );
    assert.equal(nextStickOnWheel(-10, true), false);
    assert.equal(nextStickOnWheel(10, true), true);

    assert.equal(
      nextStickOnScroll(
        true,
        { scrollHeight: 1000, scrollTop: 650, clientHeight: 300 },
        680,
      ).stick,
      false,
    );
    assert.equal(
      nextStickOnScroll(
        false,
        { scrollHeight: 1000, scrollTop: 685, clientHeight: 300 },
        650,
      ).stick,
      true,
    );
  });

  it("pins to bottom or anchors table header and steps smoothly", () => {
    assert.equal(
      scrollTopAfterMessageGrowth({
        scrollTop: 100,
        scrollHeight: 1000,
        clientHeight: 400,
        bottomPad: 80,
        headerTopInView: null,
      }),
      600,
    );
    assert.equal(
      scrollTopAfterMessageGrowth({
        scrollTop: 100,
        scrollHeight: 1000,
        clientHeight: 400,
        bottomPad: 80,
        headerTopInView: 370,
      }),
      150,
    );
    const next = stepSmoothScroll(0, 200, 16);
    assert.ok(next > 0 && next < 200);
    assert.equal(stepSmoothScroll(199.5, 200, 16), 200);
  });

  it("detects when a nested scroll container can consume wheel scroll", () => {
    assert.equal(
      canConsumeWheelScroll({ scrollHeight: 400, scrollTop: 50, clientHeight: 200 }, -12),
      true,
    );
    assert.equal(
      canConsumeWheelScroll({ scrollHeight: 400, scrollTop: 0, clientHeight: 200 }, -12),
      false,
    );
    assert.equal(
      canConsumeWheelScroll({ scrollHeight: 400, scrollTop: 199, clientHeight: 200 }, 12),
      false,
    );
    assert.equal(
      canConsumeWheelScroll({ scrollHeight: 400, scrollTop: 100, clientHeight: 200 }, 12),
      true,
    );
    assert.equal(
      canConsumeWheelScroll({ scrollHeight: 200, scrollTop: 0, clientHeight: 200 }, -12),
      false,
    );
  });
});

describe("chat/lib/contextEstimate & menuPosition", () => {
  it("estimates token ratios and tones", () => {
    assert.equal(estimateChatContext([]).tone, "empty");
    const calm = estimateChatContext([{ id: "1", role: "user", text: "a".repeat(400) }], 1000);
    assert.equal(calm.tokens, 100);
    assert.equal(calm.percent, 10);
    assert.equal(calm.tone, "calm");

    const mid = estimateChatContext([{ id: "1", role: "user", text: "a".repeat(2800) }], 1000);
    assert.equal(mid.tone, "mid");

    const high = estimateChatContext([{ id: "1", role: "user", text: "a".repeat(3600) }], 1000);
    assert.equal(high.tone, "high");

    const cyr = estimateChatContext([{ id: "1", role: "user", text: "а".repeat(260) }], 1000);
    assert.equal(cyr.tokens, 100);

    const withDraft = estimateChatContext([], 1000, "a".repeat(200));
    assert.equal(withDraft.tokens, 50);
    assert.equal(withDraft.tone, "calm");
  });

  it("clamps context menu coordinates inside viewport", () => {
    assert.deepEqual(
      clampMenuPoint(
        { x: 990, y: 790 },
        { width: 200, height: 150 },
        { width: 1000, height: 800 },
        8,
      ),
      { x: 792, y: 642 },
    );
    assert.deepEqual(
      clampMenuPoint(
        { x: -10, y: 2 },
        { width: 200, height: 150 },
        { width: 1000, height: 800 },
        8,
      ),
      { x: 8, y: 8 },
    );
  });
});

describe("chat/lib/streamPacer", () => {
  it("paces normal chunks and flushes cleanly on drain", async () => {
    const ticks: string[] = [];
    const pacer = createStreamPacer({
      tickMs: 5,
      baseChars: 3,
      onTick: (state) => {
        ticks.push(state.text);
      },
    });

    pacer.push("Привет");
    pacer.push(" мир");
    await pacer.drain(200);

    assert.equal(pacer.getReply(), "Привет мир");
    assert.equal(ticks[ticks.length - 1], "Привет мир");
    assert.ok(ticks.length >= 2);
  });

  it("preserves initialText during reconnect replay with small chunks", async () => {
    const ticks: string[] = [];
    const initial = "Привет мир";
    const pacer = createStreamPacer({
      initialText: initial,
      tickMs: 5,
      baseChars: 2,
      onTick: (state) => {
        ticks.push(state.text);
      },
    });

    for (const ch of "Привет мир!") {
      pacer.push(ch);
    }
    await pacer.drain(200);

    assert.ok(ticks.length >= 1);
    assert.ok(
      ticks.every((t) => t.length >= initial.length),
      `Expected no tick shorter than initialText, got: ${JSON.stringify(ticks)}`,
    );
    assert.equal(ticks[ticks.length - 1], "Привет мир!");
  });

  it("preserves initialText during reconnect replay with a single huge chunk", async () => {
    const ticks: string[] = [];
    const initial = "Привет мир";
    const pacer = createStreamPacer({
      initialText: initial,
      tickMs: 5,
      baseChars: 2,
      onTick: (state) => {
        ticks.push(state.text);
      },
    });

    pacer.push("Привет мир, продолжение ответа.");
    await pacer.drain(200);

    assert.ok(ticks.length >= 1);
    assert.ok(
      ticks.every((t) => t.length >= initial.length),
      `Expected no tick shorter than initialText, got: ${JSON.stringify(ticks)}`,
    );
    assert.equal(ticks[ticks.length - 1], "Привет мир, продолжение ответа.");
  });

  it("cancels an active drain immediately when stopped", async () => {
    const ticks: string[] = [];
    const pacer = createStreamPacer({
      tickMs: 50,
      baseChars: 1,
      onTick: (state) => {
        ticks.push(state.text);
      },
    });
    pacer.push("a".repeat(200));
    const started = Date.now();
    const drainPromise = pacer.drain(1500);
    pacer.stop(false);
    await drainPromise;
    assert.ok(Date.now() - started < 200);
    assert.equal(pacer.isStopped(), true);
  });

  it("does not flash back to empty when reconnect replay diverges", async () => {
    const ticks: string[] = [];
    const initial = "Привет мир";
    const pacer = createStreamPacer({
      initialText: initial,
      tickMs: 5,
      baseChars: 2,
      onTick: (state) => {
        ticks.push(state.text);
      },
    });
    pacer.push("Привет другой текст и продолжение");
    await pacer.drain(200);
    assert.ok(ticks.length >= 1);
    assert.ok(ticks.every((t) => t.length >= initial.length));
    assert.equal(ticks[ticks.length - 1], "Привет другой текст и продолжение");
  });

  it("reveals progressively in rAF mode even when rAF passes monotonic timestamps", async () => {
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    const queue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    let fakeFrameTs = 100;

    globalThis.requestAnimationFrame = (cb) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
      queue.delete(id);
    };

    try {
      const ticks: string[] = [];
      const pacer = createStreamPacer({
        tickMs: 10,
        baseChars: 3,
        onTick: (state) => {
          ticks.push(state.text);
        },
      });

      pacer.push("АБВГДЕЖЗИЙКЛМНОП");
      assert.equal(ticks.length, 1);

      await new Promise((r) => setTimeout(r, 25));
      for (const [id, cb] of Array.from(queue.entries())) {
        queue.delete(id);
        fakeFrameTs += 40;
        cb(fakeFrameTs);
      }

      assert.ok(ticks.length >= 2, `Expected progressive rAF reveal, got ${ticks.length} ticks`);
      assert.ok(ticks[ticks.length - 1].length > ticks[0].length);
      pacer.stop(true);
      assert.equal(ticks[ticks.length - 1], "АБВГДЕЖЗИЙКЛМНОП");
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    }
  });
});
