/** Shared inline rename state controller with duplicate commit/cancel guard. */

import { useCallback, useRef, useState, type KeyboardEvent } from "react";

export function useInlineRename(
  currentValue: string,
  onCommit: (next: string) => void,
) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(currentValue);
  const settledRef = useRef(false);

  const startRename = useCallback(() => {
    settledRef.current = false;
    setDraft(currentValue);
    setRenaming(true);
  }, [currentValue]);

  const commitRename = useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    const trimmed = draft.trim();
    if (trimmed && trimmed !== currentValue) {
      onCommit(trimmed);
    }
    setRenaming(false);
  }, [currentValue, draft, onCommit]);

  const cancelRename = useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    setDraft(currentValue);
    setRenaming(false);
  }, [currentValue]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitRename();
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancelRename();
      }
    },
    [cancelRename, commitRename],
  );

  return {
    renaming,
    draft,
    setDraft,
    startRename,
    commitRename,
    cancelRename,
    handleKeyDown,
  };
}
