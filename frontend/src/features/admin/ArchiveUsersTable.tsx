/** Level 1 archive view: searchable full-width users table with skeletons and keyboard nav. */

import { formatDateShort, formatUserRole, getInitials } from "../../core/format";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { IconChevron, IconRefresh } from "../../shared/ui/icons";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminUser } from "../../types/admin";
import { chatCountLabel } from "./adminFormat";
import { AdminEmptyState, AdminSearchInput, clickableRowProps } from "./AdminPrimitives";

type Props = {
  users: AdminUser[];
  totalCount: number;
  query: string;
  loading: boolean;
  error: string | null;
  onQueryChange: (value: string) => void;
  onSelectUser: (userId: string) => void;
  onRefresh: () => void;
};

export function ArchiveUsersTable({
  users,
  totalCount,
  query,
  loading,
  error,
  onQueryChange,
  onSelectUser,
  onRefresh,
}: Props) {
  return (
    <div className="admin-drill">
      <div className="admin-toolbar">
        <AdminSearchInput
          value={query}
          onChange={onQueryChange}
          placeholder="Поиск по имени или email…"
          ariaLabel="Поиск пользователей"
          clearLabel="Сбросить поиск"
        />
        <div className="admin-toolbar-right">
          <span className="admin-count-pill">
            {users.length} из {totalCount}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={onRefresh}
            disabled={loading}
            title="Обновить список"
          >
            <IconRefresh size={14} />
            <span>Обновить</span>
          </Button>
        </div>
      </div>

      <div className="admin-table-scroll">
        {loading ? (
          <div className="admin-skeleton-pad">
            <SkeletonRows count={5} />
          </div>
        ) : error ? (
          <AdminEmptyState message={error} isError onRetry={onRefresh} />
        ) : users.length === 0 ? (
          <AdminEmptyState
            message={query.trim() ? "Никого не найдено" : "Пользователей пока нет"}
            action={
              query.trim() ? (
                <Button variant="secondary" size="sm" onClick={() => onQueryChange("")}>
                  Сбросить поиск
                </Button>
              ) : undefined
            }
          />
        ) : (
          <table className="admin-data-table is-users">
            <colgroup>
              <col className="admin-col-user" />
              <col className="admin-col-role" />
              <col className="admin-col-created" />
              <col className="admin-col-active" />
              <col className="admin-col-chats" />
              <col className="admin-col-go" />
            </colgroup>
            <thead>
              <tr>
                <th>Пользователь</th>
                <th>Роль</th>
                <th className="admin-col-created">Создан</th>
                <th>Активность</th>
                <th>Чаты</th>
                <th className="is-right admin-col-go" aria-label="Открыть" />
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                const activeCount = user.active_chat_count;
                return (
                <tr
                  key={user.id}
                  className="admin-data-row"
                  {...clickableRowProps(() => onSelectUser(user.id))}
                >
                  <td>
                    <div className="admin-user-cell">
                      <span className="admin-avatar" aria-hidden="true">
                        {getInitials(user.name, user.email)}
                      </span>
                      <div className="admin-user-meta">
                        <span className="admin-user-name-row">
                          <span className="admin-user-name" title={user.name}>{user.name}</span>
                          {!user.is_active ? (
                            <Badge tone="danger">Отключён</Badge>
                          ) : null}
                        </span>
                        <span className="admin-user-email" title={user.email}>{user.email}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <Badge tone={user.role === "admin" ? "accent" : "neutral"}>
                      {formatUserRole(user.role)}
                    </Badge>
                  </td>
                  <td className="admin-col-created admin-td-muted admin-td-num">
                    {formatDateShort(user.created_at)}
                  </td>
                  <td className="admin-td-muted admin-td-num">
                    {user.last_active_at ? formatDateShort(user.last_active_at) : "—"}
                  </td>
                  <td className="admin-td-num" title={`Всего: ${user.chat_count}`}>
                    <div className="admin-chats-stack">
                      <span className="admin-chats-stat">
                        {activeCount} {chatCountLabel(activeCount)}
                      </span>
                      {user.deleted_chat_count > 0 ? (
                        <span className="admin-archive-stat">
                          +{user.deleted_chat_count} архив
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="is-right" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="admin-row-chev-btn"
                      onClick={() => onSelectUser(user.id)}
                      aria-label={`Открыть чаты пользователя ${user.name}`}
                      title="Открыть чаты"
                    >
                      <IconChevron size={15} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
