import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createChatStreamStore } from "../src/features/chat/lib/chatStreamStore.ts";
import {
  clearAllChatDrafts,
  clearAllChatQuotes,
  clearChatDraft,
  clearChatQuote,
  loadChatDraft,
  loadChatQuote,
  migrateChatDraft,
  NEW_CHAT_DRAFT_KEY,
  resolveDraftKey,
  saveChatDraft,
  saveChatQuote,
  type DraftStorageLike,
} from "../src/features/chat/lib/draftStorage.ts";
import {
  appendQuoteToDraft,
  appendReusePrompt,
  composeMessageWithQuote,
  computeQuotePopoverCoords,
  formatAsBlockquote,
  formatUserFoldPreview,
  mergeQueuedIntoDraft,
  parseUserMessageSegments,
} from "../src/features/chat/lib/quoteText.ts";
import {
  findTextMatches,
  formatMatchCounter,
  indexOfMatchInMessage,
  stepMatchIndex,
} from "../src/features/chat/lib/threadFind.ts";
import type { ChatMsg, ChatSendRequest } from "../src/types/chat.ts";

function makeMemoryStorage(): { storage: DraftStorageLike; raw: Map<string, string> } {
  const raw = new Map<string, string>();
  const storage: DraftStorageLike = {
    getItem: (key) => raw.get(key) ?? null,
    setItem: (key, value) => {
      raw.set(key, value);
    },
    removeItem: (key) => {
      raw.delete(key);
    },
  };
  return { storage, raw };
}

