/** Agent Chat left rail — modular shell composing search, pinned, folders, recent, and footer. */

import { memo, useMemo, useState } from "react";
import { IconBrandMark, IconFolder, IconPanelLeft, IconPlus, IconX } from "../../../shared/ui/icons";
import type { AuthUser } from "../../../types/auth";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { useChatSearch } from "../hooks/useChatSearch";
import { SidebarFolder } from "./SidebarFolder";
import { SidebarFooter } from "./SidebarFooter";
import { SidebarRowList, type ChatRowHandlers } from "./SidebarRowList";
import { SidebarSearchInput, SidebarSearchResults } from "./SidebarSearch";

type FolderHandlers = {
  onCreateFolder: (name: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
};

type Props = {
  collapsed: boolean;
  onToggle: () => void;
  activeChatId?: string | null;
  history: HistoryItem[];
  folders: HistoryFolder[];
  chatHandlers: ChatRowHandlers;
  folderHandlers: FolderHandlers;
  onNew: () => void;
  onSettings: () => void;
  onAdmin?: () => void;
  releaseVersion: string;
  releaseUnseen: boolean;
  onOpenRelease: () => void;
  generatingChatIds?: string[];
  searchQueryMaxLength?: number;
  folderNameMaxLength?: number;
  chatTitleMaxLength?: number;
  currentUser?: AuthUser | null;
  onSignOut?: () => void;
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

export const Sidebar = memo(function Sidebar({
  collapsed,
  onToggle,
  activeChatId = null,
  history,
  folders,
  chatHandlers,
  folderHandlers,
  onNew,
  onSettings,
  onAdmin,
  releaseVersion,
  releaseUnseen,
  onOpenRelease,
  generatingChatIds = [],
  searchQueryMaxLength = 200,
  folderNameMaxLength = 40,
  chatTitleMaxLength = 120,
  currentUser = null,
  onSignOut,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const search = useChatSearch();

  const generatingSet = useMemo(() => new Set(generatingChatIds), [generatingChatIds]);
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
      className={`sidebar${collapsed ? " is-collapsed" : ""}`}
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
            title="Свернуть меню (⌘\)"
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
                  <SidebarRowList
                    items={pinned}
                    folders={folders}
                    activeChatId={activeChatId}
                    handlers={chatHandlers}
                    generatingChatIds={generatingSet}
                    titleMaxLength={chatTitleMaxLength}
                  />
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
                        title={folder.name}
                        items={itemsByFolder.get(folder.id) ?? []}
                        folders={folders}
                        activeChatId={activeChatId}
                        handlers={chatHandlers}
                        onRename={(name) => folderHandlers.onRenameFolder(folder.id, name)}
                        onDelete={() => folderHandlers.onDeleteFolder(folder.id)}
                        generatingChatIds={generatingSet}
                        titleMaxLength={chatTitleMaxLength}
                        nameMaxLength={folderNameMaxLength}
                      />
                    ))}
                  </div>
                )}
              </div>

              {dateGroups.map((group) => (
                <div key={group.label} className="hist-section">
                  <SectionLabel>{group.label}</SectionLabel>
                  <SidebarRowList
                    items={group.items}
                    folders={folders}
                    activeChatId={activeChatId}
                    handlers={chatHandlers}
                    generatingChatIds={generatingSet}
                    titleMaxLength={chatTitleMaxLength}
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        <SidebarFooter
          collapsed={collapsed}
          currentUser={currentUser}
          releaseVersion={releaseVersion}
          releaseUnseen={releaseUnseen}
          onOpenRelease={onOpenRelease}
          onAdmin={onAdmin}
          onSettings={onSettings}
          onSignOut={onSignOut}
        />
      </div>
    </aside>
  );
});
