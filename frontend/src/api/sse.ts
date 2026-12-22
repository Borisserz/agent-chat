/** Server-Sent Events reader for streaming chat responses. */

export type ChatStreamEvent = {
  type?: string;
  content?: string;
  detail?: string;
};

function emitBlock(block: string, onEvent: (event: ChatStreamEvent) => void): void {
  const line = block
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item.startsWith("data:"));
  if (!line) return;
  const raw = line.slice(5).trim();
  if (!raw) return;
  onEvent(JSON.parse(raw) as ChatStreamEvent);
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
