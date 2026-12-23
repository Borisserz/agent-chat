/** Slide-over drawer listing all persistent documents active in the current chat context. */

import { useEffect, useRef } from "react";
import { documentApi } from "../../../api";
import { formatBytes, formatNumber } from "../../../core/format";
import { usePresence } from "../../../shared/hooks/usePresence";
import {
  IconAlertTriangle,
  IconDownload,
  IconPlus,
  IconTrash,
  IconX,
} from "../../../shared/ui/icons";
import type { DocumentPublic } from "../../../types/chat";
import {
  estimateDocTokens,
  formatDocFormatLabel,
  pluralPagesRu,
  sumDocumentTokens,
} from "../lib/documents";

type Props = {
  open: boolean;
  documents: DocumentPublic[];
  maxContextTokens: number;
  onClose: () => void;
  onPreview: (doc: DocumentPublic) => void;
  onDelete: (doc: DocumentPublic) => Promise<boolean>;
  onAddFiles: () => void;
};

export function ChatDocumentsDrawer({
  open,
  documents,
  maxContextTokens,
  onClose,
  onPreview,
  onDelete,
  onAddFiles,
}: Props) {
  const { mounted, state } = usePresence(open, 160);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Let topmost modals (ConfirmModal / DocumentPreviewDialog) handle Escape first.
      if (
        document.querySelector(".confirm-modal") ||
        document.querySelector(".doc-preview-dialog")
      ) {
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!mounted) return null;

  const totalTokens = sumDocumentTokens(documents, maxContextTokens);
  const rawTotalTokens = sumDocumentTokens(documents);
  const fillPct = Math.min(100, Math.round((totalTokens / Math.max(1, maxContextTokens)) * 100));
  const meterTone = fillPct >= 90 ? "high" : fillPct >= 70 ? "mid" : "calm";
  const isTruncated = rawTotalTokens > maxContextTokens;

  return (
    <div className="docs-drawer-root" data-state={state}>
      <div
        className="docs-drawer-scrim"
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        className="docs-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Документы чата"
        data-state={state}
      >
        <header className="docs-drawer-head">
          <div className="docs-drawer-head-copy">
            <h2 className="docs-drawer-title">
              Документы
              <span className="docs-drawer-count">{documents.length}</span>
            </h2>
            <p className="docs-drawer-sub">
              ~{formatNumber(totalTokens)} / {formatNumber(maxContextTokens)} токенов в контексте
              {isTruncated ? " (лимит)" : ""}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="ui-dialog-close"
            onClick={onClose}
            aria-label="Закрыть панель документов"
            title="Закрыть (Esc)"
          >
            <IconX size={16} />
          </button>
        </header>

        <div className="docs-drawer-meter" aria-hidden="true">
          <div
            className={`docs-drawer-meter-fill is-${meterTone}`}
            style={{ width: `${fillPct}%` }}
          />
        </div>

        <div className="docs-drawer-list">
          {documents.map((doc) => {
            const parts: string[] = [formatBytes(doc.size_bytes)];
            if (doc.page_count && doc.page_count > 0) {
              parts.push(pluralPagesRu(doc.page_count));
            }
            if (doc.image_count > 0) {
              parts.push(`${doc.image_count} рис.`);
            }
            const tokens = estimateDocTokens(doc);
            if (tokens > 0) {
              parts.push(`~${formatNumber(tokens)} ток.`);
            }
            const turnLabel =
              doc.message_seq != null
                ? `Сообщение #${doc.message_seq + 1}`
                : "Готов к отправке";
            const hasWarnings = doc.warnings.length > 0;
            const warnText = hasWarnings
              ? doc.warnings.map((w) => w.message).join("\n")
              : undefined;

            return (
              <div key={doc.id} className="docs-drawer-item">
                <button
                  type="button"
                  className="docs-drawer-item-main"
                  onClick={() => onPreview(doc)}
                >
                  <span className="doc-chip-ext">
                    {formatDocFormatLabel(doc.ext || doc.original_filename)}
                  </span>
                  <span className="docs-drawer-item-copy">
                    <span className="docs-drawer-item-name" title={doc.original_filename}>
                      {doc.original_filename}
                    </span>
                    <span className="docs-drawer-item-meta">{parts.join(" · ")}</span>
                    <span className="docs-drawer-item-turn">
                      <span>{turnLabel}</span>
                      {hasWarnings ? (
                        <span
                          className="docs-drawer-warn-badge"
                          title={warnText}
                        >
                          <IconAlertTriangle size={11} />
                          <span>Предупреждение</span>
                        </span>
                      ) : null}
                    </span>
                  </span>
                </button>
                <div className="docs-drawer-item-actions">
                  <a
                    className="docs-drawer-icon-btn"
                    href={documentApi.downloadUrl(doc.id)}
                    download={doc.original_filename}
                    title="Скачать"
                    aria-label={`Скачать ${doc.original_filename}`}
                  >
                    <IconDownload size={14} />
                  </a>
                  <button
                    type="button"
                    className="docs-drawer-icon-btn is-danger"
                    onClick={() => void onDelete(doc)}
                    title="Удалить из чата"
                    aria-label={`Удалить ${doc.original_filename}`}
                  >
                    <IconTrash size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <footer className="docs-drawer-foot">
          <button
            type="button"
            className="ui-btn ui-btn--secondary ui-btn--md ui-btn-full"
            onClick={() => {
              onClose();
              onAddFiles();
            }}
          >
            <IconPlus size={15} />
            <span>Добавить документ</span>
          </button>
        </footer>
      </aside>
    </div>
  );
}
