/** Modular Markdown renderer with syntax-highlighted CodeBlock cards and streaming stability. */

import { memo, useMemo } from "react";
import { sanitizeHtml } from "../../lib/sanitizeHtml";
import { CodeBlock } from "./CodeBlock";
import { parseMarkdownBlocks } from "./parser";

const MdHtmlBlock = memo(function MdHtmlBlock({ html }: { html: string }) {
  return (
    <div
      className="msg-md-block"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }}
    />
  );
});

type Props = {
  text: string;
  streaming?: boolean;
  className?: string;
  query?: string;
  onCopied?: () => void;
};

export const MarkdownRenderer = memo(function MarkdownRenderer({
  text,
  streaming = false,
  className = "",
  query = "",
  onCopied,
}: Props) {
  const blocks = useMemo(
    () => parseMarkdownBlocks(text || "", { streaming, query }),
    [text, streaming, query],
  );

  return (
    <div
      className={`msg-body msg-md${streaming ? " is-streaming" : ""}${className ? ` ${className}` : ""}`}
    >
      {blocks.map((block) =>
        block.kind === "code" ? (
          <div key={block.key} className="msg-md-block msg-md-code-wrap">
            <CodeBlock
              code={block.code}
              language={block.language}
              incomplete={block.incomplete}
              onCopied={onCopied}
            />
          </div>
        ) : (
          <MdHtmlBlock key={block.key} html={block.html} />
        ),
      )}
    </div>
  );
});
