/** Slide-over drawer listing all persistent documents active in the current chat context. */

import { useEffect, useRef } from "react";
import { documentApi } from "../../../api";
import { usePresence } from "../../../shared/hooks/usePresence";
import {
  IconDownload,
  IconPlus,
  IconTrash,
  IconX,
} from "../../../shared/ui/icons";
import type { DocumentPublic } from "../../../types/chat";
import {
  DEFAULT_VISION_MAX_IMAGES_PER_TURN,
  formatDocFormatLabel,
  getActiveVisionImageIds,
  isImageDocument,
  sumDocumentTokens,
} from "../lib/documents";

type Props = {
  open: boolean;
  documents: DocumentPublic[];
  maxContextTokens: number;
  maxVisionImages?: number;
  onClose: () => void;
  onPreview: (doc: DocumentPublic) => void;
  onDelete: (doc: DocumentPublic) => Promise<boolean>;
  onAddFiles: () => void;
};

export function ChatDocumentsDrawer({
  open,
  documents,
  maxContextTokens,
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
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

  const totalTokens = sumDocumentTokens(documents, maxContextTokens, maxVisionImages);
  const rawTotalTokens = sumDocumentTokens(documents, undefined, maxVisionImages);
  const activeVisionIds = getActiveVisionImageIds(documents, maxVisionImages);
  const fillPct =
    totalTokens === 0
      ? 0
      : Math.min(100, Math.max(1, Math.round((totalTokens / Math.max(1, maxContextTokens)) * 100)));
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
        aria-label="Файлы чата"
        data-state={state}
      >
        <header className="docs-drawer-head">
          <div className="docs-drawer-head-copy">
            <h2 className="docs-drawer-title">
              Файлы
              <span className="docs-drawer-count">{documents.length}</span>
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="ui-dialog-close"
            onClick={onClose}
            aria-label="Закрыть панель файлов"
            title="Закрыть (Esc)"
          >
            <IconX size={16} />
          </button>
        </header>

        <div className="docs-drawer-meter-section">
          <div className="docs-drawer-meter-head">
            <span>Заполнение контекста</span>
            <span className={`docs-drawer-meter-pct is-${meterTone}`}>
              {fillPct}% из 100%{isTruncated ? " · лимит" : ""}
            </span>
          </div>
          <div
            className="docs-drawer-meter"
            role="progressbar"
            aria-label="Заполнение контекста файлов"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={fillPct}
          >
            <div
              className={`docs-drawer-meter-fill is-${meterTone}`}
              style={{ width: `${fillPct}%` }}
            />
          </div>
        </div>

        <div className="docs-drawer-list">
          {documents.map((doc) => {
            const isImage = isImageDocument(doc);
            const outsideVisionWindow =
              isImage &&
              doc.status !== "parsing" &&
              doc.status !== "failed" &&
              !activeVisionIds.has(doc.id);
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
                  {isImage ? (
                    <img
                      className="docs-drawer-thumb"
                      src={documentApi.previewUrl(doc.id, "thumb")}
                      alt=""
                      loading="lazy"
                    />
                  ) : (
                    <span className="doc-chip-ext">
                      {formatDocFormatLabel(doc.ext || doc.original_filename)}
                    </span>
                  )}
                  <span className="docs-drawer-item-copy">
                    <span className="docs-drawer-item-name" title={doc.original_filename}>
                      {doc.original_filename}
                    </span>
                    <span className="docs-drawer-item-turn">
                      <span>{turnLabel}</span>
                      {outsideVisionWindow ? (
                        <span
                          className="docs-drawer-item-muted-tag"
                          title={`Модель видит последние ${maxVisionImages} изображения в чате. Удалите лишние, чтобы вернуть это в контекст.`}
                        >
                          вне окна
                        </span>
                      ) : null}
                      {hasWarnings ? (
                        <span
                          className="doc-chip-warn-dot"
                          role="img"
                          aria-label={warnText}
                          title={warnText}
                        />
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
            <span>Добавить файл</span>
          </button>
        </footer>
      </aside>
    </div>
  );
}
