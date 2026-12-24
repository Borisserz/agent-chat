/** Agent Chat left rail — lean shell consuming SidebarActionsContext. */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { STORAGE_KEYS, readStorage, removeStorage, writeStorage } from "../../../core/storage";
import { IconBrandMark, IconFolder, IconPanelLeft, IconPlus, IconX } from "../../../shared/ui/icons";
import type { AuthUser } from "../../../types/auth";
import type { HistoryItem } from "../../../types/chat";
import { useChatSearch } from "../hooks/useChatSearch";
import { useSidebarActions } from "./SidebarActionsContext";
import { SidebarFolder } from "./SidebarFolder";
import { SidebarFooter } from "./SidebarFooter";
import { SidebarRowList } from "./SidebarRowList";
import { SidebarSearchInput, SidebarSearchResults } from "./SidebarSearch";

export type SidebarFooterConfig = {
  currentUser: AuthUser | null;
  releaseVersion: string;
  releaseUnseen: boolean;
  onOpenRelease: () => void;
  onSettings: () => void;
  onAdmin?: () => void;
  onSignOut?: () => void;
};

type Props = {
  collapsed: boolean;
  onToggle: () => void;
  onNew: () => void;
  footer: SidebarFooterConfig;
};

function groupByDate(items: HistoryItem[]): Array<{ label: string; items: HistoryItem[] }> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;

  const today: HistoryItem[] = [];
  const yesterday: HistoryItem[] = [];
  const week: HistoryItem[] = [];
  const older: HistoryItem[] = [];

  for (const item of items) {
    const ts = item.savedAt || 0;
    if (ts >= startOfToday) today.push(item);
    else if (ts >= startOfYesterday) yesterday.push(item);
    else if (ts >= startOfWeek) week.push(item);
    else older.push(item);
  }

  return [
    { label: "Сегодня", items: today },
    { label: "Вчера", items: yesterday },
    { label: "Последние 7 дней", items: week },
    { label: "Ранее", items: older },
  ].filter((group) => group.items.length > 0);
}

function SectionLabel({ children }: { children: string }) {
  return <p className="hist-section-label">{children}</p>;
}

const SIDEBAR_DEFAULT_WIDTH = 264;
const SIDEBAR_MIN_WIDTH = 220;
const SIDEBAR_MAX_WIDTH = 360;

function clampSidebarWidth(value: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(value)));
}

function readInitialSidebarWidth(): number {
  const raw = readStorage(STORAGE_KEYS.sidebarWidth);
  if (!raw) return SIDEBAR_DEFAULT_WIDTH;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : SIDEBAR_DEFAULT_WIDTH;
}

