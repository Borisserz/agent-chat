/** Agent Chat left rail — modular shell composing search, pinned, folders, recent, and footer. */

import { useEffect, useMemo, useRef, useState } from "react";
import { chatApi } from "../../api/endpoints";
import type { ChatSearchHit } from "../../domain/chatTypes";
import {
  historyInFolder,
  type HistoryFolder,
  type HistoryItem,
} from "../../domain/chatHistory";
import { RELEASE_VERSION } from "../../domain/releaseNotes";
import {
  markReleaseSeen,
  readReleaseSeen,
  releaseIsUnseen,
} from "../../domain/releaseSeen";
import { ReleaseSheet } from "../../shared/ReleaseSheet";
import {
  IconFolder,
  IconLiberMark,
  IconPanelLeft,
  IconPlus,
} from "../../shared/icons";
import { getBrowserStorage } from "../../shared/storage";
import { SidebarFolder } from "./sidebar/SidebarFolder";
import { SidebarFooter } from "./sidebar/SidebarFooter";
import { highlightMatch } from "./sidebar/sidebarFormat";
import { SidebarRow } from "./sidebar/SidebarRow";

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
                      <SidebarRow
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
                    {folders.map((f) => (
                      <SidebarFolder
                        key={f.id}
                        title={f.name}
                        items={historyInFolder(history, f.id)}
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
                    ))}
                  </div>
                )}
              </div>

              {loose.length > 0 ? (
                <div className="liber-hist-section">
                  <SectionLabel>Недавние</SectionLabel>
                  <ul className="liber-hist-flat">
                    {loose.map((h) => (
                      <SidebarRow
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

      <SidebarFooter
        collapsed={collapsed}
        currentUser={currentUser}
        onAdmin={onAdmin}
        onSettings={onSettings}
        onSignOut={onSignOut}
      />
      <ReleaseSheet open={releaseOpen} onClose={() => setReleaseOpen(false)} />
    </aside>
  );
}
