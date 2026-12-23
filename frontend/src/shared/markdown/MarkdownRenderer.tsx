/** Modular Markdown renderer with syntax-highlighted CodeBlock cards and streaming stability. */

import { memo, useMemo } from "react";
import { sanitizeDocumentHtml, sanitizeHtml } from "../../core/sanitize";
import { CodeBlock } from "./CodeBlock";
import { parseMarkdownBlocks } from "./parser";

const MdHtmlBlock = memo(function MdHtmlBlock({
  html,
  allowDocumentImages,
}: {
  html: string;
  allowDocumentImages: boolean;
}) {
  const safeHtml = useMemo(
    () => (allowDocumentImages ? sanitizeDocumentHtml(html) : sanitizeHtml(html)),
    [html, allowDocumentImages],
  );
  return (
    <div
      className="msg-md-block"
      dangerouslySetInnerHTML={{ __html: safeHtml }}
    />
  );
});

type Props = {
  text: string;
  streaming?: boolean;
  allowDocumentImages?: boolean;
  className?: string;
  onCopied?: () => void;
};

export const MarkdownRenderer = memo(function MarkdownRenderer({
  text,
  streaming = false,
  allowDocumentImages = false,
  className = "",
  onCopied,
}: Props) {
  const blocks = useMemo(
    () => parseMarkdownBlocks(text || "", { streaming, allowDocumentImages }),
    [text, streaming, allowDocumentImages],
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
          <MdHtmlBlock
            key={block.key}
            html={block.html}
            allowDocumentImages={allowDocumentImages}
          />
        ),
      )}
    </div>
  );
});
