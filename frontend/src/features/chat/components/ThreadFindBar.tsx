/** In-thread find bar (Cmd/Ctrl+F): non-mutating CSS Highlight API matches + smooth jump. */

import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { usePresence } from "../../../shared/hooks/usePresence";
import { IconSearch, IconX } from "../../../shared/ui/icons";
import type { ChatMsg } from "../../../types/chat";
import {
  applyFindHighlights,
  clearFindHighlights,
  collectDomMatches,
  formatMatchCounter,
  indexOfMatchInMessage,
  revealDomMatch,
  showFindMarker,
  stepMatchIndex,
  type ThreadFindDomMatch,
} from "../lib/threadFind";
import styles from "./ThreadFindBar.module.css";

type Props = {
  messagesRef: RefObject<HTMLDivElement | null>;
  msgs: ChatMsg[];
  chatKey: string | null;
  onJumpToMatch?: (messageId: string | null, needsPulse: boolean) => void;
  reveal?: ThreadFindReveal | null;
  onRevealHandled?: () => void;
};

export type ThreadFindReveal = {
  messageId: string;
  query: string;
  nonce: number;
};

function ArrowUpIcon() {
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 19V5M6 11l6-6 6 6"
      />
    </svg>
  );
}

function ArrowDownIcon() {
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 5v14M6 13l6 6 6-6"
      />
    </svg>
  );
}

function readShortSelectionInRoot(root: HTMLElement | null): string {
  if (!root) return "";
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return "";
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return "";
  const text = selection.toString().trim();
  if (!text || text.length > 80 || /[\r\n]/.test(text)) return "";
  return text;
}

const STREAM_REINDEX_THROTTLE_MS = 200;
const PRESENCE_EXIT_MS = 120;

