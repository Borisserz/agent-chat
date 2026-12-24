/** Modular Markdown renderer with syntax-highlighted CodeBlock cards and streaming stability. */

import { memo, useMemo } from "react";
import { sanitizeDocumentHtml, sanitizeHtml } from "../../core/sanitize";
import { CodeBlock } from "./CodeBlock";
import { parseMarkdownBlocks } from "./parser";
import { TableBlock } from "./TableBlock";

const MdHtmlBlock = memo(function MdHtmlBlock({
  html,
  allowDocumentImages,
  documentId,
}: {
  html: string;
  allowDocumentImages: boolean;
  documentId?: string;
}) {
  const safeHtml = useMemo(
    () => (allowDocumentImages ? sanitizeDocumentHtml(html, documentId) : sanitizeHtml(html)),
    [html, allowDocumentImages, documentId],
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
  documentId?: string;
  className?: string;
  onCopied?: () => void;
};

export const MarkdownRenderer = memo(function MarkdownRenderer({
  text,
  streaming = false,
  allowDocumentImages = false,
  documentId,
  className = "",
  onCopied,
}: Props) {
  const blocks = useMemo(
    () => parseMarkdownBlocks(text || "", { streaming, allowDocumentImages, documentId }),
    [text, streaming, allowDocumentImages, documentId],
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
        ) : block.table ? (
          <div key={block.key} className="msg-md-block">
            <TableBlock
              table={block.table}
              streaming={streaming}
              allowDocumentImages={allowDocumentImages}
              documentId={documentId}
            />
          </div>
        ) : (
          <MdHtmlBlock
            key={block.key}
            html={block.html}
            allowDocumentImages={allowDocumentImages}
            documentId={documentId}
          />
        ),
      )}
    </div>
  );
});
