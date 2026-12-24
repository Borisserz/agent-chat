/** Pure drag-and-drop payload and target guards for sidebar chat rows and folders. */

export const CHAT_DRAG_MIME = "application/x-agent-chat-id";

export type DraggingChat = {
  id: string;
  folderId: string | null;
};

type DragTransferWrite = Pick<DataTransfer, "effectAllowed" | "setData">;
type DragTransferRead = {
  types?: ArrayLike<string>;
  getData?: (format: string) => string;
};

export function writeChatDragData(dataTransfer: DragTransferWrite, chatId: string): void {
  dataTransfer.effectAllowed = "move";
  dataTransfer.setData(CHAT_DRAG_MIME, chatId);
  dataTransfer.setData("text/plain", chatId);
}

export function isChatDragTransfer(
  dataTransfer: DragTransferRead | null | undefined,
  draggingChat: DraggingChat | null,
): boolean {
  if (draggingChat) return true;
  if (!dataTransfer?.types) return false;
  return Array.from(dataTransfer.types).includes(CHAT_DRAG_MIME);
}

export function readChatDragId(
  dataTransfer: DragTransferRead | null | undefined,
  draggingChat: DraggingChat | null,
  validChatIds?: ReadonlySet<string>,
): string | null {
  const fromCustom = dataTransfer?.getData?.(CHAT_DRAG_MIME)?.trim();
  if (fromCustom) return fromCustom;

  if (draggingChat?.id) return draggingChat.id;

  const fromPlain = dataTransfer?.getData?.("text/plain")?.trim();
  if (fromPlain && validChatIds?.has(fromPlain)) {
    return fromPlain;
  }
  return null;
}

export function canDropChatOnFolder(
  draggingChat: DraggingChat | null,
  targetFolderId: string,
): boolean {
  if (!draggingChat) return true;
  return draggingChat.folderId !== targetFolderId;
}

export function canDropChatOnLooseZone(draggingChat: DraggingChat | null): boolean {
  return draggingChat !== null && draggingChat.folderId !== null;
}
