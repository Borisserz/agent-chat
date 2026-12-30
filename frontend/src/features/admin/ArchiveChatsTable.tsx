/** Level 2 archive view: full-width user chats table with breadcrumb, search, and status filter. */

import { formatDateTime } from "../../core/format";
import { formatFilesCountRu } from "../../shared/documents";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { IconPaperclip } from "../../shared/ui/icons";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminChat, AdminUser } from "../../types/admin";
import { AdminEmptyState, AdminSearchInput, clickableRowProps } from "./AdminPrimitives";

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
  deletingId: string | null;
  onChatQueryChange: (value: string) => void;
  onFilterChange: (filter: ArchiveChatFilter) => void;
  onBack: () => void;
  onRetry: () => void;
  onSelectChat: (chatId: string) => void;
  onRestore: (chatId: string) => void;
  onDelete: (chat: AdminChat) => void;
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
  deletingId,
  onChatQueryChange,
  onFilterChange,
  onBack,
  onRetry,
  onSelectChat,
  onRestore,
  onDelete,
}: Props) {
  const activeCount = chats.filter((c) => !c.deleted_at).length;
  const archivedCount = chats.length - activeCount;
  const rowActionBusy = Boolean(restoringId || deletingId);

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
          <AdminSearchInput
            value={chatQuery}
            onChange={onChatQueryChange}
            placeholder="Фильтр по названию…"
            ariaLabel="Поиск чатов пользователя"
            clearLabel="Сбросить фильтр"
            compact
          />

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
          <AdminEmptyState message={error} isError onRetry={onRetry} />
        ) : visibleChats.length === 0 ? (
          <AdminEmptyState
            message={chatQuery.trim() ? "По запросу чатов нет" : "Чатов в этой категории нет"}
            action={
              chatQuery.trim() || filter !== "all" ? (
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
              ) : undefined
            }
          />
        ) : (
          <table className="admin-data-table is-chats">
            <colgroup>
              <col className="admin-col-chat" />
              <col className="admin-col-updated" />
              <col className="admin-col-actions" />
            </colgroup>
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
                  {...clickableRowProps(() => onSelectChat(chat.id))}
                >
                  <td>
                    <div className="admin-chat-cell">
                      <span className="admin-chat-cell-title" title={chat.title}>{chat.title}</span>
                      {(chat.document_count ?? 0) > 0 ? (
                        <span
                          className="admin-chat-files-pill"
                          title={formatFilesCountRu(chat.document_count!)}
                          aria-label={formatFilesCountRu(chat.document_count!)}
                        >
                          <IconPaperclip size={11} aria-hidden="true" />
                          <span>{chat.document_count}</span>
                        </span>
                      ) : null}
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
                          disabled={rowActionBusy}
                          aria-busy={restoringId === chat.id}
                          aria-label={
                            restoringId === chat.id
                              ? `Восстановление чата «${chat.title}»`
                              : `Восстановить чат «${chat.title}»`
                          }
                        >
                          {restoringId === chat.id ? "…" : "Восстановить"}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="admin-row-btn is-danger"
                        onClick={() => onDelete(chat)}
                        disabled={rowActionBusy}
                        aria-busy={deletingId === chat.id}
                        aria-label={
                          deletingId === chat.id
                            ? `Удаление чата «${chat.title}»`
                            : `Удалить чат «${chat.title}»`
                        }
                      >
                        {deletingId === chat.id ? "…" : "Удалить"}
                      </button>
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
