/** Syntax-highlighted code block card with lazy highlight.js, throttled streaming, wrap, and collapse. */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sanitizeHtml } from "../../core/sanitize";
import { CopyButton } from "../ui/CopyButton";
import { IconWrapText } from "../ui/icons";
import {
  highlightCode,
  isHighlighterLoaded,
  loadHighlightEngine,
  type HighlightResult,
} from "./highlight";

const COLLAPSE_THRESHOLD = 30;
const COLLAPSE_MAX_HEIGHT = "24rem";
const COLLAPSE_ANIM_MS = 260;
const STREAM_HIGHLIGHT_MS = 130;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

type Props = {
  code: string;
  language?: string;
  incomplete?: boolean;
  onCopied?: () => void;
};

export const CodeBlock = memo(function CodeBlock({
  code,
  language,
  incomplete = false,
  onCopied,
}: Props) {
  const [wrapped, setWrapped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [animHeight, setAnimHeight] = useState<string | undefined>(undefined);
  const [engineReady, setEngineReady] = useState(isHighlighterLoaded);
  const [throttledCode, setThrottledCode] = useState(code);
  const lastRunRef = useRef(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const animTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const clearCollapseTimers = useCallback(() => {
    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => clearCollapseTimers, [clearCollapseTimers]);

  useEffect(() => {
    if (engineReady) return;
    let cancelled = false;
    void loadHighlightEngine()
      .then(() => {
        if (!cancelled) setEngineReady(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [engineReady]);

  useEffect(() => {
    if (!incomplete) {
      lastRunRef.current = Date.now();
      return;
    }
    const elapsed = Date.now() - lastRunRef.current;
    if (elapsed >= STREAM_HIGHLIGHT_MS) {
      lastRunRef.current = Date.now();
      setThrottledCode(code);
      return;
    }
    const id = window.setTimeout(() => {
      lastRunRef.current = Date.now();
      setThrottledCode(code);
    }, STREAM_HIGHLIGHT_MS - elapsed);
    return () => window.clearTimeout(id);
  }, [code, incomplete]);

  const effectiveCode = incomplete ? throttledCode : code;

  const highlighted = useMemo<HighlightResult>(
    () => highlightCode(effectiveCode, language),
    // Re-run once the lazy highlight.js chunk finishes loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effectiveCode, language, engineReady],
  );
  const safeHtml = useMemo(
    () => sanitizeHtml(highlighted.html),
    [highlighted.html],
  );

  const lineCount = useMemo(() => {
    if (!code) return 0;
    return code.split("\n").length;
  }, [code]);

  const canCollapse = !incomplete && lineCount > COLLAPSE_THRESHOLD;
  const isCollapsed = canCollapse && !expanded;

  const toggleExpand = useCallback(() => {
    const pre = preRef.current;
    clearCollapseTimers();

    if (!expanded) {
      if (!pre || prefersReducedMotion()) {
        setExpanded(true);
        setAnimHeight(undefined);
        return;
      }
      const startHeight = pre.getBoundingClientRect().height;
      const targetHeight = pre.scrollHeight;
      setAnimHeight(`${startHeight}px`);
      setExpanded(true);
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        setAnimHeight(`${targetHeight}px`);
        animTimerRef.current = window.setTimeout(() => {
          animTimerRef.current = null;
          setAnimHeight(undefined);
        }, COLLAPSE_ANIM_MS);
      });
      return;
    }

    // Collapsing: gently bring the card header back into view if scrolled above viewport.
    const card = cardRef.current;
    const reduced = prefersReducedMotion();
    if (card) {
      const rect = card.getBoundingClientRect();
      const scroller = card.closest(".messages, .ui-dialog-body");
      const topEdge = scroller ? scroller.getBoundingClientRect().top : 0;
      if (rect.top < topEdge) {
        card.scrollIntoView({
          block: "nearest",
          behavior: reduced ? "auto" : "smooth",
        });
      }
    }

    if (!pre || reduced) {
      setExpanded(false);
      setAnimHeight(undefined);
      return;
    }

    setAnimHeight(`${pre.scrollHeight}px`);
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      setExpanded(false);
      setAnimHeight(COLLAPSE_MAX_HEIGHT);
      animTimerRef.current = window.setTimeout(() => {
        animTimerRef.current = null;
        setAnimHeight(undefined);
      }, COLLAPSE_ANIM_MS);
    });
  }, [expanded, clearCollapseTimers]);

  const preStyle = canCollapse && animHeight !== undefined ? { maxHeight: animHeight } : undefined;
  const isAnimating = canCollapse && animHeight !== undefined;

  return (
    <div ref={cardRef} className={`md-code-card${incomplete ? " is-streaming" : ""}`}>
      <div className="md-code-head">
        <div className="md-code-meta">
          <span className="md-code-lang">{highlighted.label}</span>
          {incomplete ? (
            <span className="md-code-live">
              <span className="md-code-live-dot" aria-hidden="true" />
              {lineCount} стр.
            </span>
          ) : lineCount > 0 ? (
            <span className="md-code-lines">{lineCount} стр.</span>
          ) : null}
        </div>
        <div className="md-code-tools">
          <button
            type="button"
            className={`md-code-tool is-reveal${wrapped ? " is-active" : ""}`}
            aria-pressed={wrapped}
            aria-label={wrapped ? "Отключить перенос строк" : "Перенос строк"}
            onClick={() => setWrapped((v) => !v)}
          >
            <IconWrapText size={13} />
            <span className="btn-reveal-track">
              <span className="btn-reveal-inner">Перенос строк</span>
            </span>
          </button>
          <CopyButton
            text={code}
            label="Копировать"
            copiedLabel="Скопировано"
            revealLabel
            className="md-code-copy"
            onCopied={onCopied}
          />
        </div>
      </div>
      <pre
        ref={preRef}
        className={`md-code-pre${wrapped ? " is-wrapped" : ""}${isCollapsed ? " is-collapsed" : ""}${isAnimating ? " is-animating" : ""}`}
        style={preStyle}
      >
        <code
          className={`hljs language-${highlighted.id}`}
          dangerouslySetInnerHTML={{ __html: safeHtml }}
        />
      </pre>
      {canCollapse ? (
        <button
          type="button"
          className="md-code-expand"
          onClick={toggleExpand}
          aria-expanded={expanded}
        >
          <span>{expanded ? "Свернуть" : `Развернуть все ${lineCount} строк`}</span>
          <svg
            className={`md-code-expand-ico${expanded ? " is-expanded" : ""}`}
            width={12}
            height={12}
            viewBox="0 0 12 12"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M2.5 4.5 6 8l3.5-3.5"
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ) : null}
    </div>
  );
});