export const Sidebar = memo(function Sidebar({
  collapsed,
  onToggle,
  onNew,
  footer,
}: Props) {
  const {
    history,
    folders,
    chatHandlers,
    folderHandlers,
    searchQueryMaxLength,
    folderNameMaxLength,
  } = useSidebarActions();
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [sidebarWidth, setSidebarWidth] = useState<number>(readInitialSidebarWidth);
  const [resizing, setResizing] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number; currentWidth: number } | null>(null);
  const search = useChatSearch();

  const updateAndPersistWidth = useCallback((nextWidth: number) => {
    const clamped = clampSidebarWidth(nextWidth);
    setSidebarWidth(clamped);
    writeStorage(STORAGE_KEYS.sidebarWidth, String(clamped));
  }, []);

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    removeStorage(STORAGE_KEYS.sidebarWidth);
  }, []);

  useEffect(() => {
    if (!resizing) return;

    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const next = clampSidebarWidth(drag.startWidth + (event.clientX - drag.startX));
      drag.currentWidth = next;
      setSidebarWidth(next);
    };

    const handlePointerEnd = () => {
      const drag = dragRef.current;
      if (drag) {
        writeStorage(STORAGE_KEYS.sidebarWidth, String(drag.currentWidth));
      }
      dragRef.current = null;
      setResizing(false);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
    };
  }, [resizing]);

  const handleResizerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (collapsed || (event.pointerType === "mouse" && event.button !== 0)) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      dragRef.current = {
        startX: event.clientX,
        startWidth: sidebarWidth,
        currentWidth: sidebarWidth,
      };
      setResizing(true);
    },
    [collapsed, sidebarWidth],
  );

  const handleResizerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (collapsed) return;
      const step = event.shiftKey ? 24 : 12;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        updateAndPersistWidth(sidebarWidth - step);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        updateAndPersistWidth(sidebarWidth + step);
      } else if (event.key === "Home") {
        event.preventDefault();
        updateAndPersistWidth(SIDEBAR_MIN_WIDTH);
      } else if (event.key === "End") {
        event.preventDefault();
        updateAndPersistWidth(SIDEBAR_MAX_WIDTH);
      } else if (event.key === "Enter" || event.key === "0") {
        event.preventDefault();
        resetSidebarWidth();
      }
    },
    [collapsed, resetSidebarWidth, sidebarWidth, updateAndPersistWidth],
  );

  const itemsByFolder = useMemo(() => {
    const map = new Map<string, HistoryItem[]>();
    for (const item of history) {
      if (!item.folderId) continue;
      const list = map.get(item.folderId);
      if (list) list.push(item);
      else map.set(item.folderId, [item]);
    }
    return map;
  }, [history]);
  const pinned = useMemo(() => history.filter((h) => h.pinned), [history]);
  const loose = useMemo(() => history.filter((h) => !h.pinned && !h.folderId), [history]);
  const dateGroups = useMemo(() => groupByDate(loose), [loose]);

  const submitFolder = () => {
    const trimmed = folderName.trim();
    if (!trimmed) {
      setCreating(false);
      return;
    }
    folderHandlers.onCreateFolder(trimmed);
    setFolderName("");
    setCreating(false);
  };

  return (
    <aside
      className={`sidebar${collapsed ? " is-collapsed" : ""}${resizing ? " is-resizing" : ""}`}
      style={{ "--sidebar-w": `${sidebarWidth}px` } as CSSProperties}
      aria-label="Навигация Agent Chat"
      aria-hidden={collapsed}
      inert={collapsed}
    >
      <div className="sidebar-inner">
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <IconBrandMark size={24} />
            <span className="sidebar-word">Agent Chat</span>
          </div>
          <button
            type="button"
            className="sidebar-collapse"
            onClick={onToggle}
            aria-label="Свернуть меню"
            title="Свернуть меню (Ctrl+\)"
            tabIndex={collapsed ? -1 : 0}
          >
            <IconPanelLeft size={16} />
          </button>
        </div>

        <div className="sidebar-primary-actions">
          <button
            type="button"
            className="sidebar-new"
            onClick={onNew}
            title="Новый чат"
            aria-label="Новый чат"
            tabIndex={collapsed ? -1 : 0}
          >
            <IconPlus size={15} />
            <span>Новый чат</span>
          </button>

          <SidebarSearchInput
            query={search.query}
            onQueryChange={search.setQuery}
            maxLength={searchQueryMaxLength}
          />
        </div>

        <div className="sidebar-history" role="navigation" aria-label="Чаты">
          {search.query.trim() ? (
            <SidebarSearchResults
              query={search.query}
              hits={search.hits}
              searching={search.searching}
              error={search.error}
              onOpenHistory={chatHandlers.onOpenHistory}
            />
          ) : (
            <div className="hist-stack">
              {history.length === 0 ? (
                <p className="sidebar-history-empty">Пока пусто — начните первый диалог.</p>
              ) : null}

              {pinned.length > 0 ? (
                <div className="hist-section">
                  <SectionLabel>Закреплённые</SectionLabel>
                  <SidebarRowList items={pinned} />
                </div>
              ) : null}

              <div className="hist-section">
                <div className="hist-section-head">
                  <SectionLabel>Папки</SectionLabel>
                  {!creating ? (
                    <button
                      type="button"
                      className="hist-add-folder"
                      onClick={() => setCreating(true)}
                      title="Новая папка"
                      aria-label="Новая папка"
                    >
                      <IconPlus size={12} />
                    </button>
                  ) : null}
                </div>

                {creating ? (
                  <form
                    className="hist-create"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitFolder();
                    }}
                  >
                    <span className="hist-create-icon" aria-hidden>
                      <IconFolder size={14} />
                    </span>
                    <input
                      value={folderName}
                      onChange={(e) => setFolderName(e.target.value)}
                      placeholder="Название папки…"
                      maxLength={folderNameMaxLength}
                      autoFocus
                      aria-label="Название папки"
                    />
                    <button
                      type="submit"
                      className="hist-create-go"
                      disabled={!folderName.trim()}
                    >
                      Создать
                    </button>
                    <button
                      type="button"
                      className="hist-create-cancel"
                      aria-label="Отмена"
                      title="Отмена"
                      onClick={() => {
                        setCreating(false);
                        setFolderName("");
                      }}
                    >
                      <IconX size={13} />
                    </button>
                  </form>
                ) : null}

                {folders.length === 0 && !creating ? (
                  <p className="hist-hint">Нет папок</p>
                ) : (
                  <div className="hist-folders">
                    {folders.map((folder) => (
                      <SidebarFolder
                        key={folder.id}
                        folder={folder}
                        items={itemsByFolder.get(folder.id) ?? []}
                      />
                    ))}
                  </div>
                )}
              </div>

              {dateGroups.map((group) => (
                <div key={group.label} className="hist-section">
                  <SectionLabel>{group.label}</SectionLabel>
                  <SidebarRowList items={group.items} />
                </div>
              ))}
            </div>
          )}
        </div>

        <SidebarFooter
          collapsed={collapsed}
          currentUser={footer.currentUser}
          releaseVersion={footer.releaseVersion}
          releaseUnseen={footer.releaseUnseen}
          onOpenRelease={footer.onOpenRelease}
          onAdmin={footer.onAdmin}
          onSettings={footer.onSettings}
          onSignOut={footer.onSignOut}
        />
      </div>
      <div
        className="sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Изменить ширину боковой панели"
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        aria-valuenow={sidebarWidth}
        tabIndex={collapsed ? -1 : 0}
        onPointerDown={handleResizerPointerDown}
        onDoubleClick={resetSidebarWidth}
        onKeyDown={handleResizerKeyDown}
      />
    </aside>
  );
});
