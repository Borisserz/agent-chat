/** Sidebar chat history row with inline rename, context menu, pin, and folder move. */

import { useEffect, useRef, useState } from "react";
import type { HistoryFolder, HistoryItem } from "../../../domain/chatHistory";
import { clampMenuPoint } from "../../../domain/historyRowMenu";
import { useConfirm } from "../../../shared/ConfirmModal";
import { IconChevron, IconPin } from "../../../shared/icons";
import { formatMeta } from "./sidebarFormat";

type RowMenuState = {
  x: number;
  y: number;
  folderOpen: boolean;
};

type Props = {
  item: HistoryItem;
  folders: HistoryFolder[];
  onOpen: () => void;
  onTogglePin: () => void;
  onRename: (title: string) => void;
  onMoveToFolder: (folderId: string | null) => void;
  onDelete: () => void;
  onStop?: () => void;
  busy: boolean;
  generating: boolean;
  titleMaxLength: number;
};

export function SidebarRow({
  item,
  folders,
  onOpen,
  onTogglePin,
  onRename,
  onMoveToFolder,
  onDelete,
  onStop,
  busy,
  generating,
  titleMaxLength,
}: Props) {
  const [menu, setMenu] = useState<RowMenuState | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState(item.title);
  const menuRef = useRef<HTMLDivElement>(null);
  const confirm = useConfirm();

  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const onPointer = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [menu]);

  useEffect(() => {
    if (!menu || !menuRef.current) return;
    const id = window.requestAnimationFrame(() => {
      const node = menuRef.current;
      if (!node) return;
      const box = node.getBoundingClientRect();
      const next = clampMenuPoint(
        { x: menu.x, y: menu.y },
        { width: box.width, height: box.height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      if (next.x === menu.x && next.y === menu.y) return;
      setMenu((cur) => (cur ? { ...cur, x: next.x, y: next.y } : cur));
    });
    return () => window.cancelAnimationFrame(id);
  }, [menu]);

  const askDelete = () => {
    void (async () => {
      const ok = await confirm({
        title: "Удалить чат?",
        eyebrow: "чат · удаление",
        message: `Чат «${item.title}» пропадёт из списка.`,
        confirmLabel: "Удалить",
        danger: true,
      });
      if (ok) onDelete();
    })();
  };

  return (
    <li
      className={`liber-hist-row${item.pinned ? " is-pinned" : ""}`}
      onContextMenu={(event) => {
        if (busy) return;
        event.preventDefault();
        event.stopPropagation();
        setMenu({
          x: event.clientX,
          y: event.clientY,
          folderOpen: false,
        });
      }}
    >
      {renaming ? (
        <input
          className="liber-hist-rename"
          value={titleDraft}
          autoFocus
          maxLength={titleMaxLength}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => {
            onRename(titleDraft);
            setRenaming(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              onRename(titleDraft);
              setRenaming(false);
            }
            if (e.key === "Escape") setRenaming(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="liber-sidebar-history-item"
          onClick={onOpen}
          title={item.title}
        >
          {item.pinned ? (
            <IconPin size={12} className="liber-hist-pin-mark" />
          ) : null}
          <span className="liber-sidebar-history-title">{item.title}</span>
          <span className="liber-sidebar-history-meta">
            {generating ? "Пишет ответ…" : formatMeta(item.savedAt)}
          </span>
        </button>
      )}
      {menu ? (
        <div
          ref={menuRef}
          className="liber-hist-context"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            role="menuitem"
            disabled={busy}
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
            disabled={busy}
            onClick={() => {
              setTitleDraft(item.title);
              setRenaming(true);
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
          <div className="liber-hist-context-sub">
            <button
              type="button"
              role="menuitem"
              aria-expanded={menu.folderOpen}
              disabled={busy}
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
              <div className="liber-hist-context-folders" role="group">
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
            disabled={busy}
            onClick={() => {
              setMenu(null);
              askDelete();
            }}
          >
            Удалить
          </button>
        </div>
      ) : null}
    </li>
  );
}
