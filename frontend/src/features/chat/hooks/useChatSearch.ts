/** Debounced server-side chat message search with AbortController and error state. */

import { useCallback, useEffect, useRef, useState } from "react";
import { chatApi } from "../../../api";
import { isAbortError } from "../../../core/errors";
import type { ChatSearchHit } from "../../../types/chat";

export function useChatSearch() {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ChatSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const seqRef = useRef(0);

  const retry = useCallback(() => {
    setRetryTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      seqRef.current += 1;
      setHits([]);
      setSearching(false);
      setError(false);
      return;
    }
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setSearching(true);
    setError(false);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void chatApi
        .search(trimmed, controller.signal)
        .then((next) => {
          if (seqRef.current === seq) {
            setHits(next);
            setSearching(false);
            setError(false);
          }
        })
        .catch((err) => {
          if (isAbortError(err) || controller.signal.aborted) return;
          if (seqRef.current === seq) {
            setHits([]);
            setSearching(false);
            setError(true);
          }
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, retryTick]);

  return { query, setQuery, hits, searching, error, retry };
}
