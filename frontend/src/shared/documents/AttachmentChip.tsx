/** Compact minimalist attachment chip for staged composer files, messages, and admin archive. */

import { memo, useEffect, useState } from "react";
import { documentApi } from "../../api";
import type { DocumentPublic } from "../../types/chat";
import { IconRotateCcw, IconX } from "../ui/icons";
import { formatDocFormatLabel, isImageDocument } from "./helpers";

type Props = {
  filename: string;
  extOrName: string;
  status: "uploading" | "ready" | "error";
  doc?: DocumentPublic;
  previewUrl?: string;
  error?: string;
  variant?: "composer" | "message";
  onPreview?: (doc: DocumentPublic) => void;
  onRetry?: () => void;
  onRemove?: () => void;
};

export const AttachmentChip = memo(function AttachmentChip({
  filename,
  extOrName,
  status,
  doc,
  previewUrl,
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
  const thumbSrc =
    previewUrl ||
    (status === "ready" && doc && isImageDocument(doc)
      ? documentApi.previewUrl(doc.id, "thumb")
      : null);
  const [thumbFailed, setThumbFailed] = useState(false);

  useEffect(() => {
    setThumbFailed(false);
  }, [thumbSrc]);

  const deletedAt = doc?.deleted_at ?? null;
  const deletedTitle = deletedAt
    ? `Удалён ${new Date(deletedAt).toLocaleString("ru-RU")}`
    : undefined;

  const statusText =
    status === "uploading"
      ? "Загрузка…"
      : status === "error"
        ? error || "Ошибка загрузки"
        : deletedAt
          ? "Удалён"
          : null;

  const canPreview = status === "ready" && Boolean(doc && onPreview);

  const innerContent = (
    <>
      {thumbSrc && !thumbFailed ? (
        <img
          className="doc-chip-thumb"
          src={thumbSrc}
          alt=""
          loading="lazy"
          onError={() => setThumbFailed(true)}
        />
      ) : (
        <span className="doc-chip-ext">{formatLabel}</span>
      )}
      <span className="doc-chip-copy">
        <span className="doc-chip-name" title={filename}>
          {filename}
        </span>
        {statusText ? (
          <span
            className={`doc-chip-meta${status === "error" ? " is-error" : deletedAt ? " is-deleted" : ""}`}
            title={status === "error" ? statusText : deletedTitle}
          >
            {statusText}
          </span>
        ) : null}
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
      className={`doc-chip is-${variant} is-${status}${canPreview ? " is-clickable" : ""}${deletedAt ? " is-deleted" : ""}`}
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
