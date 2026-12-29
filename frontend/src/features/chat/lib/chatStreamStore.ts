/** Pure, testable per-chat streaming store (send / stop / attach / detach / abort recovery). */

import { StreamInterruptedError, type ChatStreamEvent } from "../../../api/sse";
import { getErrorMessage, isAbortError } from "../../../core/errors";
import type { ChatMessagePublic, ChatMsg, ChatSendRequest, DocumentPublic } from "../../../types/chat";
import { toChatMsgs, uid, withGeneratingState } from "./chatMappers";
import { isImageDocument } from "./documents";
import { createStreamPacer } from "./streamPacer";

export function getDefaultAttachmentPrompt(attachments: DocumentPublic[]): string {
  if (attachments.length === 0) return "Проанализируй прикреплённые документы.";
  const imageCount = attachments.filter((doc) => isImageDocument(doc)).length;
  if (imageCount === attachments.length) {
    return imageCount === 1
      ? "Опиши и проанализируй прикреплённое изображение."
      : "Опиши и проанализируй прикреплённые изображения.";
  }
  if (imageCount > 0) {
    return "Проанализируй прикреплённые файлы.";
  }
  return "Проанализируй прикреплённые документы.";
}

export type ChatStreamApi = {
  create: () => Promise<{ id: string }>;
  get: (chatId: string) => Promise<{ messages: ChatMessagePublic[]; generating?: boolean }>;
  send: (payload: ChatSendRequest, signal?: AbortSignal) => Promise<Response>;
  stream: (chatId: string, signal?: AbortSignal) => Promise<Response | null>;
  stop: (chatId: string) => Promise<unknown>;
  remove: (chatId: string) => Promise<unknown>;
};

export type SendMessageOptions = {
  documentIds?: string[];
  attachments?: DocumentPublic[];
  preserveDraft?: boolean;
  ensureChatId?: () => Promise<string | null>;
  onSent?: (chatId: string) => void;
  onSendFailed?: (chatId: string, info?: { remainingMessages: number }) => void;
  onUsage?: (chatId: string, tokens: number) => void;
};

export type TurnFinishOutcome = "done" | "aborted" | "error";