export const ThreadFindBar = memo(function ThreadFindBar({
  messagesRef,
  msgs,
  chatKey,
  onJumpToMatch,
  reveal = null,
  onRevealHandled,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);

  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const matchesRef = useRef<ThreadFindDomMatch[]>([]);
  const activeIndexRef = useRef(-1);
  const openRef = useRef(open);
  openRef.current = open;
  const queryRef = useRef(query);
  queryRef.current = query;
  const reindexTimerRef = useRef<number | null>(null);
  const lastReindexTimeRef = useRef(0);
  const hasMessages = msgs.length > 0;
  const hasMessagesRef = useRef(hasMessages);
  hasMessagesRef.current = hasMessages;
  const onJumpToMatchRef = useRef(onJumpToMatch);
  onJumpToMatchRef.current = onJumpToMatch;
  const preferredMessageIdRef = useRef<string | null>(null);
  const onRevealHandledRef = useRef(onRevealHandled);
  onRevealHandledRef.current = onRevealHandled;

  const cancelReindexTimer = useCallback(() => {
    if (reindexTimerRef.current !== null) {
      window.clearTimeout(reindexTimerRef.current);
      reindexTimerRef.current = null;
    }
  }, []);

  const focusInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    });
  }, []);

  const close = useCallback(
    (restoreFocus = false) => {
      cancelReindexTimer();
      setOpen(false);
      setMatchCount(0);
      setActiveIndex(-1);
      matchesRef.current = [];
      activeIndexRef.current = -1;
      clearFindHighlights();
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (restoreFocus && target && target.isConnected) {
        window.requestAnimationFrame(() => {
          if (target.isConnected) {
            target.focus({ preventScroll: true });
          }
        });
      }
    },
    [cancelReindexTimer],
  );

  const activateMatch = useCallback(
    (matches: ThreadFindDomMatch[], idx: number, shouldReveal: boolean) => {
      matchesRef.current = matches;
      const total = matches.length;
      const nextIdx = total > 0 && idx >= 0 ? Math.min(idx, total - 1) : -1;
      activeIndexRef.current = nextIdx;
      setMatchCount(total);
      setActiveIndex(nextIdx);

      applyFindHighlights(matches, nextIdx);
      if (nextIdx >= 0) {
        showFindMarker(matches[nextIdx]);
      }
      if (shouldReveal && nextIdx >= 0) {
        const match = matches[nextIdx];
        onJumpToMatchRef.current?.(match.messageId, false);
        revealDomMatch(match);
      }
    },
    [],
  );

  const runSearch = useCallback(
    (searchQuery: string, opts: { resetIndex: boolean; shouldReveal: boolean }) => {
      const root = messagesRef.current;
      if (!root || !searchQuery.trim()) {
        matchesRef.current = [];
        activeIndexRef.current = -1;
        setMatchCount(0);
        setActiveIndex(-1);
        clearFindHighlights();
        return;
      }
      const matches = collectDomMatches(root, searchQuery);
      const preferredId = preferredMessageIdRef.current;
      const preferredIdx = indexOfMatchInMessage(matches, preferredId);
      if (preferredId && preferredIdx < 0) {
        const targetReady = Boolean(root.querySelector(`[data-msg-id="${CSS.escape(preferredId)}"]`));
        if (!targetReady) {
          activateMatch(matches, -1, false);
          return;
        }
        preferredMessageIdRef.current = null;
        onRevealHandledRef.current?.();
      }
      const targetIdx =
        matches.length === 0
          ? -1
          : preferredIdx >= 0
            ? preferredIdx
            : opts.resetIndex
              ? 0
              : Math.min(Math.max(activeIndexRef.current, 0), matches.length - 1);
      if (preferredIdx >= 0) {
        preferredMessageIdRef.current = null;
        onRevealHandledRef.current?.();
      }
      activateMatch(matches, targetIdx, preferredIdx >= 0 ? true : opts.shouldReveal);
    },
    [activateMatch, messagesRef],
  );

  const step = useCallback(
    (delta: 1 | -1) => {
      const root = messagesRef.current;
      if (!root || !query.trim()) return;
      // Re-scan if DOM nodes detached (e.g. after streaming update).
      let matches = matchesRef.current;
      if (matches.length === 0 || matches.some((m) => !m.node.isConnected)) {
        matches = collectDomMatches(root, query);
      }
      if (matches.length === 0) {
        activateMatch([], -1, false);
        return;
      }
      const nextIdx = stepMatchIndex(activeIndexRef.current, matches.length, delta);
      activateMatch(matches, nextIdx, true);
    },
    [activateMatch, messagesRef, query],
  );

  // Intercept Cmd/Ctrl+F when active chat has messages and no modal/dialog is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.code === "KeyF"
      ) {
        if (!hasMessagesRef.current) return;
        if (document.querySelector('[aria-modal="true"], dialog[open]')) return;
        event.preventDefault();
        if (!openRef.current && document.activeElement instanceof HTMLElement) {
          previousFocusRef.current = document.activeElement;
        }
        const seeded = readShortSelectionInRoot(messagesRef.current);
        if (seeded) {
          setQuery(seeded);
        }
        setOpen(true);
        focusInput();
      } else if (
        event.key === "Escape" &&
        openRef.current &&
        !document.querySelector('[aria-modal="true"], dialog[open]')
      ) {
        event.preventDefault();
        close(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, focusInput, messagesRef]);

  // Close & clear highlights when switching chats or clearing messages.
  useEffect(() => {
    close();
    setQuery("");
  }, [chatKey, close]);

  useEffect(() => {
    if (!reveal?.query.trim() || !reveal.messageId) return;
    preferredMessageIdRef.current = reveal.messageId;
    setQuery(reveal.query);
    setOpen(true);
  }, [reveal]);

  useEffect(() => {
    if (!hasMessages && open) {
      close();
    }
  }, [hasMessages, open, close]);

  // Re-run search when query changes or bar opens.
  useEffect(() => {
    cancelReindexTimer();
    if (!open) {
      clearFindHighlights();
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      lastReindexTimeRef.current = Date.now();
      runSearch(query, { resetIndex: true, shouldReveal: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, query, runSearch, cancelReindexTimer]);

  // Gently re-index when messages update while bar is open (throttled during streaming,
  // decoupled from open/query via refs so typing never triggers a duplicate scan).
  useEffect(() => {
    if (!openRef.current || !queryRef.current.trim()) return;
    if (reindexTimerRef.current !== null) return;
    const elapsed = Date.now() - lastReindexTimeRef.current;
    const delay = Math.max(0, STREAM_REINDEX_THROTTLE_MS - elapsed);
    reindexTimerRef.current = window.setTimeout(() => {
      reindexTimerRef.current = null;
      if (!openRef.current || !queryRef.current.trim()) return;
      lastReindexTimeRef.current = Date.now();
      runSearch(queryRef.current, { resetIndex: false, shouldReveal: false });
    }, delay);
  }, [msgs, runSearch]);

  // Always clear timers and CSS highlights on unmount.
  useEffect(
    () => () => {
      cancelReindexTimer();
      clearFindHighlights();
    },
    [cancelReindexTimer],
  );

  const handleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }
    },
    [close, step],
  );

  const visible = open && hasMessages;
  const presence = usePresence(visible, PRESENCE_EXIT_MS);

  if (!presence.mounted) return null;

  const hasQuery = query.trim().length > 0;
  const counterLabel = formatMatchCounter(activeIndex, matchCount, hasQuery);

  return (
    <div
      className={styles.bar}
      role="search"
      aria-label="Поиск в текущем чате"
      aria-hidden={presence.state === "closing" || undefined}
      data-thread-find-bar={presence.state}
      data-state={presence.state}
    >
      <IconSearch size={14} className={styles.searchIcon} />
      <input
        ref={inputRef}
        type="text"
        className={styles.input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleInputKeyDown}
        placeholder="Найти в чате…"
        aria-label="Поиск по сообщениям чата"
        spellCheck={false}
        autoComplete="off"
      />
      {counterLabel ? (
        <span
          className={`${styles.counter}${matchCount === 0 ? ` ${styles.counterEmpty}` : ""}`}
          aria-live="polite"
        >
          {counterLabel}
        </span>
      ) : null}
      <span className={styles.kbdHint} aria-hidden="true">
        <kbd className={styles.kbd}>⇧↵</kbd>
        <kbd className={styles.kbd}>↵</kbd>
      </span>
      <span className={styles.divider} aria-hidden="true" />
      <button
        type="button"
        className={styles.navBtn}
        disabled={matchCount === 0}
        onClick={() => step(-1)}
        aria-label="Предыдущее совпадение"
        title="Предыдущее (⇧↵)"
      >
        <ArrowUpIcon />
      </button>
      <button
        type="button"
        className={styles.navBtn}
        disabled={matchCount === 0}
        onClick={() => step(1)}
        aria-label="Следующее совпадение"
        title="Следующее (↵)"
      >
        <ArrowDownIcon />
      </button>
      <button
        type="button"
        className={styles.navBtn}
        onClick={() => close(true)}
        aria-label="Закрыть поиск"
        title="Закрыть (Esc)"
      >
        <IconX size={14} />
      </button>
    </div>
  );
});
