/** Chat send/stop/reconnect controller backed by api/sse.ts and lib/streamPacer.ts. */

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { chatApi, readChatStream } from "../../../api";
import { ApiError, getErrorMessage, isAbortError } from "../../../core/errors";
import type { ChatMsg } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";
import { toChatMsgs, uid, withGeneratingState } from "../lib/chatMappers";
import { createStreamPacer } from "../lib/streamPacer";

type Deps = {
  msgs: ChatMsg[];
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  activeChatId: string | null;
  setActiveChatId: Dispatch<SetStateAction<string | null>>;
  persistChatTurn: (chatId: string, titleSource?: string) => void;
  refreshHistory: () => Promise<unknown>;
  setChat: Dispatch<SetStateAction<string>>;
  config: PublicConfig;
  showToast: (message: string, ms?: number, tone?: "default" | "warn") => void;
};

export function useChatSession({
  msgs,
  setMsgs,
  activeChatId,
  setActiveChatId,
  persistChatTurn,
  refreshHistory,
  setChat,
  config,
  showToast,
}: Deps) {
  const [busyChatIds, setBusyChatIds] = useState<string[]>([]);
  const abortRefs = useRef<Record<string, AbortController>>({});
  const stopPromisesRef = useRef<Record<string, Promise<unknown>>>({});
  const detachedIdsRef = useRef<Set<string>>(new Set());
  const latestMsgsRef = useRef(msgs);
  latestMsgsRef.current = msgs;
  const activeChatIdRef = useRef(activeChatId);
  activeChatIdRef.current = activeChatId;
  const liveMsgsRef = useRef<Record<string, ChatMsg[]>>({});
  const sendingRef = useRef(false);
  const configRef = useRef(config);
  configRef.current = config;

  useEffect(() => {
    return () => {
      for (const [id, controller] of Object.entries(abortRefs.current)) {
        detachedIdsRef.current.add(id);
        controller.abort();
      }
      abortRefs.current = {};
      stopPromisesRef.current = {};
      liveMsgsRef.current = {};
    };
  }, []);

  const markBusy = useCallback((chatId: string, on: boolean) => {
    setBusyChatIds((prev) => {
      const has = prev.includes(chatId);
      if (on && !has) return [...prev, chatId];
      if (!on && has) return prev.filter((id) => id !== chatId);
      return prev;
    });
  }, []);

  const detach = useCallback(
    (chatId: string) => {
      detachedIdsRef.current.add(chatId);
      abortRefs.current[chatId]?.abort();
      delete abortRefs.current[chatId];
      delete liveMsgsRef.current[chatId];
      delete stopPromisesRef.current[chatId];
      markBusy(chatId, false);
    },
    [markBusy],
  );

  const resetAll = useCallback(() => {
    for (const [id, controller] of Object.entries(abortRefs.current)) {
      detachedIdsRef.current.add(id);
      controller.abort();
    }
    abortRefs.current = {};
    stopPromisesRef.current = {};
    liveMsgsRef.current = {};
    setBusyChatIds([]);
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
        if (pacer.isStopped() || detachedIdsRef.current.has(chatId)) return;
        patchBot({
          text: pacer.getReply().trim() || last?.text.trim() || "Пустой ответ от сервера.",
          pending: false,
          streaming: false,
        });
        persistChatTurn(chatId);
      } catch (err) {
        pacer.stop(false);
        if (isAbortError(err)) {
          if (detachedIdsRef.current.has(chatId)) {
            detachedIdsRef.current.delete(chatId);
            return;
          }
          const pendingStop = stopPromisesRef.current[chatId];
          if (pendingStop) {
            await pendingStop;
          }
          if (detachedIdsRef.current.has(chatId)) {
            detachedIdsRef.current.delete(chatId);
            return;
          }
          try {
            const detail = await chatApi.get(chatId);
            const next = withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating));
            applyChatMsgs(chatId, next);
            persistChatTurn(chatId);
          } catch {
            persistChatTurn(chatId);
          }
        } else {
          if (detachedIdsRef.current.has(chatId)) return;
          patchBot({
            text: pacer.getReply(),
            pending: false,
            streaming: false,
            error: getErrorMessage(err, "Не удалось связаться с сервером."),
          });
        }
      } finally {
        pacer.stop(false);
        if (abortRefs.current[chatId] === controller) delete abortRefs.current[chatId];
        delete stopPromisesRef.current[chatId];
        delete liveMsgsRef.current[chatId];
        detachedIdsRef.current.delete(chatId);
        markBusy(chatId, false);
      }
    },
    [applyChatMsgs, markBusy, persistChatTurn],
  );

  const attach = useCallback(
    async (chatId: string) => {
      if (abortRefs.current[chatId]) return;
      detachedIdsRef.current.delete(chatId);
      const controller = new AbortController();
      abortRefs.current[chatId] = controller;
      markBusy(chatId, true);
      try {
        const response = await chatApi.stream(chatId, controller.signal);
        if (response.status === 204) {
          const detail = await chatApi.get(chatId);
          if (!detachedIdsRef.current.has(chatId)) {
            applyChatMsgs(chatId, toChatMsgs(detail.messages));
          }
          if (abortRefs.current[chatId] === controller) delete abortRefs.current[chatId];
          delete liveMsgsRef.current[chatId];
          markBusy(chatId, false);
          return;
        }
        if (!response.ok) {
          throw new ApiError(response.status, "Не удалось подключиться к ответу");
        }
        await followStream(chatId, response, controller);
      } catch (err) {
        if (!isAbortError(err) && !detachedIdsRef.current.has(chatId)) {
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
        detachedIdsRef.current.delete(chatId);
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
        const stopReq = chatApi.stop(id).catch(() => {});
        stopPromisesRef.current[id] = stopReq;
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

      const isNewChat = !currentId;
      const baseMsgs = isNewChat ? [] : latestMsgsRef.current;

      sendingRef.current = true;
      let chatId = currentId;
      let createdNow = false;
      try {
        if (!chatId) {
          const created = await chatApi.create();
          chatId = created.id;
          createdNow = true;
          if (activeChatIdRef.current === currentId) {
            setActiveChatId(chatId);
            activeChatIdRef.current = chatId;
          }
        }
      } catch (err) {
        sendingRef.current = false;
        showToast(getErrorMessage(err, "Не удалось создать чат"), 3200, "warn");
        return;
      }

      detachedIdsRef.current.delete(chatId);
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
      const initialNext = [...baseMsgs, userMsg, botPending];
      applyChatMsgs(chatId, initialNext);
      setChat("");
      persistChatTurn(chatId, baseMsgs.length === 0 ? text : undefined);

      const controller = new AbortController();
      abortRefs.current[chatId] = controller;
      sendingRef.current = false;

      try {
        const response = await chatApi.send({ message: text, chat_id: chatId }, controller.signal);
        await followStream(chatId, response, controller);
      } catch (err) {
        const aborted = isAbortError(err);
        const detached = detachedIdsRef.current.has(chatId);
        const previousSnapshot = liveMsgsRef.current[chatId] ?? initialNext;
        if (abortRefs.current[chatId] === controller) delete abortRefs.current[chatId];
        delete stopPromisesRef.current[chatId];
        delete liveMsgsRef.current[chatId];
        detachedIdsRef.current.delete(chatId);
        markBusy(chatId, false);
        if (!aborted && !detached && createdNow) {
          void chatApi
            .remove(chatId)
            .catch(() => {})
            .finally(() => {
              void refreshHistory().catch(() => {});
            });
          if (activeChatIdRef.current === chatId) {
            activeChatIdRef.current = null;
            setActiveChatId(null);
          }
        }
        if (!aborted && !detached) {
          const detail = getErrorMessage(err, "Не удалось связаться с сервером.");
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
    [
      applyChatMsgs,
      followStream,
      markBusy,
      persistChatTurn,
      refreshHistory,
      setActiveChatId,
      setChat,
      setMsgs,
      showToast,
    ],
  );

  return {
    busyChatIds,
    send,
    stop,
    attach,
    detach,
    resetAll,
    getLiveChat,
  };
}