describe("features/chat/lib/draftStorage", () => {
  it("resolves null/empty chatId to __new__ and isolates drafts per chatId", () => {
    assert.equal(resolveDraftKey(null), NEW_CHAT_DRAFT_KEY);
    assert.equal(resolveDraftKey(undefined), NEW_CHAT_DRAFT_KEY);
    assert.equal(resolveDraftKey("   "), NEW_CHAT_DRAFT_KEY);
    assert.equal(resolveDraftKey("chat-a"), "chat-a");

    const { storage } = makeMemoryStorage();
    assert.equal(saveChatDraft(null, "Новый черновик ", { storage }), true);
    assert.equal(saveChatDraft("chat-a", "Черновик А", { storage }), true);
    assert.equal(saveChatDraft("chat-b", "Черновик Б", { storage }), true);

    assert.equal(loadChatDraft(null, { storage }), "Новый черновик ");
    assert.equal(loadChatDraft("chat-a", { storage }), "Черновик А");
    assert.equal(loadChatDraft("chat-b", { storage }), "Черновик Б");
    assert.equal(loadChatDraft("chat-c", { storage }), "");
  });

  it("clears empty or whitespace-only drafts and deletes storage entry when map empties", () => {
    const { storage, raw } = makeMemoryStorage();
    saveChatDraft("chat-a", "Текст", { storage });
    assert.equal(raw.size, 1);

    saveChatDraft("chat-a", "   \n\t ", { storage });
    assert.equal(loadChatDraft("chat-a", { storage }), "");
    assert.equal(raw.size, 0);

    saveChatDraft("chat-b", "Ещё текст", { storage });
    clearChatDraft("chat-b", { storage });
    assert.equal(loadChatDraft("chat-b", { storage }), "");
    assert.equal(raw.size, 0);
  });

  it("migrates __new__ draft to created chat without leaving ghost entries and scopes by userId", () => {
    const { storage } = makeMemoryStorage();
    saveChatDraft(null, "Первый запрос", { userId: "u1", storage });
    saveChatDraft(null, "Другой пользователь", { userId: "u2", storage });

    assert.equal(migrateChatDraft(null, "chat-42", { userId: "u1", storage }), true);
    assert.equal(loadChatDraft(null, { userId: "u1", storage }), "");
    assert.equal(loadChatDraft("chat-42", { userId: "u1", storage }), "Первый запрос");
    assert.equal(loadChatDraft(null, { userId: "u2", storage }), "Другой пользователь");

    clearAllChatDrafts({ userId: "u1", storage });
    assert.equal(loadChatDraft("chat-42", { userId: "u1", storage }), "");
    assert.equal(loadChatDraft(null, { userId: "u2", storage }), "Другой пользователь");
  });

  it("handles null, corrupt, and throwing storage backends safely", () => {
    assert.equal(loadChatDraft("chat-a", { storage: null }), "");
    assert.equal(saveChatDraft("chat-a", "abc", { storage: null }), false);
    assert.equal(migrateChatDraft(null, "chat-a", { storage: null }), false);

    const { storage, raw } = makeMemoryStorage();
    raw.set("agentChat.chatDrafts", "{broken json");
    assert.equal(loadChatDraft("chat-a", { storage }), "");
    raw.set("agentChat.chatDrafts", JSON.stringify(["not-an-object"]));
    assert.equal(loadChatDraft("chat-a", { storage }), "");

    const throwingStorage: DraftStorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    assert.equal(loadChatDraft("chat-a", { storage: throwingStorage }), "");
    assert.equal(saveChatDraft("chat-a", "abc", { storage: throwingStorage }), false);
    assert.equal(clearChatDraft("chat-a", { storage: throwingStorage }), true);
    assert.equal(clearAllChatDrafts({ storage: throwingStorage }), false);
  });

  it("persists and isolates pending quotes per chatId and userId", () => {
    const { storage, raw } = makeMemoryStorage();
    assert.equal(saveChatQuote(null, "  Цитата для нового\r\nчата  ", { userId: "u1", storage }), true);
    assert.equal(saveChatQuote("chat-a", "Цитата А", { userId: "u1", storage }), true);
    assert.equal(saveChatQuote("chat-a", "Цитата другого", { userId: "u2", storage }), true);

    assert.equal(loadChatQuote(null, { userId: "u1", storage }), "Цитата для нового\nчата");
    assert.equal(loadChatQuote("chat-a", { userId: "u1", storage }), "Цитата А");
    assert.equal(loadChatQuote("chat-b", { userId: "u1", storage }), "");
    assert.equal(loadChatQuote("chat-a", { userId: "u2", storage }), "Цитата другого");

    clearChatQuote("chat-a", { userId: "u1", storage });
    assert.equal(loadChatQuote("chat-a", { userId: "u1", storage }), "");
    assert.equal(loadChatQuote(null, { userId: "u1", storage }), "Цитата для нового\nчата");

    clearAllChatQuotes({ userId: "u1", storage });
    assert.equal(loadChatQuote(null, { userId: "u1", storage }), "");
    assert.equal(loadChatQuote("chat-a", { userId: "u2", storage }), "Цитата другого");

    clearAllChatQuotes({ userId: "u2", storage });
    assert.equal(raw.size, 0);
  });
});

