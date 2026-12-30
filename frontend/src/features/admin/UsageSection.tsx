/** Admin token usage KPIs, Prompt/Completion distribution bar, and sortable user table. */

import { useCallback, useEffect, useMemo, useState } from "react";
import { adminApi } from "../../api";
import { formatNumber, getInitials } from "../../core/format";
import { useAsyncResource } from "../../shared/hooks/useAsyncResource";
import { Button } from "../../shared/ui/Button";
import { IconRefresh } from "../../shared/ui/icons";
import { Skeleton, SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminUsage, AdminUsageUser } from "../../types/admin";
import {
  type DatePreset,
  detectDatePreset,
  getDatePresetRange,
  localDateBoundaryIso,
} from "./adminFormat";
import { AdminEmptyState, clickableRowProps } from "./AdminPrimitives";

type Props = {
  onError: (value: string | null) => void;
  onSelectUser?: (userId: string) => void;
};

type SortKey = "total_tokens" | "live_tokens" | "archived_tokens" | "name";

type ActivePopover = {
  user: AdminUsageUser;
  share: number;
  left: number;
  top: number;
  placement: "above" | "below";
};

const DATE_PRESETS: ReadonlyArray<{ id: DatePreset; label: string }> = [
  { id: "7d", label: "7д" },
  { id: "30d", label: "30д" },
  { id: "all", label: "Всё" },
];

const POPOVER_W = 248;
const POPOVER_H = 148;
const POPOVER_GAP = 8;

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function computePopoverPosition(el: HTMLElement): Pick<ActivePopover, "left" | "top" | "placement"> {
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rawLeft = rect.left + Math.min(rect.width * 0.4, 220) - POPOVER_W / 2;
  const left = Math.max(12, Math.min(vw - POPOVER_W - 12, rawLeft));
  const fitsAbove = rect.top - POPOVER_GAP - POPOVER_H >= 12;
  if (fitsAbove) {
    return { left, top: rect.top - POPOVER_GAP, placement: "above" };
  }
  const top = Math.min(vh - POPOVER_H - 12, rect.bottom + POPOVER_GAP);
  return { left, top: Math.max(12, top), placement: "below" };
}

export function UsageSection({ onError, onSelectUser }: Props) {
  const [sortKey, setSortKey] = useState<SortKey>("total_tokens");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [popover, setPopover] = useState<ActivePopover | null>(null);

  const dateRangeInvalid = Boolean(from && to && from > to);
  const activePreset = useMemo(() => detectDatePreset(from, to), [from, to]);

  const clearPopover = useCallback(() => setPopover(null), []);

  useEffect(() => {
    if (!popover) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearPopover();
    };
    window.addEventListener("scroll", clearPopover, true);
    window.addEventListener("resize", clearPopover);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", clearPopover, true);
      window.removeEventListener("resize", clearPopover);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [popover, clearPopover]);

  const applyPreset = (preset: DatePreset) => {
    const range = getDatePresetRange(preset);
    setFrom(range.from);
    setTo(range.to);
    clearPopover();
  };

  const showPopover = (user: AdminUsageUser, share: number, el: HTMLElement) => {
    setPopover({
      user,
      share,
      ...computePopoverPosition(el),
    });
  };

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
    clearPopover();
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
          <div className="admin-seg" role="group" aria-label="Быстрый выбор периода">
            {DATE_PRESETS.map((preset) => {
              const active = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  className={active ? "admin-seg-btn is-active" : "admin-seg-btn"}
                  onClick={() => applyPreset(preset.id)}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          <label>
            С
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(event) => {
                setFrom(event.target.value);
                clearPopover();
              }}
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
              onChange={(event) => {
                setTo(event.target.value);
                clearPopover();
              }}
              aria-label="Конец периода"
              aria-invalid={dateRangeInvalid || undefined}
            />
          </label>
          {hasDateFilter ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => applyPreset("all")}
            >
              Сбросить
            </Button>
          ) : null}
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

          <div className="admin-table-section">
            <div className="admin-table-head-bar">
              <span className="admin-table-head-title">По пользователям</span>
              <div className="admin-legend-inline">
                <span>
                  <i className="admin-legend-dot is-accent" /> Живые
                </span>
                <span>
                  <i className="admin-legend-dot is-muted" /> Архив
                </span>
              </div>
            </div>

            <div className="admin-table-wrap">
              <table className="admin-data-table is-usage">
                <colgroup>
                  <col className="admin-col-user" />
                  <col className="admin-col-share" />
                  <col className="admin-col-num" />
                  <col className="admin-col-num" />
                  <col className="admin-col-num" />
                </colgroup>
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
                              onClick={() => applyPreset("all")}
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
                      const isPopoverActive = popover?.user.id === user.id;
                      return (
                        <tr
                          key={user.id}
                          className={onSelectUser ? "admin-data-row" : "admin-usage-row"}
                          aria-describedby={isPopoverActive ? "usage-row-popover" : undefined}
                          onMouseEnter={(event) => showPopover(user, share, event.currentTarget)}
                          onMouseLeave={clearPopover}
                          onFocus={(event) => showPopover(user, share, event.currentTarget)}
                          onBlur={clearPopover}
                          {...(onSelectUser
                            ? clickableRowProps(() => onSelectUser(user.id))
                            : { tabIndex: 0 })}
                        >
                          <td>
                            <div className="admin-user-cell">
                              <span className="admin-avatar" aria-hidden="true">
                                {getInitials(user.name, user.email)}
                              </span>
                              <div className="admin-user-meta">
                                <span className="admin-user-name" title={user.name}>{user.name}</span>
                                <span className="admin-user-email" title={user.email}>{user.email}</span>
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
          </div>

          {popover ? (
            <div
              id="usage-row-popover"
              role="tooltip"
              className={`admin-usage-popover is-${popover.placement}`}
              style={{ left: `${popover.left}px`, top: `${popover.top}px` }}
            >
              <div className="admin-usage-popover-head">
                <span className="admin-usage-popover-name">{popover.user.name}</span>
                <span className="admin-usage-popover-share">{popover.share}%</span>
              </div>
              <dl className="admin-usage-popover-grid">
                <div>
                  <dt>
                    <i className="admin-legend-dot is-prompt" /> Входящие
                  </dt>
                  <dd>{formatNumber(popover.user.prompt_tokens)}</dd>
                </div>
                <div>
                  <dt>
                    <i className="admin-legend-dot is-ok" /> Исходящие
                  </dt>
                  <dd>{formatNumber(popover.user.completion_tokens)}</dd>
                </div>
                <div>
                  <dt>
                    <i className="admin-legend-dot is-accent" /> Живые
                  </dt>
                  <dd>{formatNumber(popover.user.live_tokens)}</dd>
                </div>
                <div>
                  <dt>
                    <i className="admin-legend-dot is-muted" /> Архив
                  </dt>
                  <dd>{formatNumber(popover.user.archived_tokens)}</dd>
                </div>
              </dl>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
