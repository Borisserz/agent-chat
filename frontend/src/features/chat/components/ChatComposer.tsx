/** Chat composer: unlocked textarea, shortcuts (Enter/Esc/ArrowUp), ContextRing, and morphing Send/Stop button. */

import { memo, useCallback, useRef, type RefObject } from "react";
import { IconPaperclip, IconSend, IconStop, IconX } from "../../../shared/ui/icons";
import type { DocumentPublic } from "../../../types/chat";
import type { PendingAttachment } from "../hooks/useChatDocuments";
import type { ContextEstimate } from "../lib/contextEstimate";
import { normalizeClipboardImageFile } from "../lib/documents";
import { AttachmentChip } from "../../../shared/documents";
import { ContextRing } from "./ContextRing";
import { useFlipVertical } from "./useFlipVertical";

type Props = {
  busy: boolean;
  canSend: boolean;
  queuedTurn?: { draft: string; quote: string } | null;
  canQueue?: boolean;
  chat: string;
  pendingQuote?: string;
  composedLength?: number;
  chatRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  acceptExtensions: string;
  pendingAttachments: PendingAttachment[];
  showEmptyStage: boolean;
  multiline?: boolean;
  maxLength: number;
  overLimit: boolean;
  contextEstimate: ContextEstimate;
  lastUserMessage?: string;
  onChatChange: (value: string) => void;
  onClearQuote?: () => void;
  onAttachFiles: (files: FileList | File[]) => void;
  onBusyAttachBlocked?: () => void;
  onPreviewDocument: (doc: DocumentPublic) => void;
  onRetryAttachment: (localId: string) => void;
  onRemoveAttachment: (localId: string) => void;
  onSend: () => void;
  onStop?: () => void;
  onQueue?: () => void;
  onCancelQueue?: () => void;
};

function isSingleFilenameOrUrl(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return false;
  if (/^https?:\/\/\S+$/i.test(trimmed) || /^file:\/\/\S+$/i.test(trimmed)) return true;
  return /\.(png|jpe?g|webp|gif|heic|tiff?|bmp)$/i.test(trimmed) && trimmed.length <= 255;
}

type ComposerAttachmentItemProps = {
  item: PendingAttachment;
  onPreviewDocument: (doc: DocumentPublic) => void;
  onRetryAttachment: (localId: string) => void;
  onRemoveAttachment: (localId: string) => void;
};

const ComposerAttachmentItem = memo(function ComposerAttachmentItem({
  item,
  onPreviewDocument,
  onRetryAttachment,
  onRemoveAttachment,
}: ComposerAttachmentItemProps) {
  const handleRetry = useCallback(
    () => onRetryAttachment(item.localId),
    [item.localId, onRetryAttachment],
  );
  const handleRemove = useCallback(
    () => onRemoveAttachment(item.localId),
    [item.localId, onRemoveAttachment],
  );

  return (
    <AttachmentChip
      filename={item.doc?.original_filename ?? item.file.name}
      extOrName={item.doc?.ext ?? item.file.name}
      status={item.status}
      doc={item.doc}
      previewUrl={item.localPreviewUrl}
      error={item.error}
      variant="composer"
      onPreview={onPreviewDocument}
      onRetry={item.retryable !== false ? handleRetry : undefined}
      onRemove={handleRemove}
    />
  );
});

