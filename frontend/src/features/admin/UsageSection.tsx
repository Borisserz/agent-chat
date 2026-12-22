/** Admin token usage KPIs and proportional live/archived breakdown table. */

import { useEffect, useState } from "react";
import { adminApi } from "../../api/endpoints";
import type { AdminUsage } from "../../domain/chatTypes";
import { errorText, formatTokens } from "./adminFormat";

type Props = {
  onError: (value: string | null) => void;
};

export function UsageSection({ onError }: Props) {
  const [usage, setUsage] = useState<AdminUsage | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    onError(null);
    void adminApi
      .usage()
      .then((next) => {
        if (!cancelled) setUsage(next);
      })
      .catch((err) => {
        if (!cancelled) onError(errorText(err, "Не удалось загрузить использование"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  if (loading) return <p className="admin-empty">Считаю токены…</p>;
  if (!usage) return <p className="admin-empty">Данных пока нет</p>;

  const cards = [
    { label: "Всего токенов", value: usage.total_tokens, hint: "Живые и архивные" },
    { label: "Входящие", value: usage.prompt_tokens, hint: "Запросы пользователей" },
    { label: "Исходящие", value: usage.completion_tokens, hint: "Ответы модели" },
    { label: "Из архива", value: usage.archived_tokens, hint: "Сохранено после удаления" },
  ];

  const maxUserTotal = Math.max(
    1,
    ...usage.users.map((user) => user.total_tokens),
  );

  return (
    <div className="admin-stack">
      <div className="admin-stat-grid">
        {cards.map((card) => (
          <article key={card.label} className="admin-stat">
            <p>{card.label}</p>
            <strong>{formatTokens(card.value)}</strong>
            <span>{card.hint}</span>
          </article>
        ))}
      </div>

      <p className="admin-note">
        От провайдера: {formatTokens(usage.provider_tokens)} · оценка по тексту:{" "}
        {formatTokens(usage.estimated_tokens)}
      </p>

      <div className="admin-table-wrap">
        <table className="admin-data-table">
          <thead>
            <tr>
              <th>Пользователь</th>
              <th>Доля</th>
              <th className="is-right">Всего</th>
              <th className="is-right">Живые</th>
              <th className="is-right">Архив</th>
            </tr>
          </thead>
          <tbody>
            {usage.users.length === 0 ? (
              <tr>
                <td colSpan={5} className="admin-td-muted">
                  Пока нет расхода токенов
                </td>
              </tr>
            ) : (
              usage.users.map((user) => {
                const livePct = (user.live_tokens / maxUserTotal) * 100;
                const archPct = (user.archived_tokens / maxUserTotal) * 100;
                return (
                  <tr key={user.id}>
                    <td>
                      <div className="admin-user-meta">
                        <span className="admin-user-name">{user.name}</span>
                        <span className="admin-user-email">{user.email}</span>
                      </div>
                    </td>
                    <td className="admin-bar-cell">
                      <div className="admin-usage-bar" aria-hidden="true">
                        <span
                          className="admin-usage-bar-live"
                          style={{ width: `${livePct}%` }}
                        />
                        <span
                          className="admin-usage-bar-arch"
                          style={{ width: `${archPct}%` }}
                        />
                      </div>
                    </td>
                    <td className="is-right admin-td-num">
                      {formatTokens(user.total_tokens)}
                    </td>
                    <td className="is-right admin-td-num admin-td-muted">
                      {formatTokens(user.live_tokens)}
                    </td>
                    <td className="is-right admin-td-num admin-td-muted">
                      {formatTokens(user.archived_tokens)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
