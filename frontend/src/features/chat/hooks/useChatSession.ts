/** Thin React adapter over lib/chatStreamStore.ts using useSyncExternalStore. */

import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import { chatApi, readChatStream } from "../../../api";
import type { ChatMsg } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";
import { createChatStreamStore } from "../lib/chatStreamStore";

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

export function useChatSession(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const activeChatIdRef = useRef(deps.activeChatId);
  activeChatIdRef.current = deps.activeChatId;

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
      showToast: (message, ms, tone) => depsRef.current.showToast(message, ms, tone),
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
    send: store.send,
    stop: store.stop,
    attach: store.attach,
    detach: store.detach,
    resetAll: store.resetAll,
    getLiveChat: store.getLiveChat,
  };
}
