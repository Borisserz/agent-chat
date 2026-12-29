import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatStreamEvent } from "../src/api/sse.ts";
import {
  createChatStreamStore,
  type ChatStreamApi,
  type TurnFinishOutcome,
} from "../src/features/chat/lib/chatStreamStore.ts";
import type { ChatMsg, ChatSendRequest, DocumentPublic } from "../src/types/chat.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function makeHarness(overrides?: {
  api?: Partial<ChatStreamApi>;
  readStream?: (response: Response, onEvent: (event: ChatStreamEvent) => void) => Promise<void>;
  onTurnFinished?: (chatId: string, outcome: TurnFinishOutcome) => void;
}) {
  let activeChatId: string | null = null;
  let activeMsgs: ChatMsg[] = [];
  let draftClears = 0;
  const persisted: Array<{ chatId: string; titleSource?: string }> = [];
  const toasts: Array<{ message: string; tone?: string }> = [];
  const stoppedIds: string[] = [];

  const api: ChatStreamApi = {
    create: async () => ({ id: "new-1" }),
    get: async () => ({ messages: [], generating: false }),
    send: async () => new Response(""),
    stream: async () => new Response(""),
    stop: async (chatId) => {
      stoppedIds.push(chatId);
      return { ok: true, stopped: true };
    },
    remove: async () => undefined,
    ...overrides?.api,
  };

  const store = createChatStreamStore({
    api,
    readStream: overrides?.readStream ?? (async () => {}),
    getActiveChatId: () => activeChatId,
    setActiveChatId: (id) => {
      activeChatId = id;
    },
    getActiveMsgs: () => activeMsgs,
    setActiveMsgs: (next) => {
      activeMsgs = next;
    },
    clearDraft: () => {
      draftClears += 1;
    },
    persistChatTurn: (chatId, titleSource) => {
      persisted.push({ chatId, titleSource });
    },
    refreshHistory: async () => [],
    getMessageMaxLength: () => 4000,
    showToast: (message, tone) => {
      toasts.push({ message, tone });
    },
    onTurnFinished: overrides?.onTurnFinished,
  });

  return {
    store,
    getActiveChatId: () => activeChatId,
    setActiveChatId: (id: string | null) => {
      activeChatId = id;
    },
    getActiveMsgs: () => activeMsgs,
    setActiveMsgs: (msgs: ChatMsg[]) => {
      activeMsgs = msgs;
    },
    getDraftClears: () => draftClears,
    persisted,
    toasts,
    stoppedIds,
  };
}

