/** Agent Chat left rail — New · Pinned · Folders · Recent · Settings · Account. */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { chatApi } from "../../api/endpoints";
import type { ChatSearchHit } from "../../domain/chatTypes";
import {
  historyInFolder,
  type HistoryFolder,
  type HistoryItem,
} from "../../domain/chatHistory";
import { clampMenuPoint } from "../../domain/historyRowMenu";
import { RELEASE_VERSION } from "../../domain/releaseNotes";
import {
  markReleaseSeen,
  readReleaseSeen,
  releaseIsUnseen,
} from "../../domain/releaseSeen";
import { useConfirm } from "../../shared/ConfirmModal";
import { ReleaseSheet } from "../../shared/ReleaseSheet";
import {
  IconChevron,
  IconFolder,
  IconLiberMark,
  IconLogOut,
  IconPanelLeft,
  IconPin,
  IconPlus,
  IconSettings,
  IconUsers,
} from "../../shared/icons";
import { getBrowserStorage } from "../../shared/storage";

export type { HistoryItem, HistoryFolder };

type Props = {
  collapsed: boolean;
  onToggle: () => void;
  history: HistoryItem[];
  folders: HistoryFolder[];
  onNew: () => void;
  onOpenHistory: (item: HistoryItem) => void;
  onTogglePin: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onMoveToFolder: (chatId: string, folderId: string | null) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
  onDeleteChat: (chatId: string) => void;
  onStopChat?: (chatId: string) => void;
  onSettings: () => void;
  onAdmin?: () => void;
  busy?: boolean;
  generatingChatIds?: string[];
  searchQueryMaxLength?: number;
  folderNameMaxLength?: number;
  chatTitleMaxLength?: number;
  currentUser?: { name: string; email: string; role: string } | null;
  onSignOut?: () => void;
};

function formatMeta(savedAt: number): string {
  return new Date(savedAt).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function highlightMatch(text: string, query: string): ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const lower = text.toLowerCase();
  const find = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let index = lower.indexOf(find, cursor);
  let key = 0;
  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index));
    parts.push(
      <mark key={`m${key}`} className="liber-hist-search-mark">
        {text.slice(index, index + needle.length)}
      </mark>,
    );
    key += 1;
    cursor = index + needle.length;
    index = lower.indexOf(find, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.length > 0 ? parts : text;
}

type RowMenuState = {
  x: number;
  y: number;
  folderOpen: boolean;
};

