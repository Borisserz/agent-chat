/** Shared list wrapper rendering memoized SidebarRow items from grouped handlers. */

import { memo } from "react";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { SidebarRow, type ChatRowHandlers } from "./SidebarRow";

export type { ChatRowHandlers };

type Props = {
  items: HistoryItem[];
  folders: HistoryFolder[];
  activeChatId?: string | null;
  handlers: ChatRowHandlers;
  generatingChatIds: ReadonlySet<string>;
  titleMaxLength: number;
  className?: string;
  emptyLabel?: string;
};

export const SidebarRowList = memo(function SidebarRowList({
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
            generating={generatingChatIds.has(item.id)}
            titleMaxLength={titleMaxLength}
            handlers={handlers}
          />
        ))
      )}
    </ul>
  );
});
