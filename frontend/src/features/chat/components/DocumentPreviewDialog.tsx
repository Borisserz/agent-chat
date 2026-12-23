/** Safe click-to-inspect modal for parsed documents with embedded /api/documents/ images. */

import { useCallback, useEffect, useState } from "react";
import { documentApi } from "../../../api";
import { getErrorMessage, isAbortError } from "../../../core/errors";
import { formatBytes, formatNumber } from "../../../core/format";
import { MarkdownRenderer } from "../../../shared/markdown";
import type { ShowToast } from "../../../shared/providers/ToastProvider";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { DialogShell } from "../../../shared/ui/DialogShell";
import {
  IconAlertTriangle,
  IconDownload,
  IconRotateCcw,
  IconTrash,
} from "../../../shared/ui/icons";
import { Skeleton } from "../../../shared/ui/Skeleton";
import type { DocumentDetail, DocumentPublic } from "../../../types/chat";
import {
  estimateDocTokens,
  formatDocFormatLabel,
  pluralPagesRu,
} from "../lib/documents";

type Props = {
  doc: DocumentPublic | null;
  onClose: () => void;
  onDelete: (doc: DocumentPublic) => Promise<boolean>;
  showToast: ShowToast;
};

export function DocumentPreviewDialog({ doc, onClose, onDelete, showToast }: Props) {
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!doc) {
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setDetail(null);

    void documentApi
      .get(doc.id, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setDetail(res);
        }
      })
      .catch((err) => {
        if (!isAbortError(err) && !controller.signal.aborted) {
          setError(getErrorMessage(err, "Не удалось загрузить содержимое документа"));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [doc?.id, reloadNonce]);

  const handleDelete = useCallback(async () => {
    if (!doc) return;
    const removed = await onDelete(doc);
    if (removed) onClose();
  }, [doc, onClose, onDelete]);

  const shown = detail ?? doc;
  const formatLabel = shown ? formatDocFormatLabel(shown.ext || shown.original_filename) : "";

  const metaParts: string[] = [];
  if (shown) {
    metaParts.push(formatBytes(shown.size_bytes));
    if (shown.page_count && shown.page_count > 0) {
      metaParts.push(pluralPagesRu(shown.page_count));
    }
    if (shown.image_count > 0) {
      metaParts.push(`${shown.image_count} рис.`);
    }
    const tokens = estimateDocTokens(shown);
    if (tokens > 0) {
      metaParts.push(`~${formatNumber(tokens)} ток.`);
    }
  }

  return (
    <DialogShell
      open={Boolean(doc)}
      onClose={onClose}
      eyebrow={formatLabel || "Документ"}
      title={shown?.original_filename ?? "Документ"}
      subtitle={metaParts.length > 0 ? metaParts.join(" · ") : undefined}
      size="lg"
      className="doc-preview-dialog"
      bodyClassName="doc-preview-body"
    >
      {shown ? (
        <>
          <div className="doc-preview-actions">
            {detail?.parsed_markdown ? (
              <CopyButton
                text={detail.parsed_markdown}
                label="Копировать текст"
                copiedLabel="Скопировано"
                onCopied={() => showToast("Текст документа скопирован", "ok", 2000)}
              />
            ) : null}
            <a
              className="ui-btn ui-btn--secondary ui-btn--sm doc-preview-download"
              href={documentApi.downloadUrl(shown.id)}
              download={shown.original_filename}
            >
              <IconDownload size={14} />
              <span>Скачать</span>
            </a>
            <button
              type="button"
              className="ui-btn ui-btn--ghost ui-btn--sm doc-preview-delete"
              onClick={() => void handleDelete()}
            >
              <IconTrash size={14} />
              <span>Удалить из чата</span>
            </button>
          </div>

          {shown.warnings.length > 0 ? (
            <div className="doc-preview-warnings" role="alert">
              <IconAlertTriangle size={15} className="doc-preview-warn-ico" />
              <div className="doc-preview-warn-list">
                {shown.warnings.map((warning, idx) => (
                  <p key={`${warning.code}-${idx}`} className="doc-preview-warn-item">
                    {warning.message}
                  </p>
                ))}
              </div>
            </div>
          ) : null}

          {loading ? (
            <div className="doc-preview-skeleton" aria-busy="true" aria-label="Загрузка документа">
              <Skeleton width="64%" height={18} />
              <Skeleton width="100%" height={13} />
              <Skeleton width="94%" height={13} />
              <Skeleton width="88%" height={13} />
              <Skeleton width="72%" height={13} />
              <Skeleton width="100%" height={140} radius={10} />
            </div>
          ) : error ? (
            <div className="doc-preview-error">
              <p className="err">{error}</p>
              <button
                type="button"
                className="msg-retry-btn"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <IconRotateCcw size={13} />
                <span>Повторить</span>
              </button>
            </div>
          ) : detail ? (
            detail.parsed_markdown.trim() ? (
              <div className="doc-preview-markdown">
                <MarkdownRenderer
                  text={detail.parsed_markdown}
                  allowDocumentImages
                  onCopied={() => showToast("Код скопирован", "ok", 1800)}
                />
              </div>
            ) : (
              <p className="doc-preview-empty">В документе нет извлечённого текста.</p>
            )
          ) : null}
        </>
      ) : null}
    </DialogShell>
  );
}
