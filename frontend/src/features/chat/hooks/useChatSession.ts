/** Chat send/stop/reconnect controller backed by api/sse.ts and lib/streamPacer.ts. */

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { chatApi, readChatStream } from "../../../api";
import { getErrorMessage, isAbortError } from "../../../core/errors";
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

function clearStreamingFlags(msgs: ChatMsg[]): ChatMsg[] {
  let changed = false;
  const next = msgs.map((m) => {
    if (!m.pending && !m.streaming) return m;
    changed = true;
    return { ...m, pending: false, streaming: false };
  });
  return changed ? next : msgs;
}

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
  const stopPromisesRef = useRef<WeakMap<AbortController, Promise<unknown>>>(new WeakMap());
  const detachedControllersRef = useRef<WeakSet<AbortController>>(new WeakSet());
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
      for (const controller of Object.values(abortRefs.current)) {
        detachedControllersRef.current.add(controller);
        controller.abort();
      }
      abortRefs.current = {};
      stopPromisesRef.current = new WeakMap();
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

  const isCurrentRun = useCallback(
    (chatId: string, controller: AbortController) =>
      abortRefs.current[chatId] === controller && !detachedControllersRef.current.has(controller),
    [],
  );

  const cleanupRun = useCallback(
    (chatId: string, controller: AbortController) => {
      if (abortRefs.current[chatId] === controller) {
        delete abortRefs.current[chatId];
        delete liveMsgsRef.current[chatId];
        markBusy(chatId, false);
      }
    },
    [markBusy],
  );

  const detach = useCallback(
    (chatId: string) => {
      const controller = abortRefs.current[chatId];
      if (controller) {
        detachedControllersRef.current.add(controller);
        controller.abort();
        delete abortRefs.current[chatId];
      }
      delete liveMsgsRef.current[chatId];
      markBusy(chatId, false);
    },
    [markBusy],
  );

  const resetAll = useCallback(() => {
    for (const controller of Object.values(abortRefs.current)) {
      detachedControllersRef.current.add(controller);
      controller.abort();
    }
    abortRefs.current = {};
    stopPromisesRef.current = new WeakMap();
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

  const syncAfterAbort = useCallback(
    async (chatId: string, controller: AbortController, fallbackMsgs: ChatMsg[]) => {
      if (detachedControllersRef.current.has(controller)) return;
      const pendingStop = stopPromisesRef.current.get(controller);
      if (pendingStop) {
        await pendingStop;
      }
      if (!isCurrentRun(chatId, controller)) return;
      try {
        const detail = await chatApi.get(chatId);
        if (!isCurrentRun(chatId, controller)) return;
        const next = withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating));
        applyChatMsgs(chatId, next);
        persistChatTurn(chatId);
      } catch {
        if (!isCurrentRun(chatId, controller)) return;
        applyChatMsgs(chatId, clearStreamingFlags(liveMsgsRef.current[chatId] ?? fallbackMsgs));
        persistChatTurn(chatId);
      }
    },
    [applyChatMsgs, isCurrentRun, persistChatTurn],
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
        if (!isCurrentRun(chatId, controller)) return;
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

      const onAbort = () => pacer.stop(false);
      if (controller.signal.aborted) {
        pacer.stop(false);
      } else {
        controller.signal.addEventListener("abort", onAbort, { once: true });
      }

      try {
        await readChatStream(response, (event) => {
          if (event.type === "message" && event.content) {
            pacer.push(event.content);
          } else if (event.type === "error") {
            throw new Error(event.detail || "Ошибка стрима.");
          }
        });
        await pacer.drain();
        if (controller.signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (pacer.isStopped() || !isCurrentRun(chatId, controller)) return;
        patchBot({
          text: pacer.getReply().trim() || last?.text.trim() || "Пустой ответ от сервера.",
          pending: false,
          streaming: false,
        });
        persistChatTurn(chatId);
      } catch (err) {
        pacer.stop(false);
        if (isAbortError(err)) {
          await syncAfterAbort(chatId, controller, current);
        } else if (isCurrentRun(chatId, controller)) {
          const detail = getErrorMessage(err, "Не удалось связаться с сервером.");
          patchBot({
            text: pacer.getReply(),
            pending: false,
            streaming: false,
            error: detail,
          });
          if (activeChatIdRef.current !== chatId) {
            showToast(detail, 3200, "warn");
          }
        }
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
        pacer.stop(false);
        cleanupRun(chatId, controller);
      }
    },
    [applyChatMsgs, cleanupRun, isCurrentRun, persistChatTurn, showToast, syncAfterAbort],
  );

  const attach = useCallback(
    async (chatId: string, initialMsgs?: ChatMsg[]) => {
      if (abortRefs.current[chatId]) return;
      if (initialMsgs && initialMsgs.length > 0) {
        liveMsgsRef.current[chatId] = initialMsgs;
      }
      const controller = new AbortController();
      abortRefs.current[chatId] = controller;
      markBusy(chatId, true);
      const fallback = initialMsgs ?? liveMsgsRef.current[chatId] ?? [];
      try {
        const response = await chatApi.stream(chatId, controller.signal);
        if (!response) {
          const detail = await chatApi.get(chatId);
          if (isCurrentRun(chatId, controller)) {
            applyChatMsgs(chatId, toChatMsgs(detail.messages));
          }
          return;
        }
        await followStream(chatId, response, controller);
      } catch (err) {
        if (isAbortError(err)) {
          await syncAfterAbort(chatId, controller, fallback);
        } else if (isCurrentRun(chatId, controller)) {
          try {
            const detail = await chatApi.get(chatId);
            if (isCurrentRun(chatId, controller)) {
              applyChatMsgs(
                chatId,
                withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating)),
              );
            }
          } catch {
            if (isCurrentRun(chatId, controller)) {
              applyChatMsgs(chatId, clearStreamingFlags(liveMsgsRef.current[chatId] ?? fallback));
            }
          }
        }
      } finally {
        cleanupRun(chatId, controller);
      }
    },
    [applyChatMsgs, cleanupRun, followStream, isCurrentRun, markBusy, syncAfterAbort],
  );

  const stop = useCallback((chatId?: string | null) => {
    if (!chatId) return;
    const controller = abortRefs.current[chatId];
    const stopReq = chatApi.stop(chatId).catch(() => {});
    if (controller) {
      stopPromisesRef.current.set(controller, stopReq);
      controller.abort();
    }
  }, []);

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
      if (activeChatIdRef.current === chatId) {
        setChat("");
      }
      persistChatTurn(chatId, baseMsgs.length === 0 ? text : undefined);

      const controller = new AbortController();
      abortRefs.current[chatId] = controller;
      sendingRef.current = false;

      try {
        const response = await chatApi.send({ message: text, chat_id: chatId }, controller.signal);
        await followStream(chatId, response, controller);
      } catch (err) {
        const aborted = isAbortError(err);
        const currentRun = isCurrentRun(chatId, controller);
        const previousSnapshot = liveMsgsRef.current[chatId] ?? initialNext;
        if (aborted) {
          await syncAfterAbort(chatId, controller, previousSnapshot);
        } else if (currentRun) {
          const isActiveChat = activeChatIdRef.current === chatId;
          if (createdNow) {
            void chatApi
              .remove(chatId)
              .catch(() => {})
              .finally(() => {
                void refreshHistory().catch(() => {});
              });
            if (isActiveChat) {
              activeChatIdRef.current = null;
              setActiveChatId(null);
            }
          }
          const detail = getErrorMessage(err, "Не удалось связаться с сервером.");
          showToast(detail, 3200, "warn");
          if (isActiveChat) {
            setMsgs(
              previousSnapshot.map((m) =>
                m.role === "bot" && m.pending
                  ? { ...m, pending: false, streaming: false, error: detail }
                  : m,
              ),
            );
          }
        }
      } finally {
        cleanupRun(chatId, controller);
      }
    },
    [
      applyChatMsgs,
      cleanupRun,
      followStream,
      isCurrentRun,
      markBusy,
      persistChatTurn,
      refreshHistory,
      setActiveChatId,
      setChat,
      setMsgs,
      showToast,
      syncAfterAbort,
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
