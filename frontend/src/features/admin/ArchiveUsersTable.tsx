/** Level 1 archive view: searchable full-width users table. */

import { formatDateShort } from "../../core/format";
import type { AdminUser } from "../../types/admin";
import { chatCountLabel, userInitials } from "./adminFormat";

type Props = {
  users: AdminUser[];
  totalCount: number;
  query: string;
  loading: boolean;
  onQueryChange: (value: string) => void;
  onSelectUser: (userId: string) => void;
};

export function ArchiveUsersTable({
  users,
  totalCount,
  query,
  loading,
  onQueryChange,
  onSelectUser,
}: Props) {
  return (
    <div className="admin-drill">
      <div className="admin-toolbar">
        <input
          className="admin-search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Поиск по имени или email…"
          aria-label="Поиск пользователей"
        />
        <span className="admin-count-pill">
          {users.length} из {totalCount}
        </span>
      </div>

      <div className="admin-table-scroll">
        {loading ? (
          <p className="admin-empty">Загружаю пользователей…</p>
        ) : users.length === 0 ? (
          <p className="admin-empty">Никого не найдено</p>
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
              {users.map((user) => (
                <tr
                  key={user.id}
                  className="admin-data-row"
                  onClick={() => onSelectUser(user.id)}
                >
                  <td>
                    <div className="admin-user-cell">
                      <span className="admin-avatar" aria-hidden="true">
                        {userInitials(user.name, user.email)}
                      </span>
                      <div className="admin-user-meta">
                        <span className="admin-user-name">{user.name}</span>
                        <span className="admin-user-email">{user.email}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span
                      className={`admin-role-pill${user.role === "admin" ? " is-admin" : ""}`}
                    >
                      {user.role}
                    </span>
                  </td>
                  <td className="admin-td-muted admin-td-num">
                    {formatDateShort(user.created_at)}
                  </td>
                  <td className="admin-td-num">
                    <span className="admin-chats-stat">
                      {user.chat_count} {chatCountLabel(user.chat_count)}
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
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
