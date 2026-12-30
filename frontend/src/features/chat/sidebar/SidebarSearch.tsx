/** Sidebar search input and highlighted server-side search results. */

import { IconSearch, IconX } from "../../../shared/ui/icons";
import { Skeleton } from "../../../shared/ui/Skeleton";
import type { ChatSearchHit, HistoryItem } from "../../../types/chat";
import { highlightMatch } from "./highlightMatch";

type Props = {
  query: string;
  onQueryChange: (value: string) => void;
  hits: ChatSearchHit[];
  searching: boolean;
  error?: boolean;
  onRetry?: () => void;
  maxLength: number;
  onOpenHistory: (
    item: HistoryItem,
    target?: { messageId?: string | null; query?: string },
  ) => void;
};

export function SidebarSearchInput({
  query,
  onQueryChange,
  maxLength,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  maxLength: number;
}) {
  return (
    <form
      className="hist-search"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <span className="hist-search-ico" aria-hidden="true">
        <IconSearch size={14} />
      </span>
      <input
        type="search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Поиск…"
        aria-label="Поиск по чатам"
        maxLength={maxLength}
      />
      {query ? (
        <button
          type="button"
          className="hist-search-clear"
          onClick={() => onQueryChange("")}
          aria-label="Очистить поиск"
          title="Очистить"
        >
          <IconX size={13} />
        </button>
      ) : null}
    </form>
  );
}

export function SidebarSearchResults({
  query,
  hits,
  searching,
  error = false,
  onRetry,
  onOpenHistory,
}: Omit<Props, "onQueryChange" | "maxLength">) {
  if (searching) {
    return (
      <div
        className="hist-search-skeleton"
        role="status"
        aria-busy="true"
        aria-label="Поиск по чатам"
      >
        {Array.from({ length: 3 }).map((_, idx) => (
          <div key={idx} className="hist-search-skeleton-row">
            <Skeleton width={`${62 + ((idx * 15) % 24)}%`} height={12} radius={6} />
            <Skeleton width={`${82 - ((idx * 11) % 22)}%`} height={10} radius={5} />
          </div>
        ))}
      </div>
    );
  }
  if (error) {
    return (
      <div className="hist-search-error" role="alert">
        <p className="sidebar-history-empty">Не удалось выполнить поиск</p>
        {onRetry ? (
          <button
            type="button"
            className="hist-search-retry"
            onClick={onRetry}
          >
            Повторить
          </button>
        ) : null}
      </div>
    );
  }
  if (hits.length === 0) {
    return <p className="sidebar-history-empty">Ничего не найдено</p>;
  }
  return (
    <ul className="hist-flat">
      {hits.map((hit) => {
        const snippet = hit.snippet || hit.text;
        return (
          <li key={`${hit.chat_id}:${hit.message_id ?? "title"}:${hit.message_seq ?? 0}`} className="hist-row">
            <button
              type="button"
              className="sidebar-history-item"
              onClick={() =>
                onOpenHistory(
                  {
                    id: hit.chat_id,
                    title: hit.title,
                    savedAt: Date.parse(hit.created_at) || Date.now(),
                  },
                  { messageId: hit.message_id, query },
                )
              }
              title={snippet}
            >
              <span className="sidebar-history-title">{hit.title}</span>
              <span className="sidebar-history-meta hist-search-snippet">
                {highlightMatch(snippet, query)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
