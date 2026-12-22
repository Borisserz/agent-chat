/** Sidebar search input and highlighted server-side search results. */

import type { ChatSearchHit, HistoryItem } from "../../../types/chat";
import { highlightMatch } from "./highlightMatch";

type Props = {
  query: string;
  onQueryChange: (value: string) => void;
  hits: ChatSearchHit[];
  searching: boolean;
  maxLength: number;
  onOpenHistory: (item: HistoryItem) => void;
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
      className="hist-create"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <input
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Поиск по чатам…"
        aria-label="Поиск по чатам"
        maxLength={maxLength}
      />
    </form>
  );
}

export function SidebarSearchResults({
  query,
  hits,
  searching,
  onOpenHistory,
}: Omit<Props, "onQueryChange" | "maxLength">) {
  if (searching) {
    return <p className="sidebar-history-empty">Ищу…</p>;
  }
  if (hits.length === 0) {
    return <p className="sidebar-history-empty">Ничего не найдено</p>;
  }
  return (
    <ul className="hist-flat">
      {hits.map((hit) => {
        const snippet = hit.snippet || hit.text;
        return (
          <li key={hit.message_id}>
            <button
              type="button"
              className="sidebar-history-item"
              onClick={() =>
                onOpenHistory({
                  id: hit.chat_id,
                  title: hit.title,
                  savedAt: Date.parse(hit.created_at) || Date.now(),
                })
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
