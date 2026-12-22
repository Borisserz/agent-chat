/** Chat send/stop/reconnect controller backed by api/sse.ts and domain/streamPacer.ts. */

import { useCallback, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ApiError, chatApi, readChatStream } from "../api";
import { uid, type ChatMsg } from "../domain/chat";
import { createStreamPacer } from "../domain/streamPacer";
import type { PublicConfig } from "../domain/system";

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

function toChatMsgs(
  messages: Array<{ id: string; role: "user" | "bot"; text: string }>,
): ChatMsg[] {
  return messages.map((m) => ({ id: m.id, role: m.role, text: m.text }));
}

export function withGeneratingState(messages: ChatMsg[], generating: boolean): ChatMsg[] {
  if (!generating) return messages;
  const last = messages[messages.length - 1];
  if (last?.role === "bot") {
    return messages.map((m, i) =>
      i === messages.length - 1 ? { ...m, pending: !m.text.trim(), streaming: true } : m,
    );
  }
  return [
    ...messages,
    { id: uid("b"), role: "bot", text: "", pending: true, streaming: true, createdAt: Date.now() },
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

function streamErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error && err.message) return err.message;
  return "Не удалось связаться с сервером.";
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

  const markBusy = useCallback((chatId: string, on: boolean) => {
    setBusyChatIds((prev) => {
      const has = prev.includes(chatId);
      if (on && !has) return [...prev, chatId];
      if (!on && has) return prev.filter((id) => id !== chatId);
      return prev;
    });
  }, []);

  const getLiveChat = useCallback((chatId: string) => liveMsgsRef.current[chatId] ?? null, []);

  const applyChatMsgs = useCallback(
    (chatId: string, next: ChatMsg[]) => {
      liveMsgsRef.current[chatId] = next;
      if (activeChatIdRef.current === chatId) setMsgs(next);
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
          { id: botId, role: "bot", text: "", pending: true, streaming: true, createdAt: Date.now() },
        ]);
      }

      const patchBot = (patch: Partial<ChatMsg>) => {
        const snapshot = liveMsgsRef.current[chatId] ?? current;
        applyChatMsgs(
          chatId,
          snapshot.map((m) => (m.id === botId ? { ...m, ...patch } : m)),
        );
      };

      const pacer = createStreamPacer({
        initialText: last?.role === "bot" ? last.text : "",
        onTick: patchBot,
      });

      try {
        await readChatStream(response, (event) => {
          if (event.type === "message" && event.content) {
            pacer.push(event.content);
          } else if (event.type === "error") {
            throw new Error(event.detail || "Ошибка стрима.");
          }
        });
        await pacer.drain();
        if (pacer.isStopped()) return;
        patchBot({
          text: pacer.getReply().trim() || last?.text.trim() || "Пустой ответ от сервера.",
          pending: false,
          streaming: false,
        });
        persistChatTurn(chatId, liveMsgsRef.current[chatId] ?? latestMsgsRef.current);
      } catch (err) {
        pacer.stop(false);
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (aborted) {
          try {
            const detail = await chatApi.get(chatId);
            const next = withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating));
            applyChatMsgs(chatId, next);
            persistChatTurn(chatId, next);
          } catch {
            persistChatTurn(chatId, liveMsgsRef.current[chatId] ?? current);
          }
        } else if (err instanceof ApiError && err.status === 404) {
          patchBot({ text: unconfiguredReply(), pending: false, streaming: false });
        } else {
          patchBot({
            text: pacer.getReply(),
            pending: false,
            streaming: false,
            error: streamErrorMessage(err),
          });
        }
      } finally {
        pacer.stop(false);
        if (abortRefs.current[chatId] === controller) delete abortRefs.current[chatId];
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
          delete abortRefs.current[chatId];
          markBusy(chatId, false);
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
        if (abortRefs.current[chatId] === controller) delete abortRefs.current[chatId];
        delete liveMsgsRef.current[chatId];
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
        showToast(err instanceof ApiError ? err.detail : "Не удалось создать чат", 3200, "warn");
        return;
      }

      markBusy(chatId, true);
      const userMsg: ChatMsg = { id: uid("u"), role: "user", text, createdAt: Date.now() };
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
        const response = await chatApi.send({ message: text, chat_id: chatId }, controller.signal);
        await followStream(chatId, response, controller);
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === "AbortError";
        const previousSnapshot = liveMsgsRef.current[chatId] ?? initialNext;
        if (abortRefs.current[chatId] === controller) delete abortRefs.current[chatId];
        delete liveMsgsRef.current[chatId];
        markBusy(chatId, false);
        if (!aborted && createdNow) {
          void chatApi.remove(chatId).catch(() => {});
          if (activeChatIdRef.current === chatId) {
            activeChatIdRef.current = null;
          }
          setActiveChatId(null);
        }
        if (!aborted) {
          const detail = streamErrorMessage(err);
          showToast(detail, 3200, "warn");
          if (activeChatIdRef.current === chatId || createdNow) {
            setMsgs(
              previousSnapshot.map((m) =>
                m.role === "bot" && m.pending
                  ? { ...m, pending: false, streaming: false, error: detail }
                  : m,
              ),
            );
          }
        }
      }
    },
    [applyChatMsgs, followStream, markBusy, persistChatTurn, setActiveChatId, setChat, setMsgs, showToast],
  );

  return {
    busy: busyChatIds.length > 0,
    busyChatId: busyChatIds[0] ?? null,
    busyChatIds,
    send,
    stop,
    attach,
    getLiveChat,
  };
}