export const ChatComposer = memo(function ChatComposer({
  busy,
  canSend,
  queuedTurn = null,
  canQueue = false,
  chat,
  pendingQuote,
  composedLength,
  chatRef,
  fileInputRef,
  acceptExtensions,
  pendingAttachments,
  showEmptyStage,
  multiline = false,
  maxLength,
  overLimit,
  contextEstimate,
  lastUserMessage,
  onChatChange,
  onClearQuote,
  onAttachFiles,
  onBusyAttachBlocked,
  onPreviewDocument,
  onRetryAttachment,
  onRemoveAttachment,
  onSend,
  onStop,
  onQueue,
  onCancelQueue,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const pasteSeqRef = useRef(0);
  useFlipVertical(wrapRef, showEmptyStage, 220);

  const quoteText = pendingQuote?.trim() ?? "";
  const hasQuote = quoteText.length > 0;
  const length = composedLength ?? chat.trim().length;
  const showCount = length > Math.floor(maxLength * 0.8) || overLimit;
  const isStopMode = Boolean(busy && onStop);

  return (
    <div
      ref={wrapRef}
      className={`composer-wrap${showEmptyStage ? " is-empty-stage" : ""}`}
    >
      <div className="composer-stack">
        {pendingAttachments.length > 0 ? (
          <div className="composer-attachments" aria-label="Прикреплённые файлы">
            {pendingAttachments.map((item) => (
              <ComposerAttachmentItem
                key={item.localId}
                item={item}
                onPreviewDocument={onPreviewDocument}
                onRetryAttachment={onRetryAttachment}
                onRemoveAttachment={onRemoveAttachment}
              />
            ))}
          </div>
        ) : null}
        {showCount ? (
          <p className={`composer-limit${overLimit ? " is-over" : ""}`}>
            {overLimit
              ? `Сообщение длиннее ${maxLength} символов`
              : `${length} / ${maxLength}`}
          </p>
        ) : null}
        {queuedTurn ? (
          <div className="composer-queue" role="status" aria-live="polite">
            <div className="composer-queue-main">
              <div className="composer-queue-head">
                <span className="composer-queue-dot" aria-hidden="true" />
                <span>Отправится после ответа</span>
                {queuedTurn.quote ? (
                  <span className="composer-queue-tag">цитата</span>
                ) : null}
              </div>
              <span className="composer-queue-text" title={queuedTurn.draft}>
                {queuedTurn.draft}
              </span>
            </div>
            {onCancelQueue ? (
              <button
                type="button"
                className="composer-queue-cancel"
                onClick={onCancelQueue}
                aria-label="Отменить отправку из очереди"
              >
                Отменить
              </button>
            ) : null}
          </div>
        ) : null}
        <div className={`composer${multiline ? " is-multiline" : ""}${hasQuote ? " has-quote" : ""}`}>
          {hasQuote ? (
            <div className="composer-quote" role="note" aria-label="Прикреплённая цитата">
              <svg
                className="composer-quote-icon"
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M3.5 3.5v4.2c0 1.4 1.1 2.5 2.5 2.5h6.2m0 0-2.6-2.6m2.6 2.6-2.6 2.6"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="composer-quote-text" title={quoteText}>
                {quoteText}
              </span>
              {onClearQuote ? (
                <button
                  type="button"
                  className="composer-quote-close"
                  onClick={onClearQuote}
                  aria-label="Убрать цитату"
                  title="Убрать цитату"
                >
                  <IconX size={13} />
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="composer-row">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={acceptExtensions}
              className="composer-file-input"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onAttachFiles(e.target.files);
                }
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="composer-attach-btn"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              aria-label="Прикрепить файл или изображение"
              title={busy ? "Доступно после завершения ответа" : "Прикрепить файл или изображение"}
            >
              <IconPaperclip size={17} />
            </button>
            <textarea
              ref={chatRef}
              className="composer-input"
              rows={1}
              placeholder={
                queuedTurn
                  ? "Сообщение уже в очереди…"
                  : busy
                    ? pendingAttachments.length > 0
                      ? "Отправка с файлами доступна после ответа…"
                      : overLimit
                        ? "Сократите сообщение, чтобы поставить в очередь…"
                        : canQueue
                          ? "Enter — отправить после ответа…"
                          : "Следующий вопрос — Enter поставит в очередь…"
                    : hasQuote
                      ? "Спросите о цитате…"
                      : pendingAttachments.length > 0
                        ? "Спросите про файл или отправьте…"
                        : "Напишите сообщение…"
              }
              aria-label="Сообщение"
              value={chat}
              onChange={(e) => onChatChange(e.target.value)}
              onPaste={(e) => {
                if (busy) {
                  const hasClipboardImage = Array.from(e.clipboardData?.items ?? []).some(
                    (item) => item.kind === "file" && item.type.startsWith("image/"),
                  ) || Array.from(e.clipboardData?.files ?? []).some(
                    (file) => file.type.startsWith("image/"),
                  );
                  if (hasClipboardImage) {
                    e.preventDefault();
                    onBusyAttachBlocked?.();
                  }
                  return;
                }
                const now = new Date();
                const files: File[] = [];
                const items = e.clipboardData?.items;
                if (items && items.length > 0) {
                  for (const item of Array.from(items)) {
                    if (item.kind === "file" && item.type.startsWith("image/")) {
                      const file = item.getAsFile();
                      if (file) {
                        pasteSeqRef.current += 1;
                        files.push(normalizeClipboardImageFile(file, now, pasteSeqRef.current));
                      }
                    }
                  }
                }
                if (files.length === 0 && e.clipboardData?.files?.length) {
                  for (const file of Array.from(e.clipboardData.files)) {
                    if (file.type.startsWith("image/")) {
                      pasteSeqRef.current += 1;
                      files.push(normalizeClipboardImageFile(file, now, pasteSeqRef.current));
                    }
                  }
                }
                if (files.length === 0) return;
                const plainText = e.clipboardData?.getData("text/plain") ?? "";
                if (plainText.trim() !== "" && !isSingleFilenameOrUrl(plainText)) return;
                e.preventDefault();
                onAttachFiles(files);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (document.querySelector('[data-thread-find-bar="open"]')) return;
                  if (busy && onStop) {
                    e.preventDefault();
                    onStop();
                    return;
                  }
                  if (!busy && hasQuote && onClearQuote) {
                    e.preventDefault();
                    onClearQuote();
                    return;
                  }
                }
                if (
                  e.key === "ArrowUp" &&
                  chat === "" &&
                  lastUserMessage &&
                  !e.shiftKey &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.altKey
                ) {
                  e.preventDefault();
                  onChatChange(lastUserMessage);
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (canSend) onSend();
                  else if (busy && canQueue && onQueue) onQueue();
                }
              }}
            />
            <div className="composer-actions">
              <ContextRing estimate={contextEstimate} />
              {isStopMode && canQueue && onQueue ? (
                <button
                  type="button"
                  className="composer-queue-btn"
                  onClick={onQueue}
                  aria-label="Отправить после ответа"
                  title="Отправить после ответа (Enter)"
                >
                  <IconSend size={13} aria-hidden="true" />
                  <span className="composer-queue-btn-label">В очередь</span>
                </button>
              ) : null}
              <div className={`composer-send-wrap${isStopMode ? " is-generating" : ""}`}>
                {isStopMode ? (
                  <svg
                    className="composer-stop-ring"
                    viewBox="0 0 40 40"
                    aria-hidden="true"
                  >
                    <circle cx="20" cy="20" r="18.5" className="composer-stop-track" />
                    <circle cx="20" cy="20" r="18.5" className="composer-stop-arc" />
                  </svg>
                ) : null}
                <button
                  className={`send${isStopMode ? " is-stop" : ""}`}
                  type="button"
                  disabled={isStopMode ? false : !canSend}
                  onClick={isStopMode ? onStop : onSend}
                  aria-label={isStopMode ? "Остановить генерацию" : "Отправить"}
                  title={isStopMode ? "Остановить (Esc)" : "Отправить (Enter)"}
                >
                  <span className="send-glyph send-glyph-send" aria-hidden="true">
                    <IconSend size={16} />
                  </span>
                  <span className="send-glyph send-glyph-stop" aria-hidden="true">
                    <IconStop size={14} />
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
