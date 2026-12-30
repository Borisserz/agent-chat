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
import {
  estimateChatContext,
  estimateMeasuredPromptTokens,
  estimateTextTokens,
  projectContextTokens,
  turnDocumentBudget,
} from "../src/features/chat/lib/contextEstimate.ts";
import {
  countActiveAttachments,
  effectiveDocumentContextBudget,
  getActiveVisionImageIds,
  isRetryableUploadError,
  normalizeClipboardImageFile,
  partitionValidUploadFiles,
  patchPendingSlot,
  removePendingSlot,
  resolveUploadLimits,
  restorePendingSlot,
  summarizeDocumentContext,
  validateUploadFile,
  type PendingAttachment,
} from "../src/features/chat/lib/documents.ts";
import { ApiError } from "../src/core/errors.ts";
import { createStreamPacer } from "../src/features/chat/lib/streamPacer.ts";
import { clampMenuPoint } from "../src/features/chat/sidebar/menuPosition.ts";
import type { DocumentPublic } from "../src/types/chat.ts";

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

  it("counts table digits and punctuation densely and leaves room for history", () => {
    assert.equal(estimateTextTokens("1234"), 4);
    assert.equal(estimateTextTokens("| 12 |"), 5);
    assert.equal(turnDocumentBudget(24_000, 40_000, 0, 0), 24_000);
    assert.equal(turnDocumentBudget(24_000, 40_000, 20_000, 2), 15_840);
    assert.equal(turnDocumentBudget(24_000, 40_000, 39_000, 10), 0);
  });

  it("keeps the provider prompt count when the local history estimate is higher", () => {
    const msgs = [
      { id: "1", role: "user" as const, text: "а".repeat(260) },
      { id: "2", role: "bot" as const, text: "ответ" },
    ];
    const baseline = estimateMeasuredPromptTokens(msgs);
    assert.equal(baseline, 100);
    assert.equal(projectContextTokens(31249, 44225, 40000), 35474);
    assert.equal(projectContextTokens(31249, 40000, 40000), 31249);
    assert.equal(projectContextTokens(null, 44225, 40000), 44225);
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

describe("chat/lib/documents wave-1 helpers", () => {
  const baseDoc = (overrides: Partial<DocumentPublic>): DocumentPublic => ({
    id: "d1",
    chat_id: "c1",
    message_seq: null,
    original_filename: "file.pdf",
    ext: ".pdf",
    mime_type: "application/pdf",
    size_bytes: 100,
    status: "ready",
    kind: "document",
    char_count: 0,
    token_estimate: 500,
    page_count: 1,
    image_count: 0,
    warnings: [],
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  });

  it("clamps effectiveDocumentContextBudget to 60% of model context window", () => {
    assert.equal(effectiveDocumentContextBudget(24_000, 100_000), 24_000);
    assert.equal(effectiveDocumentContextBudget(24_000, 30_000), 18_000);
    assert.equal(effectiveDocumentContextBudget(24_000, 0), 0);
  });

  it("aligns vision image selection with backend image_budget when text docs exist", () => {
    const doc = baseDoc({ id: "t1", kind: "document", token_estimate: 400 });
    const imgOld = baseDoc({
      id: "i1",
      kind: "image",
      ext: ".png",
      mime_type: "image/png",
      token_estimate: 1500,
      message_seq: 0,
      created_at: "2026-01-01T00:00:00Z",
    });
    const imgNew = baseDoc({
      id: "i2",
      kind: "image",
      ext: ".png",
      mime_type: "image/png",
      token_estimate: 1500,
      message_seq: 1,
      created_at: "2026-01-02T00:00:00Z",
    });
    // maxDocTokens=3000 with text doc => image_budget = 3000 - min(1000, 1000) = 2000 -> only newest fits
    const active = getActiveVisionImageIds([doc, imgOld, imgNew], 4, 3000);
    assert.deepEqual([...active], ["i2"]);

    const summary = summarizeDocumentContext([doc, imgOld, imgNew], 3000, 4);
    assert.equal(summary.rawTotal, 1900);
    assert.equal(summary.cappedTotal, 1900);
    assert.equal(summary.isTruncated, false);
    assert.equal(summary.fillPct, 63);
    assert.equal(summary.meterTone, "calm");
  });

  it("classifies permanent document error codes as non-retryable and blocks macro formats explicitly", () => {
    const permanentCodes = [
      "file_too_large",
      "unsupported_format",
      "macro_blocked",
      "excel_too_large",
      "too_many_pages",
      "scanned_pdf",
      "encrypted_pdf",
      "archive_limit",
      "empty_document",
      "invalid_encoding",
      "chat_file_limit",
    ];
    for (const code of permanentCodes) {
      assert.equal(isRetryableUploadError(new ApiError(400, "err", null, code)), false, code);
    }
    assert.equal(isRetryableUploadError(new ApiError(413, "too big")), false);
    assert.equal(isRetryableUploadError(new ApiError(502, "gateway")), true);
    assert.equal(isRetryableUploadError(new ApiError(500, "tmp", null, "conversion_timeout")), true);

    const limits = resolveUploadLimits({});
    assert.match(
      validateUploadFile({ name: "budget.xlsm", size: 1024 }, 0, limits) ?? "",
      /макросами/,
    );
    assert.match(
      validateUploadFile({ name: "report.docm", size: 1024 }, 0, limits) ?? "",
      /макросами/,
    );
  });

  it("supports unique suffix in normalizeClipboardImageFile to prevent multi-paste collisions", () => {
    const fixedNow = new Date(2026, 11, 23, 9, 5, 7);
    const a = normalizeClipboardImageFile(
      new File([new Uint8Array([1])], "image.png", { type: "image/png" }),
      fixedNow,
      1,
    );
    const b = normalizeClipboardImageFile(
      new File([new Uint8Array([2])], "image.png", { type: "image/png" }),
      fixedNow,
      2,
    );
    assert.equal(a.name, "image-09-05-07-1.png");
    assert.equal(b.name, "image-09-05-07-2.png");
    assert.notEqual(a.name, b.name);
  });

  it("manages pending attachment counts, validation partitioning, and slot transitions", () => {
    const readyDoc = baseDoc({ id: "ready-1" });
    const makeFile = (name: string, size = 128) =>
      new File([new Uint8Array(size)], name, { type: "text/plain" });
    const p1: PendingAttachment = {
      localId: "l1",
      file: makeFile("a.txt"),
      status: "ready",
      doc: readyDoc,
    };
    const p2: PendingAttachment = {
      localId: "l2",
      file: makeFile("b.txt"),
      status: "uploading",
    };
    assert.equal(countActiveAttachments([readyDoc], [p1, p2]), 2);

    const limits = resolveUploadLimits({ upload_max_files_per_chat: 3 });
    const { accepted, errors } = partitionValidUploadFiles(
      [makeFile("c.txt"), makeFile("d.txt")],
      2,
      limits,
    );
    assert.equal(accepted.length, 1);
    assert.equal(errors.length, 1);

    const patched = patchPendingSlot([p1, p2], "l2", { status: "error", error: "fail" });
    assert.equal(patched[1].status, "error");
    const removed = removePendingSlot(patched, "l2");
    assert.equal(removed.length, 1);
    const restored = restorePendingSlot(removed, patched[1], 1);
    assert.equal(restored.length, 2);
    assert.equal(restored[1].localId, "l2");
    // No duplicate restore
    assert.equal(restorePendingSlot(restored, patched[1], 0).length, 2);
  });
});
