/** Level 2 archive view: full-width user chats table with breadcrumb, search, and status filter. */

import { formatDateTime } from "../../core/format";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { IconRefresh, IconSearch, IconX } from "../../shared/ui/icons";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminChat, AdminUser } from "../../types/admin";

export type ArchiveChatFilter = "all" | "active" | "archived";

type Props = {
  user: AdminUser;
  chats: AdminChat[];
  visibleChats: AdminChat[];
  chatQuery: string;
  filter: ArchiveChatFilter;
  loading: boolean;
  error: string | null;
  restoringId: string | null;
  onChatQueryChange: (value: string) => void;
  onFilterChange: (filter: ArchiveChatFilter) => void;
  onBack: () => void;
  onRetry: () => void;
  onSelectChat: (chatId: string) => void;
  onRestore: (chatId: string) => void;
};

export function ArchiveChatsTable({
  user,
  chats,
  visibleChats,
  chatQuery,
  filter,
  loading,
  error,
  restoringId,
  onChatQueryChange,
  onFilterChange,
  onBack,
  onRetry,
  onSelectChat,
  onRestore,
}: Props) {
  const activeCount = chats.filter((c) => !c.deleted_at).length;
  const archivedCount = chats.length - activeCount;

  return (
    <div className="admin-drill">
      <div className="admin-subbar">
        <nav className="admin-crumb" aria-label="Навигация">
          <button type="button" className="admin-crumb-btn" onClick={onBack}>
            Пользователи
          </button>
          <span className="admin-crumb-sep" aria-hidden="true">/</span>
          <span className="admin-crumb-cur">{user.name}</span>
        </nav>

        <div className="admin-subbar-tools">
          <div className="admin-search-wrap is-compact-wrap">
            <IconSearch size={13} className="admin-search-ico" />
            <input
              className="admin-search is-with-ico is-compact"
              value={chatQuery}
              onChange={(event) => onChatQueryChange(event.target.value)}
              placeholder="Фильтр по названию…"
              aria-label="Поиск чатов пользователя"
            />
            {chatQuery ? (
              <button
                type="button"
                className="admin-search-clear"
                onClick={() => onChatQueryChange("")}
                aria-label="Сбросить фильтр"
              >
                <IconX size={12} />
              </button>
            ) : null}
          </div>

          <div className="admin-seg" role="group" aria-label="Фильтр чатов">
            {(
              [
                ["all", `Все (${chats.length})`],
                ["active", `Активные (${activeCount})`],
                ["archived", `Архив (${archivedCount})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                className={`admin-seg-btn${filter === id ? " is-active" : ""}`}
                onClick={() => onFilterChange(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="admin-table-scroll">
        {loading ? (
          <div className="admin-skeleton-pad">
            <SkeletonRows count={5} />
          </div>
        ) : error ? (
          <div className="admin-empty-state" role="alert">
            <p className="admin-empty-title">{error}</p>
            <Button variant="secondary" size="sm" onClick={onRetry}>
              <IconRefresh size={14} />
              <span>Повторить</span>
            </Button>
          </div>
        ) : visibleChats.length === 0 ? (
          <div className="admin-empty-state">
            <p className="admin-empty-title">
              {chatQuery.trim() ? "По запросу чатов нет" : "Чатов в этой категории нет"}
            </p>
            {chatQuery.trim() || filter !== "all" ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onChatQueryChange("");
                  onFilterChange("all");
                }}
              >
                Сбросить фильтр
              </Button>
            ) : null}
          </div>
        ) : (
          <table className="admin-data-table">
            <thead>
              <tr>
                <th>Чат</th>
                <th>Обновлён</th>
                <th className="is-right">Действия</th>
              </tr>
            </thead>
            <tbody>
              {visibleChats.map((chat) => (
                <tr
                  key={chat.id}
                  className={`admin-data-row${chat.deleted_at ? " is-archived" : ""}`}
                  tabIndex={0}
                  onClick={() => onSelectChat(chat.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelectChat(chat.id);
                    }
                  }}
                >
                  <td>
                    <div className="admin-chat-cell">
                      <span className="admin-chat-cell-title">{chat.title}</span>
                      {chat.deleted_at ? <Badge tone="danger">Архив</Badge> : null}
                    </div>
                  </td>
                  <td className="admin-td-muted admin-td-num">
                    {chat.deleted_at
                      ? `Удалён ${formatDateTime(chat.deleted_at)}`
                      : formatDateTime(chat.updated_at)}
                  </td>
                  <td className="is-right" onClick={(e) => e.stopPropagation()}>
                    <div className="admin-row-actions">
                      {chat.deleted_at ? (
                        <button
                          type="button"
                          className="admin-row-btn"
                          onClick={() => onRestore(chat.id)}
                          disabled={restoringId === chat.id}
                        >
                          {restoringId === chat.id ? "…" : "Восстановить"}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="admin-row-btn"
                        onClick={() => onSelectChat(chat.id)}
                      >
                        Открыть →
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
