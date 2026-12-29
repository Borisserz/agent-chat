/** Collapsible sidebar folder group with controlled persistence and chat drop target. */

import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
} from "react";
import { useInlineRename } from "../../../shared/hooks/useInlineRename";
import { useConfirm } from "../../../shared/ui/ConfirmModal";
import { IconChevron, IconEdit, IconFolder, IconTrash } from "../../../shared/ui/icons";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { useSidebarStaticActions } from "./SidebarActionsContext";
import { useSidebarDnd } from "./SidebarDndContext";
import { canDropChatOnFolder, isChatDragTransfer, readChatDragId } from "./sidebarDnd";
import { SidebarRowList } from "./SidebarRowList";

type Props = {
  folder: HistoryFolder;
  items: HistoryItem[];
  open: boolean;
  onToggleOpen: (folderId: string) => void;
  onDropChat: (chatId: string, folderId: string) => void;
};

export const SidebarFolder = memo(function SidebarFolder({
  folder,
  items,
  open,
  onToggleOpen,
  onDropChat,
}: Props) {
  const { folderHandlers, folderNameMaxLength } = useSidebarStaticActions();
  const { draggingChat, validChatIds, endDrag } = useSidebarDnd();
  const [dropOver, setDropOver] = useState(false);
  const dragDepthRef = useRef(0);
  const onRename = useCallback(
    (name: string) => folderHandlers.onRenameFolder(folder.id, name),
    [folderHandlers, folder.id],
  );
  const rename = useInlineRename(folder.name, onRename);
  const confirm = useConfirm();

  const acceptsCurrentDrag = canDropChatOnFolder(draggingChat, folder.id);

  useEffect(() => {
    if (!draggingChat || !acceptsCurrentDrag) {
      dragDepthRef.current = 0;
      setDropOver(false);
    }
  }, [draggingChat, acceptsCurrentDrag]);

  const handleDragEnter = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (!acceptsCurrentDrag || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      if (dragDepthRef.current === 1) {
        setDropOver(true);
      }
    },
    [acceptsCurrentDrag, draggingChat],
  );

  const handleDragOver = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (!acceptsCurrentDrag || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (!dropOver) {
        setDropOver(true);
      }
    },
    [acceptsCurrentDrag, draggingChat, dropOver],
  );

  const handleDragLeave = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (!acceptsCurrentDrag || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDropOver(false);
      }
    },
    [acceptsCurrentDrag, draggingChat],
  );

  const handleDrop = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (!acceptsCurrentDrag || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = 0;
      setDropOver(false);
      const chatId = readChatDragId(event.dataTransfer, draggingChat, validChatIds);
      if (chatId) {
        onDropChat(chatId, folder.id);
      } else {
        endDrag();
      }
    },
    [acceptsCurrentDrag, draggingChat, endDrag, folder.id, onDropChat, validChatIds],
  );

  return (
    <section
      className={`hist-group${open ? " is-open" : ""}${dropOver ? " is-drop-target" : ""}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="hist-group-head">
        {rename.renaming ? (
          <div className="hist-group-rename-row">
            <span className="hist-group-ico" aria-hidden="true">
              <IconFolder size={13} />
            </span>
            <input
              className="hist-rename"
              value={rename.draft}
              autoFocus
              maxLength={folderNameMaxLength}
              aria-label="Новое название папки"
              onChange={(e) => rename.setDraft(e.target.value)}
              onBlur={rename.commitRename}
              onKeyDown={rename.handleKeyDown}
            />
          </div>
        ) : (
          <>
            <button
              type="button"
              className="hist-group-toggle"
              aria-expanded={open}
              onClick={() => onToggleOpen(folder.id)}
            >
              <span className={`hist-chev${open ? " is-open" : ""}`}>
                <IconChevron size={12} />
              </span>
              <span className="hist-group-ico" aria-hidden="true">
                <IconFolder size={13} />
              </span>
              <span className="hist-group-title">{folder.name}</span>
              <span className="hist-group-count">{items.length}</span>
            </button>
            <div className="hist-group-tools">
              <button
                type="button"
                className="hist-act"
                title="Переименовать"
                aria-label="Переименовать папку"
                onClick={rename.startRename}
              >
                <IconEdit size={13} />
              </button>
              <button
                type="button"
                className="hist-act hist-act-danger"
                title="Удалить папку"
                aria-label="Удалить папку"
                onClick={async () => {
                  const ok = await confirm({
                    title: "Удалить папку?",
                    eyebrow: "Папка",
                    message: `Удалить папку «${folder.name}»? Все чаты сохранятся в истории.`,
                    confirmLabel: "Удалить папку",
                    danger: true,
                  });
                  if (ok) {
                    folderHandlers.onDeleteFolder(folder.id);
                  }
                }}
              >
                <IconTrash size={13} />
              </button>
            </div>
          </>
        )}
      </div>
      <div className="hist-folder-body" aria-hidden={!open} inert={!open}>
        <div className="hist-folder-inner">
          <SidebarRowList items={items} className="hist-list" emptyLabel="Пусто" />
        </div>
      </div>
    </section>
  );
});
