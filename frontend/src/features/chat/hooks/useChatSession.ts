/** Thin React adapter over lib/chatStreamStore.ts using useSyncExternalStore. */

import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { chatApi, readChatStream } from "../../../api";
import type { ChatMsg } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";
import { createChatStreamStore, type TurnFinishOutcome } from "../lib/chatStreamStore";

import type { ShowToast } from "../../../shared/providers/ToastProvider";

type Deps = {
  msgs: ChatMsg[];
  setMsgs: Dispatch<SetStateAction<ChatMsg[]>>;
  activeChatId: string | null;
  activeChatIdRef?: MutableRefObject<string | null>;
  setActiveChatId: Dispatch<SetStateAction<string | null>>;
  persistChatTurn: (chatId: string, titleSource?: string) => void;
  refreshHistory: () => Promise<unknown>;
  setChat: Dispatch<SetStateAction<string>>;
  config: PublicConfig;
  showToast: ShowToast;
  onTurnFinished?: (chatId: string, outcome: TurnFinishOutcome) => void;
};

export function useChatSession(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const internalActiveChatIdRef = useRef(deps.activeChatId);
  if (!deps.activeChatIdRef) {
    internalActiveChatIdRef.current = deps.activeChatId;
  }
  const activeChatIdRef = deps.activeChatIdRef ?? internalActiveChatIdRef;

  const storeRef = useRef<ReturnType<typeof createChatStreamStore> | null>(null);
  if (!storeRef.current) {
    storeRef.current = createChatStreamStore({
      api: chatApi,
      readStream: readChatStream,
      getActiveChatId: () => activeChatIdRef.current,
      setActiveChatId: (chatId) => {
        activeChatIdRef.current = chatId;
        depsRef.current.setActiveChatId(chatId);
      },
      getActiveMsgs: () => depsRef.current.msgs,
      setActiveMsgs: (next) => depsRef.current.setMsgs(next),
      clearDraft: () => depsRef.current.setChat(""),
      persistChatTurn: (chatId, titleSource) =>
        depsRef.current.persistChatTurn(chatId, titleSource),
      refreshHistory: () => depsRef.current.refreshHistory(),
      getMessageMaxLength: () => depsRef.current.config.message_max_length,
      showToast: (message, tone, durationMs) => depsRef.current.showToast(message, tone, durationMs),
      onTurnFinished: (chatId, outcome) => depsRef.current.onTurnFinished?.(chatId, outcome),
    });
  }

  const store = storeRef.current;
  const busyChatIds = useSyncExternalStore(
    store.subscribe,
    store.getBusyChatIds,
    store.getBusyChatIds,
  );

  useEffect(() => () => store.resetAll(), [store]);

  return {
    busyChatIds,
    isChatBusy: store.isChatBusy,
    send: store.send,
    stop: store.stop,
    attach: store.attach,
    detach: store.detach,
    resetAll: store.resetAll,
    getLiveChat: store.getLiveChat,
  };
}
