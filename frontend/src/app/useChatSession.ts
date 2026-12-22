/** Chat send/stop/reconnect controller for streaming LangGraph POST /api/chat. */

import { useCallback, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ApiError } from "../api/client";
import { chatApi } from "../api/endpoints";
import { uid, type ChatMsg, type PublicConfig } from "../domain/chatTypes";

type Deps = {
  msgs: ChatMsg[];
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  activeChatId: string | null;
  setActiveChatId: Dispatch<SetStateAction<string | null>>;
  persistChatTurn: (chatId: string, msgs: ChatMsg[], titleSource?: string) => void;
  setChat: Dispatch<SetStateAction<string>>;
  config: PublicConfig;
  showToast: (message: string, ms?: number, tone?: "default" | "warn") => void;
};

type ChatStreamEvent = {
  type?: string;
  content?: string;
  detail?: string;
};

const STREAM_TICK_MS = 36;
const STREAM_BASE_CHARS = 7;

function toChatMsgs(
  messages: Array<{ id: string; role: "user" | "bot"; text: string }>,
): ChatMsg[] {
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    text: message.text,
  }));
}

export function withGeneratingState(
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
    "- **Запрос:** `{ \"message\": string, \"chat_id\": string }`",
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
  config,
  showToast,
}: Deps) {
  const [busyChatIds, setBusyChatIds] = useState<string[]>([]);
  const abortRefs = useRef<Record<string, AbortController>>({});
  const latestMsgsRef = useRef(msgs);
  latestMsgsRef.current = msgs;
  const activeChatIdRef = useRef(activeChatId);
  activeChatIdRef.current = activeChatId;
  const liveMsgsRef = useRef<Record<string, ChatMsg[]>>({});
  const sendingRef = useRef(false);
  const configRef = useRef(config);
  configRef.current = config;

  const busy = busyChatIds.length > 0;
  const busyChatId = busyChatIds[0] ?? null;

  const markBusy = useCallback((chatId: string, on: boolean) => {
    setBusyChatIds((prev) => {
      const has = prev.includes(chatId);
      if (on && !has) return [...prev, chatId];
      if (!on && has) return prev.filter((id) => id !== chatId);
      return prev;
    });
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

  const followStream = useCallback(
    async (chatId: string, response: Response, controller: AbortController) => {
      const current = liveMsgsRef.current[chatId] ?? [];
      const last = current[current.length - 1];
      const botId = last?.role === "bot" ? last.id : uid("b");
      if (last?.role !== "bot") {
        applyChatMsgs(chatId, [
          ...current,
          {
            id: botId,
            role: "bot",
            text: "",
            pending: true,
            streaming: true,
            createdAt: Date.now(),
          },
        ]);
      }

      let reply = last?.role === "bot" ? last.text : "";
      let shown = reply.length;
      let paceTimer: number | null = null;
      let streamDone = false;
      let sawChunk = false;

      const patchBot = (patch: Partial<ChatMsg>) => {
        const snapshot = liveMsgsRef.current[chatId] ?? current;
        applyChatMsgs(
          chatId,
          snapshot.map((message) =>
            message.id === botId ? { ...message, ...patch } : message,
          ),
        );
      };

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
        await readChatStream(response, (event) => {
          if (event.type === "message" && event.content) {
            if (!sawChunk) {
              reply = "";
              shown = 0;
              sawChunk = true;
            }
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
          text: reply.trim() || last?.text.trim() || "Пустой ответ от сервера.",
          pending: false,
          streaming: false,
        });
        persistChatTurn(chatId, liveMsgsRef.current[chatId] ?? latestMsgsRef.current);
      } catch (err) {
        stopPace(true);
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (aborted) {
          try {
            const detail = await chatApi.get(chatId);
            const next = withGeneratingState(
              toChatMsgs(detail.messages),
              Boolean(detail.generating),
            );
            applyChatMsgs(chatId, next);
            persistChatTurn(chatId, next);
          } catch {
            persistChatTurn(chatId, liveMsgsRef.current[chatId] ?? current);
          }
        } else if (err instanceof ApiError && err.status === 404) {
          patchBot({
            text: unconfiguredReply(),
            pending: false,
            streaming: false,
          });
        } else if (err instanceof ApiError) {
          patchBot({
            text: reply,
            pending: false,
            streaming: false,
            error: err.detail,
          });
        } else if (err instanceof Error && err.message) {
          patchBot({
            text: reply,
            pending: false,
            streaming: false,
            error: err.message,
          });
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
        if (abortRefs.current[chatId] === controller) {
          delete abortRefs.current[chatId];
        }
        delete liveMsgsRef.current[chatId];
        markBusy(chatId, false);
      }
    },
    [applyChatMsgs, markBusy, persistChatTurn],
  );

  const attach = useCallback(
    async (chatId: string) => {
      if (abortRefs.current[chatId]) return;
      const controller = new AbortController();
      abortRefs.current[chatId] = controller;
      markBusy(chatId, true);
      try {
        const response = await chatApi.stream(chatId, controller.signal);
        if (response.status === 204) {
          const detail = await chatApi.get(chatId);
          applyChatMsgs(chatId, toChatMsgs(detail.messages));
          markBusy(chatId, false);
          delete abortRefs.current[chatId];
          return;
        }
        if (!response.ok) {
          throw new ApiError(response.status, "Не удалось подключиться к ответу");
        }
        await followStream(chatId, response, controller);
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (!aborted) {
          try {
            const detail = await chatApi.get(chatId);
            applyChatMsgs(
              chatId,
              withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating)),
            );
          } catch {
            /* keep current view */
          }
        }
        if (abortRefs.current[chatId] === controller) {
          delete abortRefs.current[chatId];
        }
        markBusy(chatId, false);
      }
    },
    [applyChatMsgs, followStream, markBusy],
  );

  const stop = useCallback(
    (chatId?: string | null) => {
      const targets = chatId
        ? [chatId]
        : busyChatIds.length > 0
          ? busyChatIds
          : Object.keys(abortRefs.current);
      for (const id of targets) {
        if (id === "pending") continue;
        void chatApi.stop(id).catch(() => {});
        abortRefs.current[id]?.abort();
      }
    },
    [busyChatIds],
  );

  const send = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || sendingRef.current) return;
      const currentId = activeChatIdRef.current;
      if (currentId && abortRefs.current[currentId]) return;
      if (text.length > configRef.current.message_max_length) {
        showToast(
          `Сообщение длиннее ${configRef.current.message_max_length} символов`,
          3200,
          "warn",
        );
        return;
      }

      sendingRef.current = true;
      let chatId = currentId;
      let createdNow = false;
      try {
        if (!chatId) {
          const created = await chatApi.create();
          chatId = created.id;
          createdNow = true;
          setActiveChatId(chatId);
          activeChatIdRef.current = chatId;
        }
      } catch (err) {
        sendingRef.current = false;
        showToast(
          err instanceof ApiError ? err.detail : "Не удалось создать чат",
          3200,
          "warn",
        );
        return;
      }

      markBusy(chatId, true);
      const userMsg: ChatMsg = {
        id: uid("u"),
        role: "user",
        text,
        createdAt: Date.now(),
      };
      const botPending: ChatMsg = {
        id: uid("b"),
        role: "bot",
        text: "",
        pending: true,
        streaming: true,
        createdAt: Date.now(),
      };
      const initialNext = [...latestMsgsRef.current, userMsg, botPending];
      applyChatMsgs(chatId, initialNext);
      setChat("");
      persistChatTurn(
        chatId,
        initialNext,
        latestMsgsRef.current.length === 0 ? text : undefined,
      );

      const controller = new AbortController();
      abortRefs.current[chatId] = controller;
      sendingRef.current = false;

      try {
        const response = await chatApi.send(
          { message: text, chat_id: chatId },
          controller.signal,
        );
        await followStream(chatId, response, controller);
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (!aborted && createdNow) {
          void chatApi.remove(chatId).catch(() => {});
          setActiveChatId(null);
        }
        if (abortRefs.current[chatId] === controller) {
          delete abortRefs.current[chatId];
        }
        markBusy(chatId, false);
        if (!aborted) {
          const detail =
            err instanceof ApiError
              ? err.detail
              : err instanceof Error
                ? err.message
                : "Не удалось отправить сообщение";
          showToast(detail, 3200, "warn");
          applyChatMsgs(
            chatId,
            (liveMsgsRef.current[chatId] ?? initialNext).map((message) =>
              message.role === "bot" && message.pending
                ? { ...message, pending: false, streaming: false, error: detail }
                : message,
            ),
          );
        }
      }
    },
    [
      applyChatMsgs,
      followStream,
      markBusy,
      persistChatTurn,
      setActiveChatId,
      setChat,
      showToast,
    ],
  );

  return {
    busy,
    busyChatId,
    busyChatIds,
    send,
    stop,
    attach,
    getLiveChat,
  };
}
