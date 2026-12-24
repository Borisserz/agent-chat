/** Internal context sharing active sidebar chat drag state across rows and drop zones. */

import { createContext, useContext, type ReactNode } from "react";
import type { DraggingChat } from "./sidebarDnd";

export type SidebarDndValue = {
  draggingChat: DraggingChat | null;
  validChatIds: ReadonlySet<string>;
  startDrag: (chat: DraggingChat) => void;
  endDrag: () => void;
};

const EMPTY_CHAT_IDS: ReadonlySet<string> = new Set();

const NOOP_DND: SidebarDndValue = {
  draggingChat: null,
  validChatIds: EMPTY_CHAT_IDS,
  startDrag: () => {},
  endDrag: () => {},
};

const SidebarDndContext = createContext<SidebarDndValue>(NOOP_DND);

export function SidebarDndProvider({
  value,
  children,
}: {
  value: SidebarDndValue;
  children: ReactNode;
}) {
  return <SidebarDndContext.Provider value={value}>{children}</SidebarDndContext.Provider>;
}

export function useSidebarDnd(): SidebarDndValue {
  return useContext(SidebarDndContext);
}
