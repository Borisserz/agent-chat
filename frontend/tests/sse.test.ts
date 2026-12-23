import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readChatStream, StreamInterruptedError, type ChatStreamEvent } from "../src/api/sse.ts";

function makeStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("api/sse", () => {
  it("parses split chunks, CRLF, comments, multi-line data, and trailing blocks", async () => {
    const events: ChatStreamEvent[] = [];
    const res = makeStreamResponse([
      ": keep-alive\r\n\r\ndata: {\"type\":\"chat\",\"chat_id\":\"c1\"}\r\n",
      "\r\ndata: {\"type\":\"message\",",
      "\ndata: \"content\":\"Привет\"}\n\n",
      "data: {\"type\":\"done\"}",
    ]);

    await readChatStream(res, (event) => {
      events.push(event);
    });

    assert.deepEqual(events, [
      { type: "chat", chat_id: "c1" },
      { type: "message", content: "Привет" },
      { type: "done" },
    ]);
  });

  it("propagates error events with detail", async () => {
    const events: ChatStreamEvent[] = [];
    const res = makeStreamResponse([
      'data: {"type":"error","detail":"Провайдер недоступен"}\n\n',
    ]);

    await readChatStream(res, (event) => {
      events.push(event);
    });

    assert.deepEqual(events, [{ type: "error", detail: "Провайдер недоступен" }]);
  });

  it("rejects empty body and malformed JSON payloads", async () => {
    await assert.rejects(
      () => readChatStream(new Response(null), () => {}),
      /Пустой поток ответа/,
    );

    const bad = makeStreamResponse(["data: {not-json}\n\n"]);
    await assert.rejects(
      () => readChatStream(bad, () => {}),
      /Некорректный формат события SSE/,
    );
  });

  it("ignores non-event objects, malformed event shapes, and empty data lines", async () => {
    const events: ChatStreamEvent[] = [];
    const res = makeStreamResponse([
      ': ping\n\ndata: \n\ndata: {"foo":1}\n\ndata: {"type":"message"}\n\ndata: {"type":"chat"}\n\ndata: {"type":"error","detail":42}\n\ndata: {"type":"done"}\n\n',
    ]);

    await readChatStream(res, (event) => {
      events.push(event);
    });

    assert.deepEqual(events, [{ type: "done" }]);
  });

  it("handles CRLF split across chunks, standalone CR, and stops early on done", async () => {
    const events: ChatStreamEvent[] = [];
    const res = makeStreamResponse([
      'data: {"type":"chat","chat_id":"c1"}\r',
      '\n\r',
      '\ndata: {"type":"message","content":"ok"}\r\rdata: {"type":"done"}\n\n',
      'data: {"type":"message","content":"after-done"}\n\n',
    ]);

    await readChatStream(res, (event) => {
      events.push(event);
    });

    assert.deepEqual(events, [
      { type: "chat", chat_id: "c1" },
      { type: "message", content: "ok" },
      { type: "done" },
    ]);
  });

  it("rejects leading whitespace before data field per SSE spec", async () => {
    const events: ChatStreamEvent[] = [];
    const res = makeStreamResponse([
      '  data: {"type":"message","content":"ignored"}\n\ndata: {"type":"done"}\n\n',
    ]);

    await readChatStream(res, (event) => {
      events.push(event);
    });

    assert.deepEqual(events, [{ type: "done" }]);
  });

  it("throws StreamInterruptedError when stream hits EOF without done or error", async () => {
    const events: ChatStreamEvent[] = [];
    const truncated = makeStreamResponse([
      'data: {"type":"chat","chat_id":"c1"}\n\n',
      'data: {"type":"message","content":"Обрезанный ответ"}\n\n',
    ]);

    await assert.rejects(
      () =>
        readChatStream(truncated, (event) => {
          events.push(event);
        }),
      (err: unknown) => err instanceof StreamInterruptedError,
    );

    assert.deepEqual(events, [
      { type: "chat", chat_id: "c1" },
      { type: "message", content: "Обрезанный ответ" },
    ]);

    await assert.rejects(
      () => readChatStream(makeStreamResponse([]), () => {}),
      (err: unknown) => err instanceof StreamInterruptedError,
    );
  });
});
