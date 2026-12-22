/** Minimal chat send/stop controller ready for LangChain/LangGraph POST /api/chat. */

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
    "- **Ответ:** `{ \"reply\": string }` (также принимаются поля `content` или `message`).",
  ].join("\n");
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

      const chatId = activeChatId || uid("chat");
      if (!activeChatId) setActiveChatId(chatId);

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
        createdAt: Date.now(),
      };

      const priorHistory = buildApiHistory(latestMsgsRef.current);
      const initialNext = [...latestMsgsRef.current, userMsg, botPending];
      setMsgs(initialNext);
      setChat("");
      setBusy(true);
      persistChatTurn(
        chatId,
        initialNext,
        latestMsgsRef.current.length === 0 ? text : undefined,
      );

      const controller = new AbortController();
      abortRef.current = controller;

      const finalizeBot = (patch: Partial<ChatMsg>) => {
        setMsgs((prev) => {
          const updated = prev.map((m) =>
            m.id === botId ? { ...m, pending: false, streaming: false, ...patch } : m,
          );
          persistChatTurn(chatId, updated);
          return updated;
        });
      };

      try {
        const res = await chatApi.send(
          {
            message: text,
            history: priorHistory,
            chat_id: chatId,
          },
          controller.signal,
        );
        const reply = (res.reply ?? res.content ?? res.message ?? "").trim();
        finalizeBot({
          text: reply || "Пустой ответ от сервера.",
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          finalizeBot({ text: "Запрос остановлен." });
        } else if (err instanceof ApiError && err.status === 404) {
          finalizeBot({ text: unconfiguredReply() });
        } else if (err instanceof ApiError) {
          finalizeBot({ text: "", error: err.detail });
        } else if (err instanceof Error && err.message) {
          finalizeBot({ text: "", error: err.message });
        } else {
          finalizeBot({
            text: "",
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
