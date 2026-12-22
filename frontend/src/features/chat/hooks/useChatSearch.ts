/** Debounced server-side chat message search with stale-response guard. */

import { useEffect, useRef, useState } from "react";
import { chatApi } from "../../../api";
import type { ChatSearchHit } from "../../../types/chat";

export function useChatSearch() {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ChatSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const seqRef = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      seqRef.current += 1;
      setHits([]);
      setSearching(false);
      return;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void chatApi
        .search(trimmed)
        .then((next) => {
          if (seqRef.current === seq) {
            setHits(next);
            setSearching(false);
          }
        })
        .catch(() => {
          if (seqRef.current === seq) {
            setHits([]);
            setSearching(false);
          }
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  return { query, setQuery, hits, searching };
}
