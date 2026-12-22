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

const STREAM_TICK_MS = 36;
const STREAM_BASE_CHARS = 7;

function buildApiHistory(msgs: ChatMsg[]): ChatHistoryTurn[] {
  return msgs
    .filter((m) => !m.pending && !m.error && m.text.trim().length > 0)
    .map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      content: m.text,
    }));
}

function toChatMsgs(
  messages: Array<{ id: string; role: "user" | "bot"; text: string }>,
): ChatMsg[] {
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    text: message.text,
  }));
}

function withGeneratingState(
  messages: ChatMsg[],
  generating: boolean,
): ChatMsg[] {
  if (!generating) return messages;
  const last = messages[messages.length - 1];
  if (last?.role === "bot") {
    return messages.map((message, index) =>
      index === messages.length - 1
        ? { ...message, pending: !message.text.trim(), streaming: true }
        : message,
    );
  }
  return [
    ...messages,
    {
      id: uid("b"),
      role: "bot",
      text: "",
      pending: true,
      streaming: true,
      createdAt: Date.now(),
    },
  ];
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
  const [busyChatId, setBusyChatId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const latestMsgsRef = useRef(msgs);
  latestMsgsRef.current = msgs;
  const activeChatIdRef = useRef(activeChatId);
  activeChatIdRef.current = activeChatId;
  const liveMsgsRef = useRef<Record<string, ChatMsg[]>>({});
  const streamChatIdRef = useRef<string | null>(null);

  const busy = Boolean(busyChatId);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const getLiveChat = useCallback((chatId: string) => {
    return liveMsgsRef.current[chatId] ?? null;
  }, []);

  const applyChatMsgs = useCallback(
    (chatId: string, next: ChatMsg[]) => {
      liveMsgsRef.current[chatId] = next;
      if (activeChatIdRef.current === chatId) {
        setMsgs(next);
      }
    },
    [setMsgs],
  );

  const send = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || busyChatId) return;
      if (text.length > 8000) return;

      let chatId = activeChatId;
      let createdNow = false;
      setBusyChatId(chatId ?? "pending");
      try {
        if (!chatId) {
          const created = await chatApi.create();
          chatId = created.id;
          createdNow = true;
          setActiveChatId(chatId);
          activeChatIdRef.current = chatId;
        }
      } catch {
        setBusyChatId(null);
        return;
      }

      setBusyChatId(chatId);
      streamChatIdRef.current = chatId;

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
      applyChatMsgs(chatId, initialNext);
      setChat("");
      persistChatTurn(
        chatId,
        initialNext,
        latestMsgsRef.current.length === 0 ? text : undefined,
      );

      const controller = new AbortController();
      abortRef.current = controller;

      const patchBot = (patch: Partial<ChatMsg>) => {
        const current = liveMsgsRef.current[chatId] ?? initialNext;
        applyChatMsgs(
          chatId,
          current.map((m) => (m.id === botId ? { ...m, ...patch } : m)),
        );
      };

      let reply = "";
      let shown = 0;
      let paceTimer: number | null = null;
      let streamDone = false;

      const paint = (force = false) => {
        if (!force && shown >= reply.length) return;
        const backlog = reply.length - shown;
        const step = force
          ? backlog
          : Math.max(
              STREAM_BASE_CHARS,
              backlog > 280 ? Math.ceil(backlog / 10) : STREAM_BASE_CHARS,
            );
        shown = Math.min(reply.length, shown + step);
        patchBot({
          text: reply.slice(0, shown),
          pending: shown === 0,
          streaming: !streamDone || shown < reply.length,
        });
      };

      const startPace = () => {
        if (paceTimer != null) return;
        paceTimer = window.setInterval(() => {
          paint(false);
          if (streamDone && shown >= reply.length && paceTimer != null) {
            window.clearInterval(paceTimer);
            paceTimer = null;
          }
        }, STREAM_TICK_MS);
      };

      const stopPace = (flush: boolean) => {
        streamDone = true;
        if (flush) paint(true);
        if (paceTimer != null) {
          window.clearInterval(paceTimer);
          paceTimer = null;
        }
      };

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
            startPace();
            if (shown === 0) paint(false);
          } else if (event.type === "error") {
            throw new Error(event.detail || "Ошибка стрима.");
          }
        });

        stopPace(false);
        await new Promise<void>((resolve) => {
          const started = Date.now();
          const drain = () => {
            paint(false);
            if (shown >= reply.length || Date.now() - started > 700) {
              paint(true);
              resolve();
              return;
            }
            window.setTimeout(drain, STREAM_TICK_MS);
          };
          drain();
        });
        patchBot({
          text: reply.trim() || "Пустой ответ от сервера.",
          pending: false,
          streaming: false,
        });
        persistChatTurn(chatId, liveMsgsRef.current[chatId] ?? latestMsgsRef.current);
      } catch (err) {
        stopPace(true);
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (!aborted && createdNow && !reply.trim()) {
          void chatApi.remove(chatId).catch(() => {});
          setActiveChatId(null);
        }
        if (aborted) {
          const kept = (liveMsgsRef.current[chatId] ?? initialNext)
            .filter((m) => m.id !== botId || reply.trim())
            .map((m) =>
              m.id === botId
                ? {
                    ...m,
                    text: reply.trim(),
                    pending: false,
                    streaming: false,
                  }
                : m,
            );
          applyChatMsgs(chatId, kept);
          try {
            let next = kept;
            for (let attempt = 0; attempt < 8; attempt += 1) {
              const detail = await chatApi.get(chatId);
              next = withGeneratingState(
                toChatMsgs(detail.messages),
                Boolean(detail.generating),
              );
              const serverHasPartial = next.some(
                (m) => m.role === "bot" && m.text.trim().length > 0,
              );
              if (serverHasPartial || !reply.trim()) break;
              await new Promise((resolve) => window.setTimeout(resolve, 150));
            }
            const serverHasPartial = next.some(
              (m) => m.role === "bot" && m.text.trim().length > 0,
            );
            const chosen = serverHasPartial || !reply.trim() ? next : kept;
            applyChatMsgs(chatId, chosen);
            persistChatTurn(chatId, chosen);
          } catch {
            persistChatTurn(chatId, kept);
          }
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
        stopPace(true);
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        streamChatIdRef.current = null;
        delete liveMsgsRef.current[chatId];
        setBusyChatId(null);
      }
    },
    [
      activeChatId,
      applyChatMsgs,
      busyChatId,
      persistChatTurn,
      setActiveChatId,
      setChat,
    ],
  );

  return { busy, busyChatId, send, stop, getLiveChat, withGeneratingState };
}
