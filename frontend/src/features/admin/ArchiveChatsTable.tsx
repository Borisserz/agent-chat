/** Level 2 archive view: user chats table with breadcrumb and status filter. */

import { formatDateTime } from "../../core/format";
import type { AdminChat, AdminUser } from "../../types/admin";

export type ArchiveChatFilter = "all" | "active" | "archived";

type Props = {
  user: AdminUser;
  chats: AdminChat[];
  visibleChats: AdminChat[];
  filter: ArchiveChatFilter;
  loading: boolean;
  restoringId: string | null;
  onFilterChange: (filter: ArchiveChatFilter) => void;
  onBack: () => void;
  onSelectChat: (chatId: string) => void;
  onRestore: (chatId: string) => void;
};

export function ArchiveChatsTable({
  user,
  chats,
  visibleChats,
  filter,
  loading,
  restoringId,
  onFilterChange,
  onBack,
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

      <div className="admin-table-scroll">
        {loading ? (
          <p className="admin-empty">Загружаю чаты…</p>
        ) : visibleChats.length === 0 ? (
          <p className="admin-empty">Чатов в этой категории нет</p>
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
                  onClick={() => onSelectChat(chat.id)}
                >
                  <td>
                    <div className="admin-chat-cell">
                      <span className="admin-chat-cell-title">{chat.title}</span>
                      {chat.deleted_at ? (
                        <span className="admin-deleted-badge">Архив</span>
                      ) : null}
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