export type ChatStreamStoreDeps = {
  api: ChatStreamApi;
  readStream: (response: Response, onEvent: (event: ChatStreamEvent) => void) => Promise<void>;
  getActiveChatId: () => string | null;
  setActiveChatId: (chatId: string | null) => void;
  getActiveMsgs: () => ChatMsg[];
  setActiveMsgs: (msgs: ChatMsg[]) => void;
  clearDraft: () => void;
  persistChatTurn: (chatId: string, titleSource?: string) => void;
  refreshHistory: () => Promise<unknown>;
  getMessageMaxLength: () => number;
  showToast: (message: string, tone?: "default" | "warn", durationMs?: number) => void;
  onTurnFinished?: (chatId: string, outcome: TurnFinishOutcome) => void;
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

export function createChatStreamStore(deps: ChatStreamStoreDeps) {
  let busyChatIds: string[] = [];
  const listeners = new Set<() => void>();
  const abortMap = new Map<string, AbortController>();
  const liveMsgs = new Map<string, ChatMsg[]>();
  const stopPromises = new WeakMap<AbortController, Promise<unknown>>();
  const detached = new WeakSet<AbortController>();
  let sending = false;

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const markBusy = (chatId: string, on: boolean) => {
    const has = busyChatIds.includes(chatId);
    if (on && !has) {
      busyChatIds = [...busyChatIds, chatId];
      emit();
    } else if (!on && has) {
      busyChatIds = busyChatIds.filter((id) => id !== chatId);
      emit();
    }
  };

  const isCurrentRun = (chatId: string, controller: AbortController) =>
    abortMap.get(chatId) === controller && !detached.has(controller);

  const cleanupRun = (chatId: string, controller: AbortController) => {
    if (abortMap.get(chatId) === controller) {
      abortMap.delete(chatId);
      liveMsgs.delete(chatId);
      markBusy(chatId, false);
    }
  };

  const applyChatMsgs = (chatId: string, next: ChatMsg[]) => {
    liveMsgs.set(chatId, next);
    if (deps.getActiveChatId() === chatId) {
      deps.setActiveMsgs(next);
    }
  };

  const syncAfterAbort = async (
    chatId: string,
    controller: AbortController,
    fallbackMsgs: ChatMsg[],
  ) => {
    if (detached.has(controller)) return;
    const pendingStop = stopPromises.get(controller);
    if (pendingStop) await pendingStop;
    if (!isCurrentRun(chatId, controller)) return;
    try {
      const detail = await deps.api.get(chatId);
      if (!isCurrentRun(chatId, controller)) return;
      applyChatMsgs(chatId, withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating)));
      deps.persistChatTurn(chatId);
    } catch {
      if (!isCurrentRun(chatId, controller)) return;
      applyChatMsgs(chatId, clearStreamingFlags(liveMsgs.get(chatId) ?? fallbackMsgs));
      deps.persistChatTurn(chatId);
    }
  };

  const followStream = async (
    chatId: string,
    response: Response,
    controller: AbortController,
    onUsage?: (chatId: string, tokens: number) => void,
  ) => {
    const current = liveMsgs.get(chatId) ?? [];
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
      const snapshot = liveMsgs.get(chatId) ?? current;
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

    let sawTerminal = false;
    let outcome: TurnFinishOutcome = "error";
    try {
      await deps.readStream(response, (event) => {
        if (event.type === "message" && event.content) {
          pacer.push(event.content);
        } else if (event.type === "done") {
          sawTerminal = true;
          const tokens =
            typeof event.prompt_tokens === "number" && event.prompt_tokens > 0
              ? event.prompt_tokens
              : typeof event.total_tokens === "number" && event.total_tokens > 0
                ? event.total_tokens
                : null;
          if (tokens !== null && isCurrentRun(chatId, controller)) {
            onUsage?.(chatId, tokens);
          }
        } else if (event.type === "error") {
          sawTerminal = true;
          throw new Error(event.detail || "Ошибка стрима.");
        }
      });
      await pacer.drain();
      if (controller.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (pacer.isStopped() || !isCurrentRun(chatId, controller)) return;
      if (!sawTerminal) {
        throw new StreamInterruptedError();
      }
      patchBot({
        text: pacer.getReply().trim() || last?.text.trim() || "Пустой ответ от сервера.",
        pending: false,
        streaming: false,
      });
      outcome = "done";
      deps.persistChatTurn(chatId);
    } catch (err) {
      pacer.stop(false);
      if (isAbortError(err)) {
        outcome = "aborted";
        await syncAfterAbort(chatId, controller, current);
      } else if (isCurrentRun(chatId, controller)) {
        const isInterrupted =
          !sawTerminal &&
          (err instanceof StreamInterruptedError ||
            (err instanceof Error && err.name === "StreamInterruptedError"));
        if (isInterrupted) {
          try {
            const detail = await deps.api.get(chatId);
            if (!isCurrentRun(chatId, controller)) return;
            const synced = toChatMsgs(detail.messages);
            const lastSynced = synced[synced.length - 1];
            if (
              !detail.generating &&
              lastSynced &&
              lastSynced.role === "bot" &&
              lastSynced.text.trim()
            ) {
              applyChatMsgs(chatId, withGeneratingState(synced, false));
              outcome = "done";
              deps.persistChatTurn(chatId);
              return;
            }
          } catch {
            if (!isCurrentRun(chatId, controller)) return;
          }
        }
        const detail = getErrorMessage(err, "Не удалось связаться с сервером.");
        patchBot({
          text: pacer.getReply(),
          pending: false,
          streaming: false,
          error: detail,
        });
        if (deps.getActiveChatId() !== chatId) {
          deps.showToast(detail, "warn", 3200);
        }
      }
    } finally {
      controller.signal.removeEventListener("abort", onAbort);
      pacer.stop(false);
      cleanupRun(chatId, controller);
      if (!detached.has(controller)) {
        deps.onTurnFinished?.(chatId, outcome);
      }
    }
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getBusyChatIds: () => busyChatIds,
    isChatBusy: (chatId: string) => abortMap.has(chatId),
    getLiveChat: (chatId: string) => liveMsgs.get(chatId) ?? null,
    detach(chatId: string) {
      const controller = abortMap.get(chatId);
      if (controller) {
        detached.add(controller);
        controller.abort();
        abortMap.delete(chatId);
      }
      liveMsgs.delete(chatId);
      markBusy(chatId, false);
    },
    resetAll() {
      for (const controller of abortMap.values()) {
        detached.add(controller);
        controller.abort();
      }
      abortMap.clear();
      liveMsgs.clear();
      if (busyChatIds.length > 0) {
        busyChatIds = [];
        emit();
      }
    },
    stop(chatId?: string | null) {
      if (!chatId) return;
      const controller = abortMap.get(chatId);
      const stopReq = deps.api.stop(chatId).catch(() => {});
      if (controller) {
        stopPromises.set(controller, stopReq);
        controller.abort();
      }
    },
    async attach(
      chatId: string,
      initialMsgs?: ChatMsg[],
      options?: { onUsage?: (chatId: string, tokens: number) => void },
    ) {
      if (abortMap.has(chatId)) return;
      if (initialMsgs && initialMsgs.length > 0) {
        liveMsgs.set(chatId, initialMsgs);
      }
      const controller = new AbortController();
      abortMap.set(chatId, controller);
      markBusy(chatId, true);
      const fallback = initialMsgs ?? liveMsgs.get(chatId) ?? [];
      try {
        const response = await deps.api.stream(chatId, controller.signal);
        if (!response) {
          const detail = await deps.api.get(chatId);
          if (isCurrentRun(chatId, controller)) {
            applyChatMsgs(chatId, toChatMsgs(detail.messages));
          }
          return;
        }
        await followStream(chatId, response, controller, options?.onUsage);
      } catch (err) {
        if (isAbortError(err)) {
          await syncAfterAbort(chatId, controller, fallback);
        } else if (isCurrentRun(chatId, controller)) {
          try {
            const detail = await deps.api.get(chatId);
            if (isCurrentRun(chatId, controller)) {
              applyChatMsgs(
                chatId,
                withGeneratingState(toChatMsgs(detail.messages), Boolean(detail.generating)),
              );
            }
          } catch {
            if (isCurrentRun(chatId, controller)) {
              applyChatMsgs(chatId, clearStreamingFlags(liveMsgs.get(chatId) ?? fallback));
            }
          }
        }
      } finally {
        cleanupRun(chatId, controller);
      }
    },
    async send(rawText: string, options?: SendMessageOptions) {
      const text = rawText.trim();
      const documentIds = options?.documentIds?.filter(Boolean) ?? [];
      const attachments = options?.attachments?.filter(Boolean) ?? [];
      if ((!text && documentIds.length === 0) || sending) return;
      const currentId = deps.getActiveChatId();
      if (currentId && abortMap.has(currentId)) return;
      const maxLen = deps.getMessageMaxLength();
      if (text.length > maxLen) {
        deps.showToast(`Сообщение длиннее ${maxLen} символов`, "warn", 3200);
        return;
      }

      const baseMsgs = currentId ? deps.getActiveMsgs() : [];
      sending = true;
      let chatId = currentId;
      let createdNow = false;
      let titleSource: string | undefined;
      let initialNext: ChatMsg[];
      let controller: AbortController;
      try {
        if (!chatId) {
          try {
            if (options?.ensureChatId) {
              const ensured = await options.ensureChatId();
              if (!ensured) return;
              chatId = ensured;
            } else {
              const created = await deps.api.create();
              chatId = created.id;
              createdNow = true;
              if (deps.getActiveChatId() === currentId) {
                deps.setActiveChatId(chatId);
              }
            }
          } catch (err) {
            deps.showToast(getErrorMessage(err, "Не удалось создать чат"), "warn", 3200);
            return;
          }
        }

        const outgoingText =
          text || (documentIds.length > 0 ? getDefaultAttachmentPrompt(attachments) : "");
        markBusy(chatId, true);
        const userMsg: ChatMsg = {
          id: uid("u"),
          role: "user",
          text: outgoingText,
          createdAt: Date.now(),
          ...(attachments.length > 0 ? { attachments } : {}),
        };
        const botPending: ChatMsg = {
          id: uid("b"),
          role: "bot",
          text: "",
          pending: true,
          streaming: true,
          createdAt: Date.now(),
        };
        initialNext = [...baseMsgs, userMsg, botPending];
        applyChatMsgs(chatId, initialNext);
        titleSource =
          baseMsgs.length === 0
            ? text || attachments[0]?.original_filename || undefined
            : undefined;

        controller = new AbortController();
        abortMap.set(chatId, controller);
      } finally {
        sending = false;
      }

      const payload: ChatSendRequest =
        documentIds.length > 0
          ? { message: text, chat_id: chatId, document_ids: documentIds }
          : { message: text, chat_id: chatId };

      try {
        const response = await deps.api.send(payload, controller.signal);
        if (isCurrentRun(chatId, controller)) {
          if (deps.getActiveChatId() === chatId && !options?.preserveDraft) {
            deps.clearDraft();
          }
          options?.onSent?.(chatId);
        }
        deps.persistChatTurn(chatId, titleSource);
        await followStream(chatId, response, controller, options?.onUsage);
      } catch (err) {
        const aborted = isAbortError(err);
        const currentRun = isCurrentRun(chatId, controller);
        const previousSnapshot = liveMsgs.get(chatId) ?? initialNext;
        if (aborted) {
          await syncAfterAbort(chatId, controller, previousSnapshot);
        } else if (currentRun) {
          const isActiveChat = deps.getActiveChatId() === chatId;
          if (isActiveChat) {
            applyChatMsgs(chatId, baseMsgs);
          }
          if (createdNow) {
            void deps.api
              .remove(chatId)
              .catch(() => {})
              .finally(() => {
                void deps.refreshHistory().catch(() => {});
              });
            if (isActiveChat) {
              deps.setActiveChatId(null);
            }
          } else {
            options?.onSendFailed?.(chatId, { remainingMessages: baseMsgs.length });
          }
          const detail = getErrorMessage(err, "Не удалось связаться с сервером.");
          deps.showToast(detail, "warn", 3200);
        }
      } finally {
        cleanupRun(chatId, controller);
      }
    },
  };
}
