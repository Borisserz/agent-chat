/** Server-Sent Events reader for streaming chat responses. */

export class StreamInterruptedError extends Error {
  constructor(message = "Соединение прервано до завершения ответа.") {
    super(message);
    this.name = "StreamInterruptedError";
  }
}

export type ChatStreamEvent =
  | { type: "chat"; chat_id: string }
  | { type: "message"; content: string }
  | {
      type: "done";
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    }
  | { type: "error"; detail?: string };

function isStreamEvent(value: unknown): value is ChatStreamEvent {
  if (value === null || typeof value !== "object" || !("type" in value)) {
    return false;
  }
  const event = value as Record<string, unknown>;
  switch (event.type) {
    case "chat":
      return typeof event.chat_id === "string";
    case "message":
      return typeof event.content === "string";
    case "done":
      return true;
    case "error":
      return event.detail === undefined || typeof event.detail === "string";
    default:
      return false;
  }
}

function emitBlock(block: string, onEvent: (event: ChatStreamEvent) => void): boolean {
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }
  if (dataLines.length === 0) return false;
  const raw = dataLines.join("\n").trim();
  if (!raw) return false;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Некорректный формат события SSE");
  }
  if (!isStreamEvent(parsed)) return false;
  onEvent(parsed);
  return parsed.type === "done" || parsed.type === "error";
}

function normalizeNewlines(chunk: string): string {
  return chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export async function readChatStream(
  response: Response,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  if (!response.body) {
    throw new Error("Пустой поток ответа от сервера.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let pendingCR = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      let chunk = decoder.decode(value, { stream: true });
      if (pendingCR) {
        chunk = `\r${chunk}`;
        pendingCR = false;
      }
      if (chunk.endsWith("\r")) {
        pendingCR = true;
        chunk = chunk.slice(0, -1);
      }
      buffer += normalizeNewlines(chunk);
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        if (emitBlock(part, onEvent)) {
          await reader.cancel().catch(() => {});
          return;
        }
      }
    }
    let tail = decoder.decode();
    if (pendingCR) {
      tail = `\r${tail}`;
    }
    buffer += normalizeNewlines(tail);
    const trailing = buffer.trim();
    if (trailing) {
      for (const part of trailing.split("\n\n")) {
        if (emitBlock(part, onEvent)) return;
      }
    }
    throw new StreamInterruptedError();
  } finally {
    reader.releaseLock();
  }
}
