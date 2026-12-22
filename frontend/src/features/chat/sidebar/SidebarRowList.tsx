/** Shared list wrapper rendering memoized SidebarRow items from SidebarActionsContext. */

import { memo } from "react";
import type { HistoryItem } from "../../../types/chat";
import { useSidebarActions } from "./SidebarActionsContext";
import { SidebarRow } from "./SidebarRow";

type Props = {
  items: HistoryItem[];
  className?: string;
  emptyLabel?: string;
};

export const SidebarRowList = memo(function SidebarRowList({
  items,
  className = "hist-flat",
  emptyLabel,
}: Props) {
  const { activeChatId, generatingChatIds } = useSidebarActions();

  return (
    <ul className={className}>
      {items.length === 0 && emptyLabel ? (
        <li className="hist-empty-folder">{emptyLabel}</li>
      ) : (
        items.map((item) => (
          <SidebarRow
            key={item.id}
            item={item}
            active={item.id === activeChatId}
            generating={generatingChatIds.has(item.id)}
          />
        ))
      )}
    </ul>
  );
});