function HistoryRow({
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
}: {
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
}) {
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

function FolderBlock({
  title,
  items,
  folders,
  defaultOpen = false,
  onOpenHistory,
  onTogglePin,
  onRenameChat,
  onMoveToFolder,
  onDeleteChat,
  onStopChat,
  onRename,
  onDelete,
  busy,
  generatingChatIds,
  titleMaxLength,
  nameMaxLength,
}: {
  title: string;
  items: HistoryItem[];
  folders: HistoryFolder[];
  defaultOpen?: boolean;
  onOpenHistory: (item: HistoryItem) => void;
  onTogglePin: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onMoveToFolder: (chatId: string, folderId: string | null) => void;
  onDeleteChat: (chatId: string) => void;
  onStopChat?: (chatId: string) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  busy: boolean;
  generatingChatIds: string[];
  titleMaxLength: number;
  nameMaxLength: number;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(title);
  const confirm = useConfirm();

  return (
    <section className={`liber-hist-group${open ? " is-open" : ""}`}>
      <div className="liber-hist-group-head">
        <button
          type="button"
          className="liber-hist-group-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className={`liber-hist-chev${open ? " is-open" : ""}`}>
            <IconChevron size={12} />
          </span>
          <span className="liber-hist-group-ico" aria-hidden>
            <IconFolder size={13} />
          </span>
          {renaming ? (
            <input
              className="liber-hist-rename"
              value={nameDraft}
              autoFocus
              maxLength={nameMaxLength}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => {
                onRename(nameDraft);
                setRenaming(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  onRename(nameDraft);
                  setRenaming(false);
                }
                if (e.key === "Escape") setRenaming(false);
              }}
            />
          ) : (
            <span className="liber-hist-group-title">{title}</span>
          )}
          <span className="liber-hist-group-count">{items.length}</span>
        </button>
        <div className="liber-hist-group-tools">
          <button
            type="button"
            className="liber-hist-act"
            title="Переименовать"
            aria-label="Переименовать папку"
            onClick={() => {
              setNameDraft(title);
              setRenaming(true);
            }}
          >
            <span className="liber-hist-act-glyph" aria-hidden>
              Aa
            </span>
          </button>
          <button
            type="button"
            className="liber-hist-act liber-hist-act-danger"
            title="Удалить папку"
            aria-label="Удалить папку"
            onClick={async () => {
              const ok = await confirm({
                title: "Удалить папку?",
                eyebrow: "папка · удаление",
                message: `Удалить папку «${title}»? Все чаты сохранятся в истории.`,
                confirmLabel: "Удалить папку",
                danger: true,
              });
              if (ok) {
                onDelete();
              }
            }}
          >
            ×
          </button>
        </div>
      </div>
      {open ? (
        <ul className="liber-hist-list">
          {items.length === 0 ? (
            <li className="liber-hist-empty-folder">Пусто</li>
          ) : (
            items.map((h) => (
              <HistoryRow
                key={h.id}
                item={h}
                folders={folders}
                busy={busy}
                generating={generatingChatIds.includes(h.id)}
                titleMaxLength={titleMaxLength}
                onOpen={() => onOpenHistory(h)}
                onTogglePin={() => onTogglePin(h.id)}
                onRename={(title) => onRenameChat(h.id, title)}
                onMoveToFolder={(fid) => onMoveToFolder(h.id, fid)}
                onDelete={() => onDeleteChat(h.id)}
                onStop={onStopChat ? () => onStopChat(h.id) : undefined}
              />
            ))
          )}
        </ul>
      ) : null}
    </section>
  );
}

function SectionLabel({ children }: { children: string }) {
  return <p className="liber-hist-section-label liber-side-label">{children}</p>;
}

export function Sidebar({
  collapsed,
  onToggle,
  history,
  folders,
  onNew,
  onOpenHistory,
  onTogglePin,
  onRenameChat,
  onMoveToFolder,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onDeleteChat,
  onStopChat,
  onSettings,
  onAdmin,
  busy = false,
  generatingChatIds = [],
  searchQueryMaxLength = 200,
  folderNameMaxLength = 40,
  chatTitleMaxLength = 120,
  currentUser = null,
  onSignOut,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [search, setSearch] = useState("");
  const [searchHits, setSearchHits] = useState<ChatSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const searchSeq = useRef(0);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseUnseen, setReleaseUnseen] = useState(() =>
    releaseIsUnseen(
      readReleaseSeen(getBrowserStorage("local")),
      RELEASE_VERSION,
    ),
  );

  const pinned = useMemo(
    () => history.filter((h) => h.pinned),
    [history],
  );
  const unpinned = useMemo(
    () => history.filter((h) => !h.pinned),
    [history],
  );
  const loose = useMemo(
    () => unpinned.filter((h) => !h.folderId),
    [unpinned],
  );

  useEffect(() => {
    const query = search.trim();
    if (!query) {
      searchSeq.current += 1;
      setSearchHits([]);
      setSearching(false);
      return;
    }
    const seq = searchSeq.current + 1;
    searchSeq.current = seq;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void chatApi
        .search(query)
        .then((hits) => {
          if (searchSeq.current === seq) {
            setSearchHits(hits);
            setSearching(false);
          }
        })
        .catch(() => {
          if (searchSeq.current === seq) {
            setSearchHits([]);
            setSearching(false);
          }
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [search]);

  const submitFolder = () => {
    const n = folderName.trim();
    if (!n) {
      setCreating(false);
      return;
    }
    onCreateFolder(n);
    setFolderName("");
    setCreating(false);
  };

  return (
    <aside
      className={`liber-sidebar${collapsed ? " is-collapsed" : ""}`}
      aria-label="Навигация Agent Chat"
    >
      <div className="liber-sidebar-top">
        <div className="liber-sidebar-brand">
          <IconLiberMark size={collapsed ? 26 : 28} />
          <div
            className="liber-sidebar-brand-text liber-side-label"
            aria-hidden={collapsed}
          >
            <span className="liber-sidebar-word">Agent Chat</span>
          </div>
        </div>
        <button
          type="button"
          className={
            releaseUnseen
              ? "liber-sidebar-release is-unseen"
              : "liber-sidebar-release"
          }
          onClick={() => {
            markReleaseSeen(getBrowserStorage("local"), RELEASE_VERSION);
            setReleaseUnseen(false);
            setReleaseOpen(true);
          }}
          title="Что нового"
          aria-label={
            releaseUnseen
              ? `Версия ${RELEASE_VERSION}, есть что нового`
              : `Версия ${RELEASE_VERSION}, что нового`
          }
        >
          <span className="liber-sidebar-release-ver">
            {RELEASE_VERSION}
            {releaseUnseen ? (
              <span className="liber-sidebar-release-dot" aria-hidden />
            ) : null}
          </span>
        </button>
        <button
          type="button"
          className="liber-sidebar-collapse"
          onClick={onToggle}
          aria-label={collapsed ? "Развернуть меню" : "Свернуть меню"}
          title={collapsed ? "Развернуть" : "Свернуть"}
        >
          <IconPanelLeft size={16} />
        </button>
      </div>

      <button
        type="button"
        className="liber-sidebar-new"
        disabled={busy}
        onClick={onNew}
        title="Новый чат"
        aria-label="Новый чат"
      >
        <IconPlus size={16} />
        <span className="liber-side-label">Новый чат</span>
      </button>

      {!collapsed ? (
        <div
          className="liber-sidebar-history"
          role="navigation"
          aria-label="Чаты"
        >
          {history.length === 0 ? (
            <p className="liber-sidebar-history-empty">
              Пока пусто — начните первый диалог.
            </p>
          ) : null}
          <form
            className="liber-hist-create"
            onSubmit={(event) => {
              event.preventDefault();
            }}
          >
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Поиск по чатам…"
              aria-label="Поиск по чатам"
              maxLength={searchQueryMaxLength}
            />
          </form>
          {search.trim() ? (
            searching ? (
              <p className="liber-sidebar-history-empty">Ищу…</p>
            ) : searchHits.length > 0 ? (
              <ul className="liber-hist-flat">
                {searchHits.map((hit) => {
                  const snippet = hit.snippet || hit.text;
                  return (
                    <li key={hit.message_id}>
                      <button
                        type="button"
                        className="liber-sidebar-history-item"
                        onClick={() =>
                          onOpenHistory({
                            id: hit.chat_id,
                            title: hit.title,
                            savedAt: Date.parse(hit.created_at) || Date.now(),
                          })
                        }
                        title={snippet}
                      >
                        <span className="liber-sidebar-history-title">{hit.title}</span>
                        <span className="liber-sidebar-history-meta liber-hist-search-snippet">
                          {highlightMatch(snippet, search)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="liber-sidebar-history-empty">Ничего не найдено</p>
            )
          ) : (
          <div className="liber-hist-stack">
              {pinned.length > 0 ? (
                <div className="liber-hist-section">
                  <SectionLabel>Закреплённые</SectionLabel>
                  <ul className="liber-hist-flat">
                    {pinned.map((h) => (
                      <HistoryRow
                        key={h.id}
                        item={h}
                        folders={folders}
                        busy={busy}
                        generating={generatingChatIds.includes(h.id)}
                        titleMaxLength={chatTitleMaxLength}
                        onOpen={() => onOpenHistory(h)}
                        onTogglePin={() => onTogglePin(h.id)}
                        onRename={(title) => onRenameChat(h.id, title)}
                        onMoveToFolder={(fid) => onMoveToFolder(h.id, fid)}
                        onDelete={() => onDeleteChat(h.id)}
                        onStop={onStopChat ? () => onStopChat(h.id) : undefined}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="liber-hist-section">
                <div className="liber-hist-section-head">
                  <SectionLabel>Папки</SectionLabel>
                  {!creating ? (
                    <button
                      type="button"
                      className="liber-hist-add-folder"
                      onClick={() => setCreating(true)}
                      title="Новая папка"
                      aria-label="Новая папка"
                    >
                      <span className="liber-hist-add-ico" aria-hidden>
                        <IconPlus size={11} />
                      </span>
                    </button>
                  ) : null}
                </div>
                {creating ? (
                  <form
                    className="liber-hist-create"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitFolder();
                    }}
                  >
                    <span className="liber-hist-create-icon" aria-hidden>
                      <IconFolder size={15} />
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
                      className="liber-hist-create-go"
                      disabled={!folderName.trim()}
                    >
                      Создать
                    </button>
                    <button
                      type="button"
                      className="liber-hist-create-cancel"
                      aria-label="Отмена"
                      title="Отмена"
                      onClick={() => {
                        setCreating(false);
                        setFolderName("");
                      }}
                    >
                      ×
                    </button>
                  </form>
                ) : null}
                {folders.length === 0 && !creating ? (
                  <p className="liber-hist-hint liber-side-label">Нет папок</p>
                ) : (
                  <div className="liber-hist-folders">
                    {folders.map((f) => {
                      const folderItems = historyInFolder(history, f.id);
                      return (
                        <FolderBlock
                          key={f.id}
                          title={f.name}
                          items={folderItems}
                          folders={folders}
                          onOpenHistory={onOpenHistory}
                          onTogglePin={onTogglePin}
                          onRenameChat={onRenameChat}
                          onMoveToFolder={onMoveToFolder}
                          onDeleteChat={onDeleteChat}
                          onStopChat={onStopChat}
                          onRename={(name) => onRenameFolder(f.id, name)}
                          onDelete={() => onDeleteFolder(f.id)}
                          busy={busy}
                          generatingChatIds={generatingChatIds}
                          titleMaxLength={chatTitleMaxLength}
                          nameMaxLength={folderNameMaxLength}
                        />
                      );
                    })}
                  </div>
                )}
              </div>

              {loose.length > 0 ? (
                <div className="liber-hist-section">
                  <SectionLabel>Недавние</SectionLabel>
                  <ul className="liber-hist-flat">
                    {loose.map((h) => (
                      <HistoryRow
                        key={h.id}
                        item={h}
                        folders={folders}
                        busy={busy}
                        generating={generatingChatIds.includes(h.id)}
                        titleMaxLength={chatTitleMaxLength}
                        onOpen={() => onOpenHistory(h)}
                        onTogglePin={() => onTogglePin(h.id)}
                        onRename={(title) => onRenameChat(h.id, title)}
                        onMoveToFolder={(fid) => onMoveToFolder(h.id, fid)}
                        onDelete={() => onDeleteChat(h.id)}
                        onStop={onStopChat ? () => onStopChat(h.id) : undefined}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      <div className="liber-sidebar-foot">
        <div className="liber-sidebar-user-bar">
          {currentUser ? (
            <span
              className="liber-sidebar-user-name liber-side-label"
              title={currentUser.name}
            >
              {currentUser.name}
            </span>
          ) : null}
          <div className="liber-sidebar-foot-actions">
            {currentUser?.role === "admin" && onAdmin ? (
              <button
                type="button"
                className="liber-sidebar-icon-btn"
                onClick={onAdmin}
                data-tooltip="Админка"
                title={collapsed ? "Админка" : undefined}
                aria-label="Панель администратора"
              >
                <IconUsers size={16} />
              </button>
            ) : null}
            <button
              type="button"
              className="liber-sidebar-icon-btn"
              onClick={onSettings}
              data-tooltip="Настройки"
              title={collapsed ? "Настройки" : undefined}
              aria-label="Настройки"
            >
              <IconSettings size={16} />
            </button>
            {currentUser && onSignOut ? (
              <button
                type="button"
                className="liber-sidebar-icon-btn liber-sidebar-logout"
                onClick={onSignOut}
                data-tooltip="Выйти"
                title={collapsed ? "Выйти" : undefined}
                aria-label="Выйти"
              >
                <IconLogOut size={16} />
              </button>
            ) : null}
          </div>
        </div>
        <span className="liber-sidebar-foot-dot" aria-hidden />
      </div>
      <ReleaseSheet open={releaseOpen} onClose={() => setReleaseOpen(false)} />
    </aside>
  );
}
