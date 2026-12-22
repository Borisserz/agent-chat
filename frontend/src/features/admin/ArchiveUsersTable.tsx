/** Level 1 archive view: searchable full-width users table with skeletons and keyboard nav. */

import { formatDateShort, getInitials } from "../../core/format";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { IconRefresh, IconSearch, IconX } from "../../shared/ui/icons";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminUser } from "../../types/admin";
import { chatCountLabel } from "./adminFormat";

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
        <div className="admin-search-wrap">
          <IconSearch size={14} className="admin-search-ico" />
          <input
            className="admin-search is-with-ico"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Поиск по имени или email…"
            aria-label="Поиск пользователей"
          />
          {query ? (
            <button
              type="button"
              className="admin-search-clear"
              onClick={() => onQueryChange("")}
              aria-label="Сбросить поиск"
            >
              <IconX size={13} />
            </button>
          ) : null}
        </div>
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
          <div className="admin-empty-state" role="alert">
            <p className="admin-empty-title">{error}</p>
            <Button variant="secondary" size="sm" onClick={onRefresh}>
              <IconRefresh size={14} />
              <span>Повторить</span>
            </Button>
          </div>
        ) : users.length === 0 ? (
          <div className="admin-empty-state">
            <p className="admin-empty-title">
              {query.trim() ? "Никого не найдено" : "Пользователей пока нет"}
            </p>
            {query.trim() ? (
              <Button variant="secondary" size="sm" onClick={() => onQueryChange("")}>
                Сбросить поиск
              </Button>
            ) : null}
          </div>
        ) : (
          <table className="admin-data-table">
            <thead>
              <tr>
                <th>Пользователь</th>
                <th>Роль</th>
                <th>Создан</th>
                <th>Чаты</th>
                <th className="is-right">Действие</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                const activeCount = Math.max(0, user.chat_count - user.deleted_chat_count);
                return (
                <tr
                  key={user.id}
                  className="admin-data-row"
                  tabIndex={0}
                  onClick={() => onSelectUser(user.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelectUser(user.id);
                    }
                  }}
                >
                  <td>
                    <div className="admin-user-cell">
                      <span className="admin-avatar" aria-hidden="true">
                        {getInitials(user.name, user.email)}
                      </span>
                      <div className="admin-user-meta">
                        <span className="admin-user-name-row">
                          <span className="admin-user-name">{user.name}</span>
                          {!user.is_active ? (
                            <Badge tone="danger">Отключён</Badge>
                          ) : null}
                        </span>
                        <span className="admin-user-email">{user.email}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <Badge tone={user.role === "admin" ? "accent" : "neutral"} mono>
                      {user.role}
                    </Badge>
                  </td>
                  <td className="admin-td-muted admin-td-num">
                    {formatDateShort(user.created_at)}
                  </td>
                  <td className="admin-td-num" title={`Всего: ${user.chat_count}`}>
                    <span className="admin-chats-stat">
                      {activeCount} {chatCountLabel(activeCount)}
                    </span>
                    {user.deleted_chat_count > 0 ? (
                      <span className="admin-archive-stat">
                        +{user.deleted_chat_count} архив
                      </span>
                    ) : null}
                  </td>
                  <td className="is-right" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="admin-row-btn"
                      onClick={() => onSelectUser(user.id)}
                    >
                      Чаты →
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
