/** Internal context eliminating prop-drilling across Sidebar, Folder, RowList, and Row. */

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";

export type ChatRowHandlers = {
  onOpenHistory: (
    item: HistoryItem,
    target?: { messageId?: string | null; query?: string },
  ) => void;
  onTogglePin: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onMoveToFolder: (chatId: string, folderId: string | null) => void;
  onDeleteChat: (chatId: string) => void;
  onStopChat?: (chatId: string) => void;
};

export type FolderHandlers = {
  onCreateFolder: (name: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
};

export type SidebarStaticActions = {
  folders: HistoryFolder[];
  chatHandlers: ChatRowHandlers;
  folderHandlers: FolderHandlers;
  searchQueryMaxLength: number;
  folderNameMaxLength: number;
  chatTitleMaxLength: number;
};

export type SidebarLiveState = {
  activeChatId: string | null;
  history: HistoryItem[];
  generatingChatIds: ReadonlySet<string>;
};

export type SidebarActionsValue = SidebarStaticActions & SidebarLiveState;

const SidebarStaticContext = createContext<SidebarStaticActions | null>(null);
const SidebarLiveContext = createContext<SidebarLiveState | null>(null);

export function SidebarActionsProvider({
  value,
  children,
}: {
  value: SidebarActionsValue;
  children: ReactNode;
}) {
  const staticValue = useMemo<SidebarStaticActions>(
    () => ({
      folders: value.folders,
      chatHandlers: value.chatHandlers,
      folderHandlers: value.folderHandlers,
      searchQueryMaxLength: value.searchQueryMaxLength,
      folderNameMaxLength: value.folderNameMaxLength,
      chatTitleMaxLength: value.chatTitleMaxLength,
    }),
    [
      value.folders,
      value.chatHandlers,
      value.folderHandlers,
      value.searchQueryMaxLength,
      value.folderNameMaxLength,
      value.chatTitleMaxLength,
    ],
  );
  const liveValue = useMemo<SidebarLiveState>(
    () => ({
      activeChatId: value.activeChatId,
      history: value.history,
      generatingChatIds: value.generatingChatIds,
    }),
    [value.activeChatId, value.history, value.generatingChatIds],
  );

  return (
    <SidebarStaticContext.Provider value={staticValue}>
      <SidebarLiveContext.Provider value={liveValue}>
        {children}
      </SidebarLiveContext.Provider>
    </SidebarStaticContext.Provider>
  );
}

export function useSidebarStaticActions(): SidebarStaticActions {
  const ctx = useContext(SidebarStaticContext);
  if (!ctx) {
    throw new Error("useSidebarStaticActions must be used inside SidebarActionsProvider");
  }
  return ctx;
}

export function useSidebarActions(): SidebarActionsValue {
  const staticCtx = useContext(SidebarStaticContext);
  const liveCtx = useContext(SidebarLiveContext);
  if (!staticCtx || !liveCtx) {
    throw new Error("useSidebarActions must be used inside SidebarActionsProvider");
  }
  return useMemo(() => ({ ...staticCtx, ...liveCtx }), [staticCtx, liveCtx]);
}
