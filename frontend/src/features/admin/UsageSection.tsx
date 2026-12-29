/** Admin token usage KPIs, Prompt/Completion distribution bar, and sortable user table. */

import { useMemo, useState } from "react";
import { adminApi } from "../../api";
import { formatNumber, getInitials } from "../../core/format";
import { useAsyncResource } from "../../shared/hooks/useAsyncResource";
import { Button } from "../../shared/ui/Button";
import { IconRefresh } from "../../shared/ui/icons";
import { Skeleton, SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminUsage } from "../../types/admin";
import { localDateBoundaryIso } from "./adminFormat";
import { AdminEmptyState, clickableRowProps } from "./AdminPrimitives";

type Props = {
  onError: (value: string | null) => void;
  onSelectUser?: (userId: string) => void;
};

type SortKey = "total_tokens" | "live_tokens" | "archived_tokens" | "name";

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export function UsageSection({ onError, onSelectUser }: Props) {
  const [sortKey, setSortKey] = useState<SortKey>("total_tokens");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const dateRangeInvalid = Boolean(from && to && from > to);

  const { data: usage, loading, reload } = useAsyncResource<AdminUsage>(
    () =>
      adminApi.usage({
        from: dateRangeInvalid ? undefined : localDateBoundaryIso(from, false),
        to: dateRangeInvalid ? undefined : localDateBoundaryIso(to, true),
      }),
    [from, to, dateRangeInvalid],
    {
      enabled: !dateRangeInvalid,
      keepPreviousData: true,
      errorFallback: "Не удалось загрузить использование",
      onError,
    },
  );

  const sortedUsers = useMemo(() => {
    if (!usage) return [];
    const copy = [...usage.users];
    copy.sort((a, b) => {
      const factor = sortDir === "asc" ? 1 : -1;
      if (sortKey === "name") {
        return a.name.localeCompare(b.name, "ru") * factor;
      }
      return (a[sortKey] - b[sortKey]) * factor;
    });
    return copy;
  }, [usage, sortKey, sortDir]);

  const toggleSort = (next: SortKey) => {
    if (sortKey === next) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(next);
      setSortDir(next === "name" ? "asc" : "desc");
    }
  };

  const sortMark = (key: SortKey) => {
    if (sortKey !== key) return "";
    return sortDir === "asc" ? " ↑" : " ↓";
  };

  const ariaSort = (key: SortKey): "ascending" | "descending" | "none" => {
    if (sortKey !== key) return "none";
    return sortDir === "asc" ? "ascending" : "descending";
  };

  const hasDateFilter = Boolean(from || to);

  const cards = usage
    ? [
        { label: "Всего токенов", value: usage.total_tokens, hint: "Живые и архивные" },
        { label: "Входящие", value: usage.prompt_tokens, hint: "Запросы пользователей" },
        { label: "Исходящие", value: usage.completion_tokens, hint: "Ответы модели" },
        { label: "Из архива", value: usage.archived_tokens, hint: "Сохранено после удаления" },
      ]
    : [];

  const promptCompletionSum = usage
    ? Math.max(0, usage.prompt_tokens + usage.completion_tokens)
    : 0;
  const promptPct =
    usage && promptCompletionSum > 0
      ? (usage.prompt_tokens / promptCompletionSum) * 100
      : 0;
  const completionPct =
    usage && promptCompletionSum > 0
      ? (usage.completion_tokens / promptCompletionSum) * 100
      : 0;

  const grandTotal = usage ? Math.max(1, usage.total_tokens) : 1;

  return (
    <div className="admin-stack">
      <div className="admin-section-top">
        <div className="admin-usage-filters">
          <label>
            С
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(event) => setFrom(event.target.value)}
              aria-label="Начало периода"
              aria-invalid={dateRangeInvalid || undefined}
            />
          </label>
          <label>
            По
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(event) => setTo(event.target.value)}
              aria-label="Конец периода"
              aria-invalid={dateRangeInvalid || undefined}
            />
          </label>
          {hasDateFilter ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setFrom("");
                setTo("");
              }}
            >
              Сбросить
            </Button>
          ) : null}
        </div>
        <div className="admin-legend-inline">
          <span>
            <i className="admin-legend-dot is-accent" /> Живые
          </span>
          <span>
            <i className="admin-legend-dot is-muted" /> Архив
          </span>
        </div>
        <Button variant="ghost" size="sm" onClick={reload} disabled={loading || dateRangeInvalid}>
          <IconRefresh size={14} />
          <span>Обновить</span>
        </Button>
      </div>

      {dateRangeInvalid ? (
        <p className="admin-field-error" role="alert">
          Начало периода не может быть позже конца
        </p>
      ) : null}

      {loading && !usage ? (
        <>
          <div className="admin-stat-grid">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="admin-stat">
                <Skeleton width="55%" height={12} />
                <Skeleton width="72%" height={24} />
                <Skeleton width="65%" height={11} />
              </div>
            ))}
          </div>
          <SkeletonRows count={4} />
        </>
      ) : !usage ? (
        <AdminEmptyState
          message="Данных об использовании нет"
          onRetry={reload}
        />
      ) : (
        <>
          <div className="admin-stat-grid">
            {cards.map((card) => (
              <article key={card.label} className="admin-stat">
                <p>{card.label}</p>
                <strong>{formatNumber(card.value)}</strong>
                <span>{card.hint}</span>
              </article>
            ))}
          </div>

          <article className="admin-dist-card">
            <div className="admin-dist-head">
              <span>Входящие vs Исходящие</span>
              <strong>{formatNumber(promptCompletionSum)}</strong>
            </div>
            <div
              className="admin-dist-bar"
              role="img"
              aria-label={`Входящие: ${pct(usage.prompt_tokens, promptCompletionSum)}%, исходящие: ${pct(usage.completion_tokens, promptCompletionSum)}%`}
            >
              {promptPct > 0 ? <span className="admin-dist-seg is-prompt" style={{ width: `${promptPct}%` }} /> : null}
              {completionPct > 0 ? <span className="admin-dist-seg is-completion" style={{ width: `${completionPct}%` }} /> : null}
            </div>
            <div className="admin-dist-legend">
              <span>
                <i className="admin-legend-dot is-prompt" />
                Входящие: <b>{formatNumber(usage.prompt_tokens)}</b> (
                {pct(usage.prompt_tokens, promptCompletionSum)}%)
              </span>
              <span>
                <i className="admin-legend-dot is-ok" />
                Исходящие: <b>{formatNumber(usage.completion_tokens)}</b> (
                {pct(usage.completion_tokens, promptCompletionSum)}%)
              </span>
              {usage.provider_tokens > 0 || usage.estimated_tokens > 0 ? (
                <span>
                  От провайдера: <b>{formatNumber(usage.provider_tokens)}</b> · Оценка:{" "}
                  <b>{formatNumber(usage.estimated_tokens)}</b>
                </span>
              ) : null}
            </div>
          </article>

          <div className="admin-table-wrap">
            <table className="admin-data-table">
              <thead>
                <tr>
                  <th aria-sort={ariaSort("name")}>
                    <button
                      type="button"
                      className="admin-sort-btn"
                      onClick={() => toggleSort("name")}
                    >
                      Пользователь{sortMark("name")}
                    </button>
                  </th>
                  <th>Доля от общего</th>
                  <th className="is-right" aria-sort={ariaSort("total_tokens")}>
                    <button
                      type="button"
                      className="admin-sort-btn"
                      onClick={() => toggleSort("total_tokens")}
                    >
                      Всего{sortMark("total_tokens")}
                    </button>
                  </th>
                  <th className="is-right" aria-sort={ariaSort("live_tokens")}>
                    <button
                      type="button"
                      className="admin-sort-btn"
                      onClick={() => toggleSort("live_tokens")}
                    >
                      Живые{sortMark("live_tokens")}
                    </button>
                  </th>
                  <th className="is-right" aria-sort={ariaSort("archived_tokens")}>
                    <button
                      type="button"
                      className="admin-sort-btn"
                      onClick={() => toggleSort("archived_tokens")}
                    >
                      Архив{sortMark("archived_tokens")}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedUsers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="admin-td-muted">
                      {hasDateFilter ? (
                        <>
                          За выбранный период нет расхода токенов{" "}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setFrom("");
                              setTo("");
                            }}
                          >
                            Сбросить даты
                          </Button>
                        </>
                      ) : (
                        "Пока нет расхода токенов"
                      )}
                    </td>
                  </tr>
                ) : (
                  sortedUsers.map((user) => {
                    const livePct = (user.live_tokens / grandTotal) * 100;
                    const archPct = (user.archived_tokens / grandTotal) * 100;
                    const share = pct(user.total_tokens, grandTotal);
                    const breakdown = `Вход: ${formatNumber(user.prompt_tokens)} · Выход: ${formatNumber(user.completion_tokens)}`;
                    return (
                      <tr
                        key={user.id}
                        className={onSelectUser ? "admin-data-row" : undefined}
                        title={breakdown}
                        {...(onSelectUser ? clickableRowProps(() => onSelectUser(user.id)) : {})}
                      >
                        <td>
                          <div className="admin-user-cell">
                            <span className="admin-avatar" aria-hidden="true">
                              {getInitials(user.name, user.email)}
                            </span>
                            <div className="admin-user-meta">
                              <span className="admin-user-name">{user.name}</span>
                              <span className="admin-user-email">{user.email}</span>
                            </div>
                          </div>
                        </td>
                        <td className="admin-bar-cell">
                          <div className="admin-share-wrap">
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
                            <span className="admin-share-pct">{share}%</span>
                          </div>
                        </td>
                        <td className="is-right admin-td-num">
                          {formatNumber(user.total_tokens)}
                        </td>
                        <td className="is-right admin-td-num admin-td-muted">
                          {formatNumber(user.live_tokens)}
                        </td>
                        <td className="is-right admin-td-num admin-td-muted">
                          {formatNumber(user.archived_tokens)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
