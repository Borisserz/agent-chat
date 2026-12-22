/** Shared list wrapper rendering SidebarRow items from grouped handlers. */

import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { SidebarRow } from "./SidebarRow";

export type ChatRowHandlers = {
  onOpenHistory: (item: HistoryItem) => void;
  onTogglePin: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onMoveToFolder: (chatId: string, folderId: string | null) => void;
  onDeleteChat: (chatId: string) => void;
  onStopChat?: (chatId: string) => void;
};

type Props = {
  items: HistoryItem[];
  folders: HistoryFolder[];
  activeChatId?: string | null;
  handlers: ChatRowHandlers;
  generatingChatIds: string[];
  titleMaxLength: number;
  className?: string;
  emptyLabel?: string;
};

export function SidebarRowList({
  items,
  folders,
  activeChatId = null,
  handlers,
  generatingChatIds,
  titleMaxLength,
  className = "hist-flat",
  emptyLabel,
}: Props) {
  return (
    <ul className={className}>
      {items.length === 0 && emptyLabel ? (
        <li className="hist-empty-folder">{emptyLabel}</li>
      ) : (
        items.map((item) => (
          <SidebarRow
            key={item.id}
            item={item}
            folders={folders}
            active={item.id === activeChatId}
            generating={generatingChatIds.includes(item.id)}
            titleMaxLength={titleMaxLength}
            onOpen={() => handlers.onOpenHistory(item)}
            onTogglePin={() => handlers.onTogglePin(item.id)}
            onRename={(title) => handlers.onRenameChat(item.id, title)}
            onMoveToFolder={(fid) => handlers.onMoveToFolder(item.id, fid)}
            onDelete={() => handlers.onDeleteChat(item.id)}
            onStop={handlers.onStopChat ? () => handlers.onStopChat?.(item.id) : undefined}
          />
        ))
      )}
    </ul>
  );
}
