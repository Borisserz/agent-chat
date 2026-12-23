/** Internal context eliminating prop-drilling across Sidebar, Folder, RowList, and Row. */

import { createContext, useContext, type ReactNode } from "react";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";

export type ChatRowHandlers = {
  onOpenHistory: (item: HistoryItem, target?: { messageId?: string | null }) => void;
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

export type SidebarActionsValue = {
  activeChatId: string | null;
  history: HistoryItem[];
  folders: HistoryFolder[];
  generatingChatIds: ReadonlySet<string>;
  chatHandlers: ChatRowHandlers;
  folderHandlers: FolderHandlers;
  searchQueryMaxLength: number;
  folderNameMaxLength: number;
  chatTitleMaxLength: number;
};

const SidebarActionsContext = createContext<SidebarActionsValue | null>(null);

export function SidebarActionsProvider({
  value,
  children,
}: {
  value: SidebarActionsValue;
  children: ReactNode;
}) {
  return (
    <SidebarActionsContext.Provider value={value}>
      {children}
    </SidebarActionsContext.Provider>
  );
}

export function useSidebarActions(): SidebarActionsValue {
  const ctx = useContext(SidebarActionsContext);
  if (!ctx) {
    throw new Error("useSidebarActions must be used inside SidebarActionsProvider");
  }
  return ctx;
}