describe("chat/lib/chatStreamStore", () => {
  it("attach(chatId, initialMsgs) preserves loaded history instead of wiping it", async () => {
    const initial: ChatMsg[] = [
      { id: "u1", role: "user", text: "Привет" },
      { id: "b1", role: "bot", text: "Ответ", pending: false, streaming: true },
    ];
    const h = makeHarness({
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "Ответ продолжается" });
        onEvent({ type: "done" });
      },
    });
    h.setActiveChatId("c1");
    h.setActiveMsgs(initial);

    await h.store.attach("c1", initial);

    assert.equal(h.getActiveMsgs().length, 2);
    assert.equal(h.getActiveMsgs()[0].text, "Привет");
    assert.equal(h.getActiveMsgs()[1].text, "Ответ продолжается");
    assert.equal(h.getActiveMsgs()[1].streaming, false);
    assert.equal(h.store.getBusyChatIds().length, 0);
  });

  it("switching active chat mid-send never corrupts the new chat's messages, draft, or id", async () => {
    const createGate = deferred<{ id: string }>();
    const sendGate = deferred<Response>();
    const h = makeHarness({
      api: {
        create: () => createGate.promise,
        send: () => sendGate.promise,
      },
    });

    const sendPromise = h.store.send("Первый вопрос");
    // User switches to another chat while create() is still pending
    const otherMsgs: ChatMsg[] = [{ id: "ou1", role: "user", text: "Чужой чат" }];
    h.setActiveChatId("other-chat");
    h.setActiveMsgs(otherMsgs);

    createGate.resolve({ id: "created-1" });
    await Promise.resolve();
    await Promise.resolve();

    // Send fails after create()
    sendGate.reject(new Error("boom"));
    await sendPromise;

    assert.equal(h.getActiveChatId(), "other-chat");
    assert.deepEqual(h.getActiveMsgs(), otherMsgs);
    assert.equal(h.getDraftClears(), 0);
    assert.equal(h.toasts.length, 1);
  });

  it("stop() before stream headers or on failed abort recovery clears pending/streaming", async () => {
    const streamGate = deferred<Response | null>();
    let signalRef: AbortSignal | undefined;
    const h = makeHarness({
      api: {
        stream: (_id, signal) => {
          signalRef = signal;
          signal?.addEventListener("abort", () => streamGate.reject(abortError()), { once: true });
          return streamGate.promise;
        },
        get: async () => {
          throw new Error("offline");
        },
      },
    });

    const initial: ChatMsg[] = [
      { id: "u1", role: "user", text: "Q" },
      { id: "b1", role: "bot", text: "", pending: true, streaming: true },
    ];
    h.setActiveChatId("c1");
    h.setActiveMsgs(initial);

    const attachPromise = h.store.attach("c1", initial);
    assert.ok(h.store.getBusyChatIds().includes("c1"));

    h.store.stop("c1");
    assert.equal(signalRef?.aborted, true);
    await attachPromise;

    assert.equal(h.getActiveMsgs()[1].pending, false);
    assert.equal(h.getActiveMsgs()[1].streaming, false);
    assert.equal(h.store.getBusyChatIds().length, 0);
  });

  it("stop(null) and stop(undefined) are no-ops and never stop background chats", async () => {
    const streamGate = deferred<Response>();
    const h = makeHarness({
      readStream: async () => {
        await streamGate.promise;
      },
    });
    h.setActiveChatId("bg");
    const attachPromise = h.store.attach("bg", [{ id: "u1", role: "user", text: "hi" }]);
    await Promise.resolve();

    h.store.stop(null);
    h.store.stop(undefined);

    assert.deepEqual(h.stoppedIds, []);
    assert.deepEqual(h.store.getBusyChatIds(), ["bg"]);

    streamGate.resolve(new Response(""));
    await attachPromise;
    assert.deepEqual(h.store.getBusyChatIds(), []);
  });

  it("stale-run cleanup after detach() does not clobber a fresh attach() on the same chat", async () => {
    const firstGate = deferred<Response>();
    const secondGate = deferred<Response>();
    let callCount = 0;

    const h = makeHarness({
      api: {
        stream: async () => new Response(""),
      },
      readStream: async () => {
        callCount += 1;
        if (callCount === 1) {
          await firstGate.promise;
        } else {
          await secondGate.promise;
        }
      },
    });

    const firstMsgs: ChatMsg[] = [{ id: "u1", role: "user", text: "run 1" }];
    const secondMsgs: ChatMsg[] = [{ id: "u2", role: "user", text: "run 2" }];
    h.setActiveChatId("c1");

    const run1 = h.store.attach("c1", firstMsgs);
    await Promise.resolve();
    h.store.detach("c1");

    const run2 = h.store.attach("c1", secondMsgs);
    await Promise.resolve();

    // Now the detached first run finally settles
    firstGate.resolve(new Response(""));
    await run1;

    // Second run must still be alive, busy, and hold its own messages
    assert.deepEqual(h.store.getBusyChatIds(), ["c1"]);
    assert.equal(h.store.getLiveChat("c1")?.[0]?.text, "run 2");

    secondGate.resolve(new Response(""));
    await run2;
    assert.deepEqual(h.store.getBusyChatIds(), []);
  });

  it("sends attachments with empty prompt and omits document_ids when none are attached", async () => {
    const payloads: ChatSendRequest[] = [];
    const h = makeHarness({
      api: {
        send: async (payload) => {
          payloads.push(payload);
          return new Response("");
        },
      },
    });
    h.setActiveChatId("c-docs");

    const doc: DocumentPublic = {
      id: "doc-42",
      chat_id: "c-docs",
      message_seq: null,
      original_filename: "spec.pdf",
      ext: ".pdf",
      mime_type: "application/pdf",
      size_bytes: 2048,
      status: "ready",
      char_count: 1000,
      token_estimate: 320,
      page_count: 2,
      image_count: 0,
      warnings: [],
      created_at: "2026-01-01T00:00:00Z",
    };

    await h.store.send("", { documentIds: ["doc-42"], attachments: [doc] });
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0], {
      message: "",
      chat_id: "c-docs",
      document_ids: ["doc-42"],
    });
    assert.equal(h.getActiveMsgs()[0].text, "Проанализируй прикреплённые документы.");
    assert.equal(h.getActiveMsgs()[0].attachments?.[0].id, "doc-42");
    assert.equal(h.persisted[0].titleSource, "spec.pdf");

    await h.store.send("Обычный вопрос");
    assert.equal(payloads.length, 2);
    assert.equal("document_ids" in payloads[1], false);
    assert.deepEqual(payloads[1], {
      message: "Обычный вопрос",
      chat_id: "c-docs",
    });
  });

  it("uses natural Russian default prompts for single image, multiple images, and mixed files", async () => {
    const payloads: ChatSendRequest[] = [];
    const h = makeHarness({
      api: {
        send: async (payload) => {
          payloads.push(payload);
          return new Response("");
        },
      },
    });
    h.setActiveChatId("c-vision");

    const img1: DocumentPublic = {
      id: "img-1",
      chat_id: "c-vision",
      message_seq: null,
      original_filename: "shot-1.png",
      ext: ".png",
      mime_type: "image/png",
      size_bytes: 4096,
      status: "ready",
      kind: "image",
      width: 1200,
      height: 800,
      char_count: 0,
      token_estimate: 1000,
      page_count: null,
      image_count: 0,
      warnings: [],
      created_at: "2026-01-01T00:00:00Z",
    };
    const img2: DocumentPublic = { ...img1, id: "img-2", original_filename: "shot-2.webp", ext: ".webp" };
    const doc: DocumentPublic = {
      ...img1,
      id: "doc-1",
      original_filename: "notes.pdf",
      ext: ".pdf",
      mime_type: "application/pdf",
      kind: "document",
      width: null,
      height: null,
    };

    await h.store.send("", { documentIds: ["img-1"], attachments: [img1] });
    assert.equal(payloads[0].message, "");
    assert.equal(h.getActiveMsgs()[0].text, "Опиши и проанализируй прикреплённое изображение.");
    assert.equal(h.persisted[0].titleSource, "shot-1.png");

    await h.store.send("", { documentIds: ["img-1", "img-2"], attachments: [img1, img2] });
    assert.equal(payloads[1].message, "");
    assert.equal(h.getActiveMsgs()[2].text, "Опиши и проанализируй прикреплённые изображения.");

    await h.store.send("", { documentIds: ["img-1", "doc-1"], attachments: [img1, doc] });
    assert.equal(payloads[2].message, "");
    assert.equal(h.getActiveMsgs()[4].text, "Проанализируй прикреплённые файлы.");
  });

  it("defers clearDraft, onSent, and persistChatTurn until POST /api/chat resolves", async () => {
    const sendGate = deferred<Response>();
    let sentChatId: string | null = null;
    const h = makeHarness({
      api: {
        send: () => sendGate.promise,
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "готово" });
        onEvent({ type: "done" });
      },
    });
    h.setActiveChatId("c-defer");

    const sendPromise = h.store.send("Черновик", {
      onSent: (chatId) => {
        sentChatId = chatId;
      },
    });
    await Promise.resolve();
    assert.equal(h.getDraftClears(), 0);
    assert.equal(sentChatId, null);
    assert.equal(h.persisted.length, 0);

    sendGate.resolve(new Response(""));
    await sendPromise;
    assert.equal(h.getDraftClears(), 1);
    assert.equal(sentChatId, "c-defer");
    assert.equal(h.persisted.length, 2);
    assert.equal(h.persisted[0].titleSource, "Черновик");
  });

  it("keeps draft, skips onSent, restores messages, and notifies onSendFailed when POST /api/chat fails", async () => {
    let sentCalled = false;
    let failedChatId: string | null = null;
    const h = makeHarness({
      api: {
        send: async () => {
          throw new Error("network down");
        },
      },
    });
    h.setActiveChatId("c-fail");
    const existing: ChatMsg[] = [{ id: "u0", role: "user", text: "Ранее" }];
    h.setActiveMsgs(existing);

    await h.store.send("Новый", {
      ensureChatId: async () => "c-fail",
      onSent: () => {
        sentCalled = true;
      },
      onSendFailed: (chatId) => {
        failedChatId = chatId;
      },
    });

    assert.equal(h.getDraftClears(), 0);
    assert.equal(sentCalled, false);
    assert.equal(failedChatId, "c-fail");
    assert.equal(h.persisted.length, 0);
    assert.deepEqual(h.getActiveMsgs(), existing);
    assert.equal(h.toasts.length, 1);
  });

  it("uses shared ensureChatId and forwards SSE done token usage", async () => {
    let createCalls = 0;
    let ensureCalls = 0;
    let reportedUsage: { chatId: string; tokens: number } | null = null;
    const h = makeHarness({
      api: {
        create: async () => {
          createCalls += 1;
          return { id: "should-not-create" };
        },
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "ok" });
        onEvent({ type: "done", prompt_tokens: 1234, total_tokens: 1500 });
      },
    });

    await h.store.send("Привет", {
      ensureChatId: async () => {
        ensureCalls += 1;
        h.setActiveChatId("shared-1");
        return "shared-1";
      },
      onUsage: (chatId, tokens) => {
        reportedUsage = { chatId, tokens };
      },
    });

    assert.equal(createCalls, 0);
    assert.equal(ensureCalls, 1);
    assert.deepEqual(reportedUsage, { chatId: "shared-1", tokens: 1234 });
  });

  it("treats premature SSE EOF as interrupted: resyncs completed reply or surfaces retryable error", async () => {
    const hSync = makeHarness({
      api: {
        get: async () => ({
          messages: [
            { id: "u1", role: "user", text: "Q" },
            { id: "b1", role: "bot", text: "Полный ответ из БД" },
          ],
          generating: false,
        }),
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "Часть" });
      },
    });
    hSync.setActiveChatId("c-sync");
    await hSync.store.send("Q");
    assert.equal(hSync.getActiveMsgs()[1].text, "Полный ответ из БД");
    assert.equal(hSync.getActiveMsgs()[1].error, undefined);
    assert.equal(Boolean(hSync.getActiveMsgs()[1].streaming), false);

    const hErr = makeHarness({
      api: {
        get: async () => ({
          messages: [{ id: "u1", role: "user", text: "Q" }],
          generating: true,
        }),
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "Обрезано" });
      },
    });
    hErr.setActiveChatId("c-err");
    await hErr.store.send("Q");
    assert.equal(hErr.getActiveMsgs()[1].streaming, false);
    assert.equal(hErr.getActiveMsgs()[1].pending, false);
    assert.match(hErr.getActiveMsgs()[1].error ?? "", /прервано/i);
  });

  it("marks isChatBusy synchronously during send and rolls back messages before onSendFailed", async () => {
    const sendGate = deferred<Response>();
    let observedBusyDuringSend = false;
    let msgsInsideOnSendFailed: ChatMsg[] | null = null;
    let remainingInsideOnSendFailed: number | undefined;

    const h = makeHarness({
      api: {
        send: () => {
          observedBusyDuringSend = h.store.isChatBusy("eph-1");
          return sendGate.promise;
        },
      },
    });

    const sendPromise = h.store.send("Первый", {
      ensureChatId: async () => {
        h.setActiveChatId("eph-1");
        return "eph-1";
      },
      onSendFailed: (_chatId, info) => {
        msgsInsideOnSendFailed = h.getActiveMsgs();
        remainingInsideOnSendFailed = info?.remainingMessages;
      },
    });

    await Promise.resolve();
    assert.equal(observedBusyDuringSend, true);
    assert.equal(h.store.isChatBusy("eph-1"), true);

    sendGate.reject(new Error("boom"));
    await sendPromise;

    assert.equal(h.store.isChatBusy("eph-1"), false);
    assert.deepEqual(msgsInsideOnSendFailed, []);
    assert.equal(remainingInsideOnSendFailed, 0);
  });

  it("fires onTurnFinished with exact outcome after clearing busy state (done, aborted, error, and skips on detach)", async () => {
    const events: Array<{ chatId: string; outcome: TurnFinishOutcome; busyDuringCallback: boolean }> = [];
    let followUpSent = false;

    const hDone = makeHarness({
      api: {
        send: async (payload) => {
          if (payload.message === "Второй") followUpSent = true;
          return new Response("");
        },
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "ok" });
        onEvent({ type: "done" });
      },
      onTurnFinished: (chatId, outcome) => {
        events.push({ chatId, outcome, busyDuringCallback: hDone.store.isChatBusy(chatId) });
        if (outcome === "done" && !followUpSent) {
          void hDone.store.send("Второй", { preserveDraft: true });
        }
      },
    });
    hDone.setActiveChatId("c-q");
    await hDone.store.send("Первый");
    await Promise.resolve();
    assert.equal(events[0].outcome, "done");
    assert.equal(events[0].busyDuringCallback, false);
    assert.equal(followUpSent, true);

    const abortOutcomes: TurnFinishOutcome[] = [];
    const streamGate = deferred<void>();
    const hAbort = makeHarness({
      readStream: async () => streamGate.promise,
      onTurnFinished: (_chatId, outcome) => {
        abortOutcomes.push(outcome);
      },
    });
    hAbort.setActiveChatId("c-abort");
    const abortSend = hAbort.store.send("Стоп");
    await Promise.resolve();
    hAbort.store.stop("c-abort");
    streamGate.reject(abortError());
    await abortSend;
    assert.deepEqual(abortOutcomes, ["aborted"]);

    const errOutcomes: TurnFinishOutcome[] = [];
    const hErr = makeHarness({
      readStream: async (_res, onEvent) => {
        onEvent({ type: "error", detail: "fail" });
      },
      onTurnFinished: (_chatId, outcome) => {
        errOutcomes.push(outcome);
      },
    });
    hErr.setActiveChatId("c-err");
    await hErr.store.send("Ошибка");
    assert.deepEqual(errOutcomes, ["error"]);

    const detachOutcomes: TurnFinishOutcome[] = [];
    const detachGate = deferred<void>();
    const hDetach = makeHarness({
      readStream: async () => detachGate.promise,
      onTurnFinished: (_chatId, outcome) => {
        detachOutcomes.push(outcome);
      },
    });
    hDetach.setActiveChatId("c-detach");
    const detachSend = hDetach.store.send("Уйти");
    await Promise.resolve();
    hDetach.store.detach("c-detach");
    detachGate.reject(abortError());
    await detachSend;
    assert.deepEqual(detachOutcomes, []);
  });

  it("attach forwards done token usage to onUsage callback", async () => {
    const received: Array<{ chatId: string; tokens: number }> = [];
    const h = makeHarness({
      api: {
        stream: async () => new Response(""),
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "Готово" });
        onEvent({ type: "done", prompt_tokens: 1420, total_tokens: 1500 });
      },
    });
    h.setActiveChatId("c-reload");
    await h.store.attach(
      "c-reload",
      [{ id: "u1", role: "user", text: "Привет" }],
      {
        onUsage: (chatId, tokens) => {
          received.push({ chatId, tokens });
        },
      },
    );
    assert.deepEqual(received, [{ chatId: "c-reload", tokens: 1420 }]);
  });
});
