/** Syntax-highlighted code block card with language badge and copy action. */

import { memo, useMemo } from "react";
import { sanitizeHtml } from "../../core/sanitize";
import { CopyButton } from "../ui/CopyButton";
import { highlightCode } from "./highlight";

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
  const highlighted = useMemo(
    () => highlightCode(code, language),
    [code, language],
  );
  const safeHtml = useMemo(
    () => sanitizeHtml(highlighted.html),
    [highlighted.html],
  );

  return (
    <div className={`md-code-card${incomplete ? " is-streaming" : ""}`}>
      <div className="md-code-head">
        <div className="md-code-meta">
          <span className="md-code-lang">{highlighted.label}</span>
          {incomplete ? (
            <span className="md-code-live">печатаю…</span>
          ) : null}
        </div>
        <CopyButton
          text={code}
          label="Копировать"
          copiedLabel="Скопировано"
          className="md-code-copy"
          onCopied={onCopied}
        />
      </div>
      <pre className="md-code-pre">
        <code
          className={`hljs language-${highlighted.id}`}
          dangerouslySetInnerHTML={{ __html: safeHtml }}
        />
      </pre>
    </div>
  );
});
