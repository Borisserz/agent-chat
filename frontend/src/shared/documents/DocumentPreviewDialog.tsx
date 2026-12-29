/** Safe click-to-inspect modal for parsed documents and images (supports read-only mode). */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../../styles/document-preview.css";
import { documentApi } from "../../api";
import { getErrorMessage, isAbortError } from "../../core/errors";
import type { DocumentDetail, DocumentPublic } from "../../types/chat";
import { MarkdownRenderer } from "../markdown";
import type { ShowToast } from "../providers/ToastProvider";
import { Badge } from "../ui/Badge";
import { CopyButton } from "../ui/CopyButton";
import { DialogShell } from "../ui/DialogShell";
import {
  IconAlertTriangle,
  IconDownload,
  IconRotateCcw,
  IconTrash,
} from "../ui/icons";
import { Skeleton } from "../ui/Skeleton";
import {
  formatDocFormatLabel,
  isImageDocument,
  isSpreadsheetDocument,
  parseMarkdownFrontmatter,
  resolveDocumentPreviewMode,
} from "./helpers";

type Props = {
  doc: DocumentPublic | null;
  onClose: () => void;
  onDelete?: (doc: DocumentPublic) => Promise<boolean>;
  showToast?: ShowToast;
};

export function DocumentPreviewDialog({ doc, onClose, onDelete, showToast }: Props) {
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [imgStatus, setImgStatus] = useState<"loading" | "loaded" | "error">("loading");
  const lastDocRef = useRef<DocumentPublic | null>(null);
  const lastDetailRef = useRef<DocumentDetail | null>(null);
  const docIdRef = useRef<string | null>(doc?.id ?? null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  if (doc) {
    lastDocRef.current = doc;
  }
  docIdRef.current = doc?.id ?? null;

  const docIsImage = doc ? isImageDocument(doc) : false;

  useEffect(() => {
    if (!doc || !docIsImage) return;
    const img = imgRef.current;
    if (img && img.complete) {
      setImgStatus(img.naturalWidth > 0 ? "loaded" : "error");
      return;
    }
    setImgStatus("loading");
  }, [doc?.id, docIsImage, reloadNonce]);

  useEffect(() => {
    if (!doc || docIsImage) {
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
          lastDetailRef.current = res;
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
  }, [doc?.id, docIsImage, reloadNonce]);

  const handleDelete = useCallback(async () => {
    if (!doc || !onDelete || deleting) return;
    const targetId = doc.id;
    setDeleting(true);
    try {
      const removed = await onDelete(doc);
      if (removed && docIdRef.current === targetId) onClose();
    } finally {
      setDeleting(false);
    }
  }, [deleting, doc, onClose, onDelete]);

  const activeDoc = doc ?? lastDocRef.current;
  const activeIsImage = activeDoc ? isImageDocument(activeDoc) : false;
  const currentDetail =
    detail?.id === doc?.id
      ? detail
      : !doc && lastDetailRef.current?.id === activeDoc?.id
        ? lastDetailRef.current
        : null;
  const isLoading = loading || Boolean(doc && !docIsImage && !error && !currentDetail);

  const shown = activeIsImage ? activeDoc : (currentDetail ?? activeDoc);
  const isImage = shown ? isImageDocument(shown) : false;
  const isSpreadsheet = shown ? isSpreadsheetDocument(shown) : false;
  const isWide = isImage || isSpreadsheet;
  const formatLabel = shown ? formatDocFormatLabel(shown.ext || shown.original_filename) : "";
  const previewMode = shown
    ? resolveDocumentPreviewMode(shown.ext || shown.original_filename)
    : "document";
  const markdownDoc = useMemo(() => {
    if (isImage || !currentDetail || previewMode !== "markdown") return null;
    return parseMarkdownFrontmatter(currentDetail.parsed_markdown);
  }, [currentDetail, isImage, previewMode]);

  const isDeletedUnreadable = Boolean(
    shown?.deleted_at && (isImage ? imgStatus === "error" : Boolean(error)),
  );
  const copyText = !isImage ? currentDetail?.parsed_markdown || null : null;
  const hasCopy = Boolean(copyText);
  const hasDownload = Boolean(shown && !isDeletedUnreadable);
  const hasDelete = Boolean(shown && onDelete && !shown.deleted_at);

  const headerActions =
    shown && (hasCopy || hasDownload || hasDelete) ? (
      <>
        {copyText ? (
          <CopyButton
            text={copyText}
            label="Копировать"
            copiedLabel="Скопировано"
            revealLabel
            className="doc-preview-head-btn"
            title="Копировать текст"
            onCopied={() => showToast?.("Текст документа скопирован", "ok", 2000)}
          />
        ) : null}
        {hasDownload ? (
          <a
            className="doc-preview-head-btn is-reveal"
            href={documentApi.downloadUrl(shown.id)}
            download={shown.original_filename}
            title={
              shown.deleted_at
                ? "Скачать из архива (доступно до плановой очистки)"
                : undefined
            }
            aria-label={`Скачать ${shown.original_filename}`}
          >
            <IconDownload size={14} />
            <span className="btn-reveal-track">
              <span className="btn-reveal-inner">Скачать</span>
            </span>
          </a>
        ) : null}
        {onDelete && !shown.deleted_at ? (
          <button
            type="button"
            className="doc-preview-head-btn is-reveal is-danger"
            disabled={deleting}
            onClick={() => void handleDelete()}
            aria-label={`Удалить ${shown.original_filename}`}
          >
            <IconTrash size={14} />
            <span className="btn-reveal-track">
              <span className="btn-reveal-inner">Удалить</span>
            </span>
          </button>
        ) : null}
        <span className="doc-preview-head-sep" aria-hidden="true" />
      </>
    ) : undefined;

  return (
    <DialogShell
      open={Boolean(doc)}
      onClose={onClose}
      initialFocusRef={closeButtonRef}
      closeButtonRef={closeButtonRef}
      eyebrow={formatLabel || (isImage ? "IMG" : "Документ")}
      title={shown?.original_filename ?? "Файл"}
      titleBadge={shown?.deleted_at ? <Badge tone="danger">Удалён</Badge> : undefined}
      headerActions={headerActions}
      size="lg"
      className={`doc-preview-dialog${isSpreadsheet ? " is-spreadsheet" : ""}`}
      bodyClassName="doc-preview-body"
    >
      {shown ? (
        <div className={`doc-preview-column${isWide ? " is-wide" : ""}`}>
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

          {isImage ? (
            <div className="doc-image-lightbox">
              {imgStatus === "loading" ? (
                <div className="doc-preview-skeleton" aria-busy="true" aria-label="Загрузка изображения">
                  <Skeleton width="100%" height={280} radius={10} />
                </div>
              ) : null}
              {imgStatus === "error" ? (
                <div className="doc-preview-error">
                  <p className="err">Не удалось загрузить изображение</p>
                  <button
                    type="button"
                    className="msg-retry-btn"
                    onClick={() => setReloadNonce((n) => n + 1)}
                  >
                    <IconRotateCcw size={13} />
                    <span>Повторить</span>
                  </button>
                </div>
              ) : (
                <img
                  ref={imgRef}
                  key={`${shown.id}-${reloadNonce}`}
                  className="doc-image-lightbox-img"
                  src={documentApi.previewUrl(shown.id, "full")}
                  alt={shown.original_filename}
                  hidden={imgStatus !== "loaded"}
                  onLoad={() => setImgStatus("loaded")}
                  onError={() => setImgStatus("error")}
                />
              )}
            </div>
          ) : (
            <div className="doc-preview-sheet">
              {isLoading ? (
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
              ) : currentDetail ? (
                currentDetail.parsed_markdown.trim() ? (
                  previewMode === "plain" ? (
                    <pre className="doc-preview-plain">{currentDetail.parsed_markdown}</pre>
                  ) : previewMode === "markdown" && markdownDoc ? (
                    <div className="doc-preview-markdown">
                      {markdownDoc.entries.length > 0 ? (
                        <dl className="doc-frontmatter">
                          {markdownDoc.entries.map((entry, idx) => (
                            <div key={`${entry.key}-${idx}`} className="doc-frontmatter-row">
                              <dt className="doc-frontmatter-key">{entry.key}</dt>
                              <dd className="doc-frontmatter-val">{entry.value}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : null}
                      {markdownDoc.body.trim() ? (
                        <MarkdownRenderer
                          text={markdownDoc.body}
                          allowDocumentImages
                          documentId={currentDetail.id}
                          className="doc-preview-prose"
                          onCopied={() => showToast?.("Код скопирован", "ok", 1800)}
                        />
                      ) : null}
                    </div>
                  ) : (
                    <div className="doc-preview-markdown">
                      <MarkdownRenderer
                        text={currentDetail.parsed_markdown}
                        allowDocumentImages
                        documentId={currentDetail.id}
                        className="doc-preview-prose"
                        onCopied={() => showToast?.("Код скопирован", "ok", 1800)}
                      />
                    </div>
                  )
                ) : (
                  <p className="doc-preview-empty">В документе нет извлечённого текста.</p>
                )
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </DialogShell>
  );
}
