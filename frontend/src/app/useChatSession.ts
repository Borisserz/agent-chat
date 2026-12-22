/** Chat send/stop controller for streaming LangGraph POST /api/chat. */

import { useCallback, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ApiError } from "../api/client";
import { chatApi } from "../api/endpoints";
import { uid, type ChatHistoryTurn, type ChatMsg } from "../domain/chatTypes";

type Deps = {
  msgs: ChatMsg[];
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  activeChatId: string | null;
  setActiveChatId: Dispatch<SetStateAction<string | null>>;
  persistChatTurn: (chatId: string, msgs: ChatMsg[], titleSource?: string) => void;
  setChat: Dispatch<SetStateAction<string>>;
};

type ChatStreamEvent = {
  type?: string;
  content?: string;
  detail?: string;
};

function buildApiHistory(msgs: ChatMsg[]): ChatHistoryTurn[] {
  return msgs
    .filter((m) => !m.pending && !m.error && m.text.trim().length > 0)
    .map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      content: m.text,
    }));
}

function unconfiguredReply(): string {
  return [
    "Бэкенд-эндпоинт **`POST /api/chat`** пока не подключён (ответ `404`).",
    "",
    "Фронтенд уже готов к интеграции с LangChain / LangGraph:",
    "- **Запрос:** `{ \"message\": string, \"history\": [{ \"role\": \"user\" | \"assistant\", \"content\": string }], \"chat_id\": string }`",
    "- **Ответ:** SSE `data: { \"type\": \"message\", \"content\": string }`",
  ].join("\n");
}

async function readChatStream(
  response: Response,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  if (!response.body) {
    throw new Error("Пустой поток ответа от сервера.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";

    for (const part of parts) {
      const line = part
        .split("\n")
        .map((item) => item.trim())
        .find((item) => item.startsWith("data:"));
      if (!line) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      onEvent(JSON.parse(raw) as ChatStreamEvent);
    }
  }
}

export function useChatSession({
  msgs,
  setMsgs,
  activeChatId,
  setActiveChatId,
  persistChatTurn,
  setChat,
}: Deps) {
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const latestMsgsRef = useRef(msgs);
  latestMsgsRef.current = msgs;

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const send = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || busy) return;
      if (text.length > 8000) return;

      let chatId = activeChatId;
      let createdNow = false;
      setBusy(true);
      try {
        if (!chatId) {
          const created = await chatApi.create();
          chatId = created.id;
          createdNow = true;
          setActiveChatId(chatId);
        }
      } catch {
        setBusy(false);
        return;
      }

      const userMsg: ChatMsg = {
        id: uid("u"),
        role: "user",
        text,
        createdAt: Date.now(),
      };
      const botId = uid("b");
      const botPending: ChatMsg = {
        id: botId,
        role: "bot",
        text: "",
        pending: true,
        streaming: true,
        createdAt: Date.now(),
      };

      const priorHistory = buildApiHistory(latestMsgsRef.current);
      const initialNext = [...latestMsgsRef.current, userMsg, botPending];
      setMsgs(initialNext);
      setChat("");
      persistChatTurn(
        chatId,
        initialNext,
        latestMsgsRef.current.length === 0 ? text : undefined,
      );

      const controller = new AbortController();
      abortRef.current = controller;

      const patchBot = (patch: Partial<ChatMsg>) => {
        setMsgs((prev) => prev.map((m) => (m.id === botId ? { ...m, ...patch } : m)));
      };

      let reply = "";

      try {
        const response = await chatApi.send(
          {
            message: text,
            history: priorHistory,
            chat_id: chatId,
          },
          controller.signal,
        );

        await readChatStream(response, (event) => {
          if (event.type === "message" && event.content) {
            reply += event.content;
            patchBot({
              text: reply,
              pending: false,
              streaming: true,
            });
          } else if (event.type === "error") {
            throw new Error(event.detail || "Ошибка стрима.");
          }
        });

        patchBot({
          text: reply.trim() || "Пустой ответ от сервера.",
          pending: false,
          streaming: false,
        });
        persistChatTurn(chatId, latestMsgsRef.current);
      } catch (err) {
        if (createdNow && !reply.trim()) {
          void chatApi.remove(chatId).catch(() => {});
          setActiveChatId(null);
        }
        if (err instanceof DOMException && err.name === "AbortError") {
          patchBot({
            text: reply.trim() || "Запрос остановлен.",
            pending: false,
            streaming: false,
          });
        } else if (err instanceof ApiError && err.status === 404) {
          patchBot({
            text: unconfiguredReply(),
            pending: false,
            streaming: false,
          });
        } else if (err instanceof ApiError) {
          patchBot({ text: reply, pending: false, streaming: false, error: err.detail });
        } else if (err instanceof Error && err.message) {
          patchBot({ text: reply, pending: false, streaming: false, error: err.message });
        } else {
          patchBot({
            text: reply,
            pending: false,
            streaming: false,
            error: "Не удалось связаться с сервером.",
          });
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setBusy(false);
      }
    },
    [activeChatId, busy, persistChatTurn, setActiveChatId, setChat, setMsgs],
  );

  return { busy, send, stop };
}
