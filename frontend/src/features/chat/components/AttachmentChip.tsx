/** Compact minimalist attachment chip for staged composer files and message bubbles. */

import { memo } from "react";
import { formatBytes, formatNumber } from "../../../core/format";
import { IconRotateCcw, IconX } from "../../../shared/ui/icons";
import type { DocumentPublic } from "../../../types/chat";
import {
  estimateDocTokens,
  formatDocFormatLabel,
  pluralPagesRu,
} from "../lib/documents";

type Props = {
  filename: string;
  extOrName: string;
  sizeBytes: number;
  status: "uploading" | "ready" | "error";
  doc?: DocumentPublic;
  error?: string;
  variant?: "composer" | "message";
  onPreview?: (doc: DocumentPublic) => void;
  onRetry?: () => void;
  onRemove?: () => void;
};

export const AttachmentChip = memo(function AttachmentChip({
  filename,
  extOrName,
  sizeBytes,
  status,
  doc,
  error,
  variant = "composer",
  onPreview,
  onRetry,
  onRemove,
}: Props) {
  const formatLabel = formatDocFormatLabel(extOrName);
  const warnings = doc?.warnings ?? [];
  const hasWarnings = status === "ready" && warnings.length > 0;
  const warningTitle = hasWarnings
    ? warnings.map((w) => w.message).join("\n")
    : undefined;

  let metaText = formatBytes(sizeBytes);
  if (status === "uploading") {
    metaText = "Обработка…";
  } else if (status === "error") {
    metaText = error || "Ошибка загрузки";
  } else if (doc) {
    const parts: string[] = [formatBytes(doc.size_bytes)];
    if (doc.page_count && doc.page_count > 0) {
      parts.push(pluralPagesRu(doc.page_count));
    }
    const tokens = estimateDocTokens(doc);
    if (tokens > 0) {
      parts.push(`~${formatNumber(tokens)} ток.`);
    }
    metaText = parts.join(" · ");
  }

  const canPreview = status === "ready" && Boolean(doc && onPreview);

  const innerContent = (
    <>
      <span className="doc-chip-ext">{formatLabel}</span>
      <span className="doc-chip-copy">
        <span className="doc-chip-name" title={filename}>
          {filename}
        </span>
        <span
          className={`doc-chip-meta${status === "error" ? " is-error" : ""}`}
          title={status === "error" ? error : metaText}
        >
          {metaText}
        </span>
      </span>
      {status === "uploading" ? (
        <span className="doc-spinner" aria-label="Загрузка" />
      ) : null}
      {hasWarnings ? (
        <span
          className="doc-chip-warn-dot"
          role="img"
          aria-label={warningTitle}
          title={warningTitle}
        />
      ) : null}
    </>
  );

  return (
    <div
      className={`doc-chip is-${variant} is-${status}${canPreview ? " is-clickable" : ""}`}
    >
      {canPreview && doc ? (
        <button
          type="button"
          className="doc-chip-main"
          onClick={() => onPreview?.(doc)}
          title={warningTitle ? `${filename}\n${warningTitle}` : `Открыть «${filename}»`}
        >
          {innerContent}
        </button>
      ) : (
        <div className="doc-chip-main">{innerContent}</div>
      )}

      {status === "error" && onRetry ? (
        <button
          type="button"
          className="doc-chip-action"
          onClick={onRetry}
          title="Повторить загрузку"
          aria-label={`Повторить загрузку ${filename}`}
        >
          <IconRotateCcw size={13} />
        </button>
      ) : null}

      {onRemove ? (
        <button
          type="button"
          className="doc-chip-action"
          onClick={onRemove}
          title="Удалить"
          aria-label={`Удалить ${filename}`}
        >
          <IconX size={13} />
        </button>
      ) : null}
    </div>
  );
});
