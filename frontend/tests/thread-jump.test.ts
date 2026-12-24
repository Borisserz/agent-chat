import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractUserTurns,
  formatTurnSnippet,
  TURN_SNIPPET_MAX_CHARS,
} from "../src/features/chat/lib/threadJump.ts";
import type { ChatMsg, DocumentPublic } from "../src/types/chat.ts";

function makeDoc(original_filename: string): DocumentPublic {
  return {
    id: `doc-${original_filename}`,
    chat_id: "chat-1",
    message_seq: 1,
    original_filename,
    ext: ".pdf",
    kind: "document",
    mime_type: "application/pdf",
    size_bytes: 128,
    char_count: 10,
    token_estimate: 5,
    page_count: 1,
    status: "ready",
    warnings: [],
    image_count: 0,
    created_at: "2026-12-24T10:00:00Z",
  };
}

describe("features/chat/lib/threadJump", () => {
  it("normalizes whitespace and truncates long snippets with ellipsis", () => {
    assert.equal(formatTurnSnippet({ text: "  Привет,\n\t  как   дела?  " }), "Привет, как дела?");

    const longText = "Очень длинный запрос пользователя про архитектуру гибридного поиска и ранжирования";
    const snippet = formatTurnSnippet({ text: longText });
    assert.ok(snippet.endsWith("…"));
    assert.ok(snippet.length <= TURN_SNIPPET_MAX_CHARS);
  });

  it("falls back to first attachment name or generic label when text is empty", () => {
    assert.equal(
      formatTurnSnippet({ text: "   ", attachments: [makeDoc("report-q4.pdf")] }),
      "report-q4.pdf",
    );
    assert.equal(formatTurnSnippet({ text: "" }), "Вложение");
  });

  it("extracts only user turns with 1-based numbering", () => {
    const msgs: ChatMsg[] = [
      { id: "u1", role: "user", text: "Первый вопрос" },
      { id: "b1", role: "bot", text: "Первый ответ" },
      { id: "u2", role: "user", text: "Второй вопрос" },
      { id: "b2", role: "bot", text: "Второй ответ" },
      { id: "u3", role: "user", text: "Третий вопрос" },
    ];
    assert.deepEqual(extractUserTurns(msgs), [
      { id: "u1", index: 1, snippet: "Первый вопрос" },
      { id: "u2", index: 2, snippet: "Второй вопрос" },
      { id: "u3", index: 3, snippet: "Третий вопрос" },
    ]);
  });
});
