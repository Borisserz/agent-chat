/** Slide-over drawer listing all persistent documents active in the current chat context. */

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { documentApi } from "../../../api";
import { useModalDialog } from "../../../shared/hooks/useModalDialog";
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
  isImageDocument,
  summarizeDocumentContext,
} from "../lib/documents";

type Props = {
  open: boolean;
  documents: DocumentPublic[];
  maxContextTokens: number;
  maxVisionImages?: number;
  disabled?: boolean;
  onClose: () => void;
  onPreview: (doc: DocumentPublic) => void;
  onDelete: (doc: DocumentPublic) => Promise<boolean>;
  onAddFiles: () => void;
};

function DrawerThumb({ src, formatLabel }: { src: string; formatLabel: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return <span className="doc-chip-ext">{formatLabel}</span>;
  }

  return (
    <img
      className="docs-drawer-thumb"
      src={src}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export function ChatDocumentsDrawer({
  open,
  documents,
  maxContextTokens,
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
  disabled = false,
  onClose,
  onPreview,
  onDelete,
  onAddFiles,
}: Props) {
  const { mounted, state } = usePresence(open, 120);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const { titleId, dialogRef } = useModalDialog({
    open,
    onClose,
    initialFocusRef: closeBtnRef,
  });

  const { activeVisionIds, fillPct, meterTone, isTruncated } = useMemo(
    () => summarizeDocumentContext(documents, maxContextTokens, maxVisionImages),
    [documents, maxContextTokens, maxVisionImages],
  );
  const clampedPct = Math.max(0, Math.min(100, fillPct));

  if (!mounted || typeof document === "undefined") return null;

  const drawer = (
    <div className="docs-drawer-root" data-state={state}>
      <div
        className="docs-drawer-scrim"
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        ref={dialogRef}
        className="docs-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-state={state}
      >
        <header className="docs-drawer-head">
          <div className="docs-drawer-head-copy">
            <h2 id={titleId} className="docs-drawer-title">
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
              style={{ transform: `scaleX(${clampedPct / 100})` }}
            />
          </div>
          <p className="docs-drawer-meter-note">
            Окно контекста общее с историей диалога и резервом ответа
          </p>
        </div>

        <div className="docs-drawer-list">
          {documents.map((doc) => {
            const isImage = isImageDocument(doc);
            const formatLabel = formatDocFormatLabel(doc.ext || doc.original_filename);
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
                    <DrawerThumb
                      src={documentApi.previewUrl(doc.id, "thumb")}
                      formatLabel={formatLabel}
                    />
                  ) : (
                    <span className="doc-chip-ext">{formatLabel}</span>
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
                    disabled={disabled}
                    onClick={() => void onDelete(doc)}
                    title={disabled ? "Доступно после завершения ответа" : "Удалить из чата"}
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
            disabled={disabled}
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

  return createPortal(drawer, document.body);
}
