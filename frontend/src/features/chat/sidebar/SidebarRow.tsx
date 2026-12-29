/** Sidebar chat history row with hover/touch menu trigger, portal context menu, and pin. */

import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
} from "react";
import { createPortal } from "react-dom";
import { formatDateTime } from "../../../core/format";
import { useInlineRename } from "../../../shared/hooks/useInlineRename";
import { usePresence } from "../../../shared/hooks/usePresence";
import { useConfirm } from "../../../shared/ui/ConfirmModal";
import { IconChevron, IconMoreHorizontal, IconPin } from "../../../shared/ui/icons";
import type { HistoryItem } from "../../../types/chat";
import { clampMenuPoint } from "./menuPosition";
import { useSidebarStaticActions } from "./SidebarActionsContext";
import { useSidebarDnd } from "./SidebarDndContext";
import { writeChatDragData } from "./sidebarDnd";
import { useMenuDismiss } from "./useMenuDismiss";

type RowMenuState = {
  x: number;
  y: number;
  folderOpen: boolean;
};

type Props = {
  item: HistoryItem;
  active?: boolean;
  generating: boolean;
};

const MENU_MIN_WIDTH = 180;

export const SidebarRow = memo(function SidebarRow({
  item,
  active = false,
  generating,
}: Props) {
  const { folders, chatHandlers: handlers, chatTitleMaxLength } = useSidebarStaticActions();
  const { draggingChat, startDrag, endDrag } = useSidebarDnd();
  const [menu, setMenu] = useState<RowMenuState | null>(null);
  const lastMenuRef = useRef<RowMenuState | null>(null);
  if (menu) lastMenuRef.current = menu;
  const { mounted: menuMounted, state: menuState } = usePresence(Boolean(menu), 122);
  const renderMenu = menu ?? lastMenuRef.current;
  const menuRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const onRename = useCallback(
    (title: string) => handlers.onRenameChat(item.id, title),
    [handlers, item.id],
  );
  const rename = useInlineRename(item.title, onRename);
  const confirm = useConfirm();
  const closeMenu = useCallback(() => setMenu(null), []);
  const canDrag = !rename.renaming && !menu;
  const isDragging = draggingChat?.id === item.id;

  const handleDragStart = useCallback(
    (event: ReactDragEvent<HTMLLIElement>) => {
      if (!canDrag) {
        event.preventDefault();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest(".hist-row-more")) {
        event.preventDefault();
        return;
      }
      writeChatDragData(event.dataTransfer, item.id);
      startDrag({ id: item.id, folderId: item.folderId ?? null });
    },
    [canDrag, item.folderId, item.id, startDrag],
  );

  useMenuDismiss({
    open: Boolean(menu),
    onClose: closeMenu,
    menuRef,
    excludeRefs: [moreBtnRef],
    triggerRef: moreBtnRef,
    manageFocus: true,
    closeOnExternalScroll: true,
  });

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const box = menuRef.current.getBoundingClientRect();
    const next = clampMenuPoint(
      { x: menu.x, y: menu.y },
      { width: box.width, height: box.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    if (next.x === menu.x && next.y === menu.y) return;
    setMenu((cur) => (cur ? { ...cur, x: next.x, y: next.y } : cur));
  }, [menu]);

  const askDelete = () => {
    void (async () => {
      const ok = await confirm({
        title: "Удалить чат?",
        eyebrow: "Чат",
        message: `Чат «${item.title}» пропадёт из списка.`,
        confirmLabel: "Удалить",
        danger: true,
      });
      if (ok) handlers.onDeleteChat(item.id);
    })();
  };

  return (
    <li
      className={`hist-row${item.pinned ? " is-pinned" : ""}${active ? " is-active" : ""}${menu ? " is-menu-open" : ""}${isDragging ? " is-dragging" : ""}`}
      draggable={canDrag}
      onDragStart={handleDragStart}
      onDragEnd={endDrag}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMenu({ x: event.clientX, y: event.clientY, folderOpen: false });
      }}
    >
      {rename.renaming ? (
        <input
          className="hist-rename"
          value={rename.draft}
          autoFocus
          maxLength={chatTitleMaxLength}
          aria-label="Новое название чата"
          onChange={(e) => rename.setDraft(e.target.value)}
          onBlur={rename.commitRename}
          onKeyDown={rename.handleKeyDown}
        />
      ) : (
        <>
          <button
            type="button"
            className="sidebar-history-item"
            aria-current={active ? "page" : undefined}
            onClick={() => handlers.onOpenHistory(item)}
            title={item.title}
          >
            <span className="sidebar-history-title-row">
              {item.pinned ? <IconPin size={13} className="hist-pin-mark" /> : null}
              <span className="sidebar-history-title">{item.title}</span>
            </span>
            <span className="sidebar-history-meta">
              {generating ? "Пишет ответ…" : formatDateTime(item.savedAt)}
            </span>
          </button>
          <button
            ref={moreBtnRef}
            type="button"
            className="hist-row-more"
            aria-label="Действия с чатом"
            aria-haspopup="menu"
            aria-expanded={Boolean(menu)}
            title="Действия"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu((cur) =>
                cur
                  ? null
                  : { x: rect.right - MENU_MIN_WIDTH, y: rect.bottom + 4, folderOpen: false },
              );
            }}
          >
            <IconMoreHorizontal size={15} />
          </button>
        </>
      )}

      {menuMounted && renderMenu && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              className="hist-context"
              data-state={menuState}
              role="menu"
              aria-hidden={menuState === "closing" || undefined}
              style={{ left: renderMenu.x, top: renderMenu.y }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  handlers.onTogglePin(item.id);
                  setMenu(null);
                }}
              >
                {item.pinned ? "Открепить" : "Закрепить"}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  rename.startRename();
                  setMenu(null);
                }}
              >
                Переименовать
              </button>
              {generating && handlers.onStopChat ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    handlers.onStopChat?.(item.id);
                    setMenu(null);
                  }}
                >
                  Остановить
                </button>
              ) : null}
              <div className="hist-context-sub">
                <button
                  type="button"
                  role="menuitem"
                  aria-expanded={renderMenu.folderOpen}
                  onClick={() =>
                    setMenu((cur) => (cur ? { ...cur, folderOpen: !cur.folderOpen } : cur))
                  }
                >
                  В папку
                  <IconChevron size={12} className={renderMenu.folderOpen ? "is-open" : ""} />
                </button>
                {renderMenu.folderOpen ? (
                  <div className="hist-context-folders" role="group">
                    <button
                      type="button"
                      role="menuitem"
                      className={!item.folderId ? "is-active" : undefined}
                      onClick={() => {
                        handlers.onMoveToFolder(item.id, null);
                        setMenu(null);
                      }}
                    >
                      Без папки
                    </button>
                    {folders.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        role="menuitem"
                        className={item.folderId === f.id ? "is-active" : undefined}
                        onClick={() => {
                          handlers.onMoveToFolder(item.id, f.id);
                          setMenu(null);
                        }}
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                onClick={() => {
                  setMenu(null);
                  askDelete();
                }}
              >
                Удалить
              </button>
            </div>,
            document.body,
          )
        : null}
    </li>
  );
});
