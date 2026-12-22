/** Backward-compatible Markdown re-exports backed by features/markdown. */

import {
  MarkdownRenderer,
  escapeHtml,
  parseMarkdownBlocks,
  stabilizeStreamingMd,
  unwrapAnswerTicks,
} from "../markdown";

export {
  escapeHtml,
  parseMarkdownBlocks,
  stabilizeStreamingMd,
  unwrapAnswerTicks,
};

export function MsgMarkdown({
  text,
  streaming = false,
  className = "",
  onCopied,
}: {
  text: string;
  streaming?: boolean;
  className?: string;
  onCopied?: () => void;
}) {
  return (
    <MarkdownRenderer
      text={text}
      streaming={streaming}
      className={className}
      onCopied={onCopied}
    />
  );
}
