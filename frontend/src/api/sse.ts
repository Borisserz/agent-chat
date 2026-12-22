/** Server-Sent Events reader for streaming chat responses. */

export type ChatStreamEvent =
  | { type: "chat"; chat_id: string }
  | { type: "message"; content: string }
  | { type: "done" }
  | { type: "error"; detail?: string };

function isStreamEvent(value: unknown): value is ChatStreamEvent {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

function emitBlock(block: string, onEvent: (event: ChatStreamEvent) => void): void {
  const dataLines: string[] = [];
  for (const rawLine of block.split("\n")) {
    const line = rawLine.trimStart();
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }
  if (dataLines.length === 0) return;
  const raw = dataLines.join("\n").trim();
  if (!raw) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Некорректный формат события SSE");
  }
  if (!isStreamEvent(parsed)) return;
  onEvent(parsed);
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

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        emitBlock(part, onEvent);
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, "\n");
    const trailing = buffer.trim();
    if (trailing) {
      for (const part of trailing.split("\n\n")) {
        emitBlock(part, onEvent);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
