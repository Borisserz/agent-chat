/** Syntax-highlighted code block card with lazy highlight.js, throttled streaming, wrap, and collapse. */

import { memo, useEffect, useMemo, useRef, useState } from "react";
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
const STREAM_HIGHLIGHT_MS = 130;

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
  const [engineReady, setEngineReady] = useState(isHighlighterLoaded);
  const [throttledCode, setThrottledCode] = useState(code);
  const lastRunRef = useRef(0);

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

  return (
    <div className={`md-code-card${incomplete ? " is-streaming" : ""}`}>
      <div className="md-code-head">
        <div className="md-code-meta">
          <span className="md-code-lang">{highlighted.label}</span>
          {incomplete ? (
            <span className="md-code-live">
              <span className="md-code-live-dot" aria-hidden="true" />
              {lineCount} стр.
            </span>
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
        className={`md-code-pre${wrapped ? " is-wrapped" : ""}${isCollapsed ? " is-collapsed" : ""}`}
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
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {expanded ? "Свернуть" : `Развернуть все ${lineCount} строк`}
        </button>
      ) : null}
    </div>
  );
});
