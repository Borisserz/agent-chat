/** Agent Chat left rail — lean shell consuming SidebarActionsContext. */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { STORAGE_KEYS, readStorage, removeStorage, writeStorage } from "../../../core/storage";
import { IconBrandMark, IconFolder, IconPanelLeft, IconPlus, IconX } from "../../../shared/ui/icons";
import { SkeletonRows } from "../../../shared/ui/Skeleton";
import type { AuthUser } from "../../../types/auth";
import type { HistoryItem } from "../../../types/chat";
import { useChatSearch } from "../hooks/useChatSearch";
import {
  ensureFolderOpen,
  findChatFolderId,
  pruneOpenFolders,
  readOpenFolders,
  resolveActiveFolderAutoExpand,
  toggleFolderOpen,
  writeOpenFolders,
  type FolderSyncSnapshot,
} from "./folderOpenState";
import { useSidebarActions } from "./SidebarActionsContext";
import { SidebarDndProvider } from "./SidebarDndContext";
import {
  canDropChatOnLooseZone,
  isChatDragTransfer,
  readChatDragId,
  type DraggingChat,
} from "./sidebarDnd";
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
  initialLoading?: boolean;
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
  initialLoading = false,
  onToggle,
  onNew,
  footer,
}: Props) {
  const {
    activeChatId,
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
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => readOpenFolders());
  const [draggingChat, setDraggingChat] = useState<DraggingChat | null>(null);
  const [looseDropOver, setLooseDropOver] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number; currentWidth: number } | null>(null);
  const asideRef = useRef<HTMLElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const activeBarRef = useRef<HTMLSpanElement>(null);
  const prevActiveIdRef = useRef<string | null>(null);
  const barVisibleRef = useRef(false);
  const glideTimerRef = useRef<number | null>(null);
  const historyRef = useRef(history);
  historyRef.current = history;
  const initialOpenFoldersRef = useRef(openFolders);
  const hadFoldersRef = useRef(false);
  const folderSyncRef = useRef<FolderSyncSnapshot | null>(null);
  const looseDragDepthRef = useRef(0);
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
      asideRef.current?.style.setProperty("--sidebar-w", `${next}px`);
    };

    const handlePointerEnd = () => {
      const drag = dragRef.current;
      if (drag) {
        setSidebarWidth(drag.currentWidth);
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
  const validChatIds = useMemo(() => new Set(history.map((item) => item.id)), [history]);
  const activeFolderId = useMemo(
    () => findChatFolderId(history, activeChatId),
    [history, activeChatId],
  );
  const pinned = useMemo(() => history.filter((h) => h.pinned), [history]);
  const loose = useMemo(() => history.filter((h) => !h.pinned && !h.folderId), [history]);
  const dateGroups = useMemo(() => groupByDate(loose), [loose]);
  const hasSearchQuery = Boolean(search.query.trim());

  const syncActiveBar = useCallback((allowGlide: boolean) => {
    const stackEl = stackRef.current;
    const barEl = activeBarRef.current;
    if (!stackEl || !barEl) {
      barVisibleRef.current = false;
      return;
    }
    const activeRow = stackEl.querySelector<HTMLElement>(".hist-row.is-active");
    if (!activeRow || activeRow.closest(".hist-group:not(.is-open)")) {
      barEl.classList.remove("is-visible", "is-gliding");
      barVisibleRef.current = false;
      return;
    }
    const stackRect = stackEl.getBoundingClientRect();
    const rowRect = activeRow.getBoundingClientRect();
    if (rowRect.height < 8) {
      barEl.classList.remove("is-visible", "is-gliding");
      barVisibleRef.current = false;
      return;
    }
    const x = Math.round(rowRect.left - stackRect.left);
    const y = Math.round(rowRect.top - stackRect.top + (rowRect.height - 20) / 2);
    const reduced =
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    if (glideTimerRef.current !== null) {
      window.clearTimeout(glideTimerRef.current);
      glideTimerRef.current = null;
    }
    if (allowGlide && barVisibleRef.current && !reduced) {
      barEl.classList.add("is-gliding");
      glideTimerRef.current = window.setTimeout(() => {
        glideTimerRef.current = null;
        barEl.classList.remove("is-gliding");
      }, 240);
    } else {
      barEl.classList.remove("is-gliding");
    }
    barEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    barEl.classList.add("is-visible");
    barVisibleRef.current = true;
  }, []);

  useLayoutEffect(() => {
    const activeChanged = prevActiveIdRef.current !== activeChatId;
    prevActiveIdRef.current = activeChatId;
    if (hasSearchQuery) {
      barVisibleRef.current = false;
      return;
    }
    syncActiveBar(activeChanged);
  }, [activeChatId, hasSearchQuery, history, folders, openFolders, initialLoading, syncActiveBar]);

  useEffect(() => {
    if (hasSearchQuery) return;
    const stackEl = stackRef.current;
    if (!stackEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncActiveBar(false);
    });
    observer.observe(stackEl);
    return () => observer.disconnect();
  }, [hasSearchQuery, initialLoading, syncActiveBar]);

  useEffect(
    () => () => {
      if (glideTimerRef.current !== null) {
        window.clearTimeout(glideTimerRef.current);
        glideTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (openFolders === initialOpenFoldersRef.current) return;
    writeOpenFolders(openFolders);
  }, [openFolders]);

  useEffect(() => {
    if (folders.length > 0) {
      hadFoldersRef.current = true;
    }
    if (!hadFoldersRef.current) return;
    const validIds = folders.map((folder) => folder.id);
    setOpenFolders((prev) => {
      const pruned = pruneOpenFolders(prev, validIds);
      return pruned.changed ? pruned.openIds : prev;
    });
  }, [folders]);

  useEffect(() => {
    const current: FolderSyncSnapshot = { activeChatId, activeFolderId };
    const previous = folderSyncRef.current;
    folderSyncRef.current = current;
    setOpenFolders((prev) => {
      const resolved = resolveActiveFolderAutoExpand(prev, current, previous);
      return resolved.changed ? resolved.openIds : prev;
    });
  }, [activeChatId, activeFolderId]);

  const handleToggleFolder = useCallback((folderId: string) => {
    setOpenFolders((prev) => toggleFolderOpen(prev, folderId));
  }, []);

  const startDrag = useCallback((chat: DraggingChat) => {
    setDraggingChat(chat);
  }, []);

  const endDrag = useCallback(() => {
    looseDragDepthRef.current = 0;
    setLooseDropOver(false);
    setDraggingChat(null);
  }, []);

  useEffect(() => {
    if (!draggingChat) {
      looseDragDepthRef.current = 0;
      setLooseDropOver(false);
      return;
    }
    window.addEventListener("dragend", endDrag);
    window.addEventListener("drop", endDrag);
    window.addEventListener("blur", endDrag);
    return () => {
      window.removeEventListener("dragend", endDrag);
      window.removeEventListener("drop", endDrag);
      window.removeEventListener("blur", endDrag);
    };
  }, [draggingChat, endDrag]);

  const dndValue = useMemo(
    () => ({ draggingChat, validChatIds, startDrag, endDrag }),
    [draggingChat, validChatIds, startDrag, endDrag],
  );

  const handleDropChat = useCallback(
    (chatId: string, targetFolderId: string | null) => {
      const item = historyRef.current.find((entry) => entry.id === chatId);
      endDrag();
      if (!item) return;
      const currentFolderId = item.folderId ?? null;
      if (currentFolderId === targetFolderId) return;
      chatHandlers.onMoveToFolder(chatId, targetFolderId);
      if (targetFolderId !== null) {
        setOpenFolders((prev) => {
          const expanded = ensureFolderOpen(prev, targetFolderId);
          return expanded.changed ? expanded.openIds : prev;
        });
      }
    },
    [chatHandlers, endDrag],
  );

  const canDropOnLoose = canDropChatOnLooseZone(draggingChat);

  const handleLooseDragEnter = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!canDropOnLoose || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      event.preventDefault();
      looseDragDepthRef.current += 1;
      if (looseDragDepthRef.current === 1) {
        setLooseDropOver(true);
      }
    },
    [canDropOnLoose, draggingChat],
  );

  const handleLooseDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!canDropOnLoose || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (!looseDropOver) {
        setLooseDropOver(true);
      }
    },
    [canDropOnLoose, draggingChat, looseDropOver],
  );

  const handleLooseDragLeave = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!canDropOnLoose || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      looseDragDepthRef.current = Math.max(0, looseDragDepthRef.current - 1);
      if (looseDragDepthRef.current === 0) {
        setLooseDropOver(false);
      }
    },
    [canDropOnLoose, draggingChat],
  );

  const handleLooseDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!canDropOnLoose || !isChatDragTransfer(event.dataTransfer, draggingChat)) return;
      event.preventDefault();
      event.stopPropagation();
      looseDragDepthRef.current = 0;
      setLooseDropOver(false);
      const chatId = readChatDragId(event.dataTransfer, draggingChat, validChatIds);
      if (chatId) {
        handleDropChat(chatId, null);
      } else {
        endDrag();
      }
    },
    [canDropOnLoose, draggingChat, endDrag, handleDropChat, validChatIds],
  );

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
      ref={asideRef}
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
              onRetry={search.retry}
              onOpenHistory={chatHandlers.onOpenHistory}
            />
          ) : initialLoading && history.length === 0 ? (
            <div
              className="sidebar-history-skeleton"
              aria-busy="true"
              aria-label="Загрузка чатов"
            >
              <SkeletonRows count={5} />
            </div>
          ) : (
            <SidebarDndProvider value={dndValue}>
              <div ref={stackRef} className="hist-stack">
                <span ref={activeBarRef} className="hist-active-indicator" aria-hidden="true" />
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
                          open={openFolders.has(folder.id)}
                          onToggleOpen={handleToggleFolder}
                          onDropChat={handleDropChat}
                        />
                      ))}
                    </div>
                  )}
                </div>

                <div
                  className={`hist-loose-zone${looseDropOver ? " is-drop-target" : ""}${canDropOnLoose && dateGroups.length === 0 ? " is-drop-available" : ""}`}
                  onDragEnter={handleLooseDragEnter}
                  onDragOver={handleLooseDragOver}
                  onDragLeave={handleLooseDragLeave}
                  onDrop={handleLooseDrop}
                >
                  {dateGroups.map((group) => (
                    <div key={group.label} className="hist-section">
                      <SectionLabel>{group.label}</SectionLabel>
                      <SidebarRowList items={group.items} />
                    </div>
                  ))}
                  {canDropOnLoose && dateGroups.length === 0 ? (
                    <p className="hist-loose-drop-hint">Убрать из папки</p>
                  ) : null}
                </div>
              </div>
            </SidebarDndProvider>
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