describe("features/chat/lib/quoteText", () => {
  it("formats single-line, multi-line, and multi-paragraph selections as Markdown blockquotes", () => {
    assert.equal(formatAsBlockquote("   "), "");
    assert.equal(formatAsBlockquote("  Привет мир  "), "> Привет мир\n\n");
    assert.equal(
      formatAsBlockquote("\n  строка 1\r\nстрока 2\n\n"),
      "> строка 1\n> строка 2\n\n",
    );
    assert.equal(
      formatAsBlockquote("Абзац 1\n\nАбзац 2"),
      "> Абзац 1\n>\n> Абзац 2\n\n",
    );
  });

  it("appends quotes cleanly to empty and non-empty drafts", () => {
    assert.equal(appendQuoteToDraft("", "Цитата"), "> Цитата\n\n");
    assert.equal(appendQuoteToDraft("   ", "Цитата"), "> Цитата\n\n");
    assert.equal(
      appendQuoteToDraft("Мой вопрос   \n", "Строка 1\nСтрока 2"),
      "Мой вопрос\n\n> Строка 1\n> Строка 2\n\n",
    );
    assert.equal(appendQuoteToDraft("Остаётся", "   "), "Остаётся");
  });

  it("merges queued turns into empty or non-empty drafts without dropping user input", () => {
    assert.deepEqual(
      mergeQueuedIntoDraft("", "", { draft: "Отложенный вопрос", quote: "Цитата" }),
      { draft: "Отложенный вопрос", quote: "Цитата" },
    );
    assert.deepEqual(
      mergeQueuedIntoDraft("Уже пишу", "Текущая цитата", {
        draft: "Отложенный",
        quote: "Старая цитата",
      }),
      { draft: "Уже пишу\n\n> Старая цитата\n\nОтложенный", quote: "Текущая цитата" },
    );
    assert.deepEqual(
      mergeQueuedIntoDraft("Уже пишу", "", { draft: "Уже пишу", quote: "" }),
      { draft: "Уже пишу", quote: "" },
    );
  });

  it("composes pinned quote with draft text cleanly on send", () => {
    assert.equal(composeMessageWithQuote("", "Привет"), "Привет");
    assert.equal(composeMessageWithQuote("   \n ", "Привет"), "Привет");
    assert.equal(
      composeMessageWithQuote("Цитата из ответа", "  Мой вопрос  "),
      "> Цитата из ответа\n\nМой вопрос",
    );
    assert.equal(
      composeMessageWithQuote("Строка 1\r\nСтрока 2", "Поясни"),
      "> Строка 1\n> Строка 2\n\nПоясни",
    );
    assert.equal(composeMessageWithQuote("Только цитата", "   "), "> Только цитата");
  });

  it("guards reuse-prompt against silently destroying existing different draft", () => {
    assert.equal(appendReusePrompt("", "Старый запрос"), "Старый запрос");
    assert.equal(appendReusePrompt("   ", "Старый запрос"), "Старый запрос");
    assert.equal(appendReusePrompt("Старый запрос", "Старый запрос"), "Старый запрос");
    assert.equal(
      appendReusePrompt("Уже пишу новый текст\n", "Старый запрос"),
      "Уже пишу новый текст\n\nСтарый запрос",
    );
  });

  it("positions quote popover above selection, flips below near top, and clamps horizontally", () => {
    const containerRect = { top: 48, bottom: 700, left: 260, right: 1200 };
    const viewport = { width: 1280, height: 800 };
    const popoverSize = { width: 112, height: 30 };

    const above = computeQuotePopoverCoords({
      selectionRect: { top: 240, bottom: 260, left: 500, width: 100 },
      containerRect,
      viewport,
      popoverSize,
    });
    assert.equal(above.placement, "above");
    assert.equal(above.top, 202);
    assert.equal(above.left, 494);

    const flipped = computeQuotePopoverCoords({
      selectionRect: { top: 55, bottom: 75, left: 262, width: 20 },
      containerRect,
      viewport,
      popoverSize,
    });
    assert.equal(flipped.placement, "below");
    assert.equal(flipped.top, 83);
    assert.equal(flipped.left, 268);
  });

  it("prefers below placement when preferBelow is set and flips above near bottom edge", () => {
    const containerRect = { top: 48, bottom: 700, left: 0, right: 390 };
    const viewport = { width: 390, height: 800 };
    const popoverSize = { width: 112, height: 30 };

    const below = computeQuotePopoverCoords({
      selectionRect: { top: 240, bottom: 260, left: 100, width: 100 },
      containerRect,
      viewport,
      popoverSize,
      preferBelow: true,
    });
    assert.equal(below.placement, "below");
    assert.equal(below.top, 268);

    const flippedAbove = computeQuotePopoverCoords({
      selectionRect: { top: 740, bottom: 760, left: 100, width: 100 },
      containerRect,
      viewport,
      popoverSize,
      preferBelow: true,
    });
    assert.equal(flippedAbove.placement, "above");
    assert.equal(flippedAbove.top, 702);
  });

  it("parses user message blockquotes into styled quote and text segments", () => {
    assert.deepEqual(parseUserMessageSegments("Обычный текст\n\nВторой абзац"), [
      { kind: "text", text: "Обычный текст\n\nВторой абзац" },
    ]);

    assert.deepEqual(
      parseUserMessageSegments('> "кто я", и мне ответил: Я — LF\n\nне понял тут'),
      [
        { kind: "quote", text: '"кто я", и мне ответил: Я — LF' },
        { kind: "text", text: "не понял тут" },
      ],
    );

    assert.deepEqual(
      parseUserMessageSegments("> line 1\n>\n> line 2\n\nquestion"),
      [
        { kind: "quote", text: "line 1\n\nline 2" },
        { kind: "text", text: "question" },
      ],
    );

    assert.deepEqual(parseUserMessageSegments("> quoted"), [
      { kind: "quote", text: "quoted" },
    ]);

    assert.deepEqual(
      parseUserMessageSegments("intro\n\n> q1\n\nmid\n\n> q2\n\nend"),
      [
        { kind: "text", text: "intro" },
        { kind: "quote", text: "q1" },
        { kind: "text", text: "mid" },
        { kind: "quote", text: "q2" },
        { kind: "text", text: "end" },
      ],
    );

    assert.deepEqual(parseUserMessageSegments(">\n>   \n\nreply"), [
      { kind: "text", text: "reply" },
    ]);
    assert.deepEqual(parseUserMessageSegments(">   \n>"), [
      { kind: "text", text: ">   \n>" },
    ]);
  });

  it("formats user fold previews without raw blockquote markers and truncates cleanly", () => {
    assert.equal(
      formatUserFoldPreview('> "кто я", и мне ответил: Я — LF\n\nне понял тут'),
      '"кто я", и мне ответил: Я — LF не понял тут',
    );
    assert.equal(
      formatUserFoldPreview("> " + "слово ".repeat(40), 20),
      "слово слово слово сл…",
    );
  });
});

