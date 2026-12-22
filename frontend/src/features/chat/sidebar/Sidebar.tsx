/** Agent Chat left rail — modular shell composing search, pinned, folders, recent, and footer. */

import { useMemo, useState } from "react";
import { IconBrandMark, IconFolder, IconPanelLeft, IconPlus } from "../../../shared/ui/icons";
import type { AuthUser } from "../../../types/auth";
import type { HistoryFolder, HistoryItem } from "../../../types/chat";
import { useChatSearch } from "../hooks/useChatSearch";
import { historyInFolder } from "../lib/chatMappers";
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

function SectionLabel({ children }: { children: string }) {
  return <p className="hist-section-label sidebar-label">{children}</p>;
}

export function Sidebar({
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

  const pinned = useMemo(() => history.filter((h) => h.pinned), [history]);
  const loose = useMemo(() => history.filter((h) => !h.pinned && !h.folderId), [history]);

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
    >
      <div className="sidebar-top">
        <div className="sidebar-brand">
          <IconBrandMark size={collapsed ? 26 : 28} />
          <div className="sidebar-brand-text sidebar-label" aria-hidden={collapsed}>
            <span className="sidebar-word">Agent Chat</span>
          </div>
        </div>
        <button
          type="button"
          className={releaseUnseen ? "sidebar-release is-unseen" : "sidebar-release"}
          onClick={onOpenRelease}
          title="Что нового"
          aria-label={
            releaseUnseen
              ? `Версия ${releaseVersion}, есть что нового`
              : `Версия ${releaseVersion}, что нового`
          }
        >
          <span className="sidebar-release-ver">
            {releaseVersion}
            {releaseUnseen ? <span className="sidebar-release-dot" aria-hidden /> : null}
          </span>
        </button>
        <button
          type="button"
          className="sidebar-collapse"
          onClick={onToggle}
          aria-label={collapsed ? "Развернуть меню" : "Свернуть меню"}
          title={collapsed ? "Развернуть" : "Свернуть"}
        >
          <IconPanelLeft size={16} />
        </button>
      </div>

      <button
        type="button"
        className="sidebar-new"
        onClick={onNew}
        title="Новый чат"
        aria-label="Новый чат"
      >
        <IconPlus size={16} />
        <span className="sidebar-label">Новый чат</span>
      </button>

      {!collapsed ? (
        <div className="sidebar-history" role="navigation" aria-label="Чаты">
          {history.length === 0 ? (
            <p className="sidebar-history-empty">Пока пусто — начните первый диалог.</p>
          ) : null}

          <SidebarSearchInput
            query={search.query}
            onQueryChange={search.setQuery}
            maxLength={searchQueryMaxLength}
          />

          {search.query.trim() ? (
            <SidebarSearchResults
              query={search.query}
              hits={search.hits}
              searching={search.searching}
              onOpenHistory={chatHandlers.onOpenHistory}
            />
          ) : (
            <div className="hist-stack">
              {pinned.length > 0 ? (
                <div className="hist-section">
                  <SectionLabel>Закреплённые</SectionLabel>
                  <SidebarRowList
                    items={pinned}
                    folders={folders}
                    activeChatId={activeChatId}
                    handlers={chatHandlers}
                    generatingChatIds={generatingChatIds}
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
                      <span className="hist-add-ico" aria-hidden>
                        <IconPlus size={11} />
                      </span>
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
                      ×
                    </button>
                  </form>
                ) : null}

                {folders.length === 0 && !creating ? (
                  <p className="hist-hint sidebar-label">Нет папок</p>
                ) : (
                  <div className="hist-folders">
                    {folders.map((folder) => (
                      <SidebarFolder
                        key={folder.id}
                        title={folder.name}
                        items={historyInFolder(history, folder.id)}
                        folders={folders}
                        activeChatId={activeChatId}
                        handlers={chatHandlers}
                        onRename={(name) => folderHandlers.onRenameFolder(folder.id, name)}
                        onDelete={() => folderHandlers.onDeleteFolder(folder.id)}
                        generatingChatIds={generatingChatIds}
                        titleMaxLength={chatTitleMaxLength}
                        nameMaxLength={folderNameMaxLength}
                      />
                    ))}
                  </div>
                )}
              </div>

              {loose.length > 0 ? (
                <div className="hist-section">
                  <SectionLabel>Недавние</SectionLabel>
                  <SidebarRowList
                    items={loose}
                    folders={folders}
                    activeChatId={activeChatId}
                    handlers={chatHandlers}
                    generatingChatIds={generatingChatIds}
                    titleMaxLength={chatTitleMaxLength}
                  />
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
    </aside>
  );
}
