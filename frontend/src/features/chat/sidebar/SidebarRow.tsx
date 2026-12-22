/** Sidebar chat history row with hover/touch menu trigger, portal context menu, and pin. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatDateTime } from "../../../core/format";
import { useInlineRename } from "../../../shared/hooks/useInlineRename";
import { useConfirm } from "../../../shared/ui/ConfirmModal";
import { IconChevron, IconMoreHorizontal, IconPin } from "../../../shared/ui/icons";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { clampMenuPoint } from "./menuPosition";

type RowMenuState = {
  x: number;
  y: number;
  folderOpen: boolean;
};

type Props = {
  item: HistoryItem;
  folders: HistoryFolder[];
  active?: boolean;
  onOpen: () => void;
  onTogglePin: () => void;
  onRename: (title: string) => void;
  onMoveToFolder: (folderId: string | null) => void;
  onDelete: () => void;
  onStop?: () => void;
  generating: boolean;
  titleMaxLength: number;
};

const MENU_MIN_WIDTH = 180;

export function SidebarRow({
  item,
  folders,
  active = false,
  onOpen,
  onTogglePin,
  onRename,
  onMoveToFolder,
  onDelete,
  onStop,
  generating,
  titleMaxLength,
}: Props) {
  const [menu, setMenu] = useState<RowMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const rename = useInlineRename(item.title, onRename);
  const confirm = useConfirm();

  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || moreBtnRef.current?.contains(target))) {
        return;
      }
      setMenu(null);
    };
    const onResize = () => setMenu(null);
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu]);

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
      if (ok) onDelete();
    })();
  };

  return (
    <li
      className={`hist-row${item.pinned ? " is-pinned" : ""}${active ? " is-active" : ""}${menu ? " is-menu-open" : ""}`}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMenu({
          x: event.clientX,
          y: event.clientY,
          folderOpen: false,
        });
      }}
    >
      {rename.renaming ? (
        <input
          className="hist-rename"
          value={rename.draft}
          autoFocus
          maxLength={titleMaxLength}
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
            onClick={onOpen}
            title={item.title}
          >
            <span className="sidebar-history-title-row">
              {item.pinned ? <IconPin size={12} className="hist-pin-mark" /> : null}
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
                  : {
                      x: rect.right - MENU_MIN_WIDTH,
                      y: rect.bottom + 4,
                      folderOpen: false,
                    },
              );
            }}
          >
            <IconMoreHorizontal size={15} />
          </button>
        </>
      )}

      {menu && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              className="hist-context"
              role="menu"
              style={{ left: menu.x, top: menu.y }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onTogglePin();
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
              {generating && onStop ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onStop();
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
                  aria-expanded={menu.folderOpen}
                  onClick={() =>
                    setMenu((cur) =>
                      cur ? { ...cur, folderOpen: !cur.folderOpen } : cur,
                    )
                  }
                >
                  В папку
                  <IconChevron size={12} className={menu.folderOpen ? "is-open" : ""} />
                </button>
                {menu.folderOpen ? (
                  <div className="hist-context-folders" role="group">
                    <button
                      type="button"
                      role="menuitem"
                      className={!item.folderId ? "is-active" : undefined}
                      onClick={() => {
                        onMoveToFolder(null);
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
                          onMoveToFolder(f.id);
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
}