describe("features/chat/lib/threadFind", () => {
  it("finds case-insensitive non-overlapping matches across Latin and Cyrillic", () => {
    assert.deepEqual(findTextMatches("Привет, мир! ПРИВЕТ!", "привет"), [
      { start: 0, end: 6 },
      { start: 13, end: 19 },
    ]);
    assert.deepEqual(findTextMatches("aaaa", "aa"), [
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    assert.deepEqual(findTextMatches("Hello world", ""), []);
    assert.deepEqual(findTextMatches("Hello world", "   "), []);
    assert.deepEqual(findTextMatches("", "abc"), []);
  });

  it("picks the first match that belongs to the opened search message", () => {
    assert.equal(
      indexOfMatchInMessage(
        [{ messageId: "a" }, { messageId: "b" }, { messageId: "b" }],
        "b",
      ),
      1,
    );
    assert.equal(indexOfMatchInMessage([{ messageId: "a" }], "missing"), -1);
  });

  it("cycles match indices with clean wrap-around and formats counters", () => {
    assert.equal(stepMatchIndex(-1, 0, 1), -1);
    assert.equal(stepMatchIndex(0, 0, -1), -1);
    assert.equal(stepMatchIndex(-1, 4, 1), 0);
    assert.equal(stepMatchIndex(-1, 4, -1), 3);
    assert.equal(stepMatchIndex(0, 4, 1), 1);
    assert.equal(stepMatchIndex(3, 4, 1), 0);
    assert.equal(stepMatchIndex(0, 4, -1), 3);
    assert.equal(stepMatchIndex(2, 4, -1), 1);

    assert.equal(formatMatchCounter(-1, 0, false), "");
    assert.equal(formatMatchCounter(-1, 0, true), "Нет совпадений");
    assert.equal(formatMatchCounter(1, 7, true), "2 / 7");
  });
});

describe("features/chat/lib/chatStreamStore preserveDraft retry", () => {
  it("sends retry prompt directly without clearing an unrelated composer draft", async () => {
    let activeChatId: string | null = "chat-retry";
    let activeMsgs: ChatMsg[] = [
      { id: "u1", role: "user", text: "Исходный вопрос" },
      { id: "b1", role: "bot", text: "", error: "Таймаут сети" },
    ];
    let composerDraft = "Новый черновик пользователя";
    const sentPayloads: ChatSendRequest[] = [];

    const store = createChatStreamStore({
      api: {
        create: async () => ({ id: "unused" }),
        get: async () => ({ messages: [], generating: false }),
        send: async (payload) => {
          sentPayloads.push(payload);
          return new Response("");
        },
        stream: async () => new Response(""),
        stop: async () => ({}),
        remove: async () => ({}),
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "Повторный ответ" });
        onEvent({ type: "done" });
      },
      getActiveChatId: () => activeChatId,
      setActiveChatId: (id) => {
        activeChatId = id;
      },
      getActiveMsgs: () => activeMsgs,
      setActiveMsgs: (next) => {
        activeMsgs = next;
      },
      clearDraft: () => {
        composerDraft = "";
      },
      persistChatTurn: () => {},
      refreshHistory: async () => [],
      getMessageMaxLength: () => 4000,
      showToast: () => {},
    });

    await store.send("Исходный вопрос", { preserveDraft: true });

    assert.equal(sentPayloads.length, 1);
    assert.deepEqual(sentPayloads[0], { message: "Исходный вопрос", chat_id: "chat-retry" });
    assert.equal(composerDraft, "Новый черновик пользователя");
    assert.equal(activeMsgs[activeMsgs.length - 1].text, "Повторный ответ");
  });

  it("calls onSent to clear sent chat draft after mid-send chat switch without clearing the newly active composer", async () => {
    const { storage } = makeMemoryStorage();
    saveChatDraft("chat-a", "Отправленный текст", { userId: "u1", storage });
    saveChatDraft("chat-b", "Черновик в чате Б", { userId: "u1", storage });

    let activeChatId: string | null = "chat-a";
    let activeMsgs: ChatMsg[] = [];
    let activeDraft = "Отправленный текст";
    let draftClears = 0;
    const onSentIds: string[] = [];

    let resolveSend!: (res: Response) => void;
    const sendPromiseGate = new Promise<Response>((resolve) => {
      resolveSend = resolve;
    });

    const store = createChatStreamStore({
      api: {
        create: async () => ({ id: "unused" }),
        get: async () => ({ messages: [], generating: false }),
        send: () => sendPromiseGate,
        stream: async () => new Response(""),
        stop: async () => ({}),
        remove: async () => ({}),
      },
      readStream: async (_res, onEvent) => {
        onEvent({ type: "message", content: "Ответ А" });
        onEvent({ type: "done" });
      },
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
        activeDraft = "";
      },
      persistChatTurn: () => {},
      refreshHistory: async () => [],
      getMessageMaxLength: () => 4000,
      showToast: () => {},
    });

    const pendingSend = store.send("Отправленный текст", {
      onSent: (chatId) => {
        onSentIds.push(chatId);
        clearChatDraft(chatId, { userId: "u1", storage });
      },
    });

    // User switches to Chat B while POST /api/chat for Chat A is still in flight.
    activeChatId = "chat-b";
    activeDraft = loadChatDraft("chat-b", { userId: "u1", storage });

    resolveSend(new Response(""));
    await pendingSend;

    assert.deepEqual(onSentIds, ["chat-a"]);
    assert.equal(draftClears, 0);
    assert.equal(activeDraft, "Черновик в чате Б");
    assert.equal(loadChatDraft("chat-a", { userId: "u1", storage }), "");
    assert.equal(loadChatDraft("chat-b", { userId: "u1", storage }), "Черновик в чате Б");
  });
});
