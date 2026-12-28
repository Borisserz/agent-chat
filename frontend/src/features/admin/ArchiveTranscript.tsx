/** Level 3 archive view: full-width chat transcript with breadcrumbs, artifacts, metadata, copy-all, restore. */

import { useEffect, useMemo, useState } from "react";
import {
  AttachmentChip,
  DocumentPreviewDialog,
  formatFilesCountRu,
} from "../../shared/documents";
import { MarkdownRenderer } from "../../shared/markdown";
import { useToast } from "../../shared/providers/ToastProvider";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { CopyButton } from "../../shared/ui/CopyButton";
import { IconPaperclip } from "../../shared/ui/icons";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminChatDetail, AdminUser } from "../../types/admin";
import type { DocumentPublic } from "../../types/chat";
import { AdminEmptyState } from "./AdminPrimitives";

type Props = {
  user: AdminUser;
  detail: AdminChatDetail | null;
  loading: boolean;
  error: string | null;
  restoring: boolean;
  deleting: boolean;
  onBackUsers: () => void;
  onBackChats: () => void;
  onRestore: (chatId: string) => void;
  onDelete: (chat: AdminChatDetail) => void;
  onRetry: () => void;
};

function archivedDocChipProps(status: DocumentPublic["status"]): {
  status: "ready" | "error";
  error?: string;
} {
  if (status === "ready") return { status: "ready" };
  if (status === "failed") return { status: "error", error: "Ошибка обработки" };
  return { status: "error", error: "Не обработан" };
}

export function ArchiveTranscript({
  user,
  detail,
  loading,
  error,
  restoring,
  deleting,
  onBackUsers,
  onBackChats,
  onRestore,
  onDelete,
  onRetry,
}: Props) {
  const showToast = useToast();
  const [previewDoc, setPreviewDoc] = useState<DocumentPublic | null>(null);
  const chatDocuments = detail?.documents ?? [];

  useEffect(() => {
    setPreviewDoc(null);
  }, [detail?.id]);

  const fullTranscript = useMemo(() => {
    if (!detail) return "";
    return detail.messages
      .map((m) => {
        const filesLine =
          m.role === "user" && m.attachments?.length
            ? `[Файлы: ${m.attachments
                .map((d) => (d.deleted_at ? `${d.original_filename} (удалён)` : d.original_filename))
                .join(", ")}]`
            : "";
        const body = [filesLine, m.text].filter(Boolean).join("\n");
        return `${m.role === "user" ? user.name : "Ассистент"}:\n${body}`;
      })
      .join("\n\n---\n\n");
  }, [detail, user.name]);

  return (
    <div className="admin-drill">
      <div className="admin-transcript-bar">
        <div className="admin-transcript-meta">
          <nav className="admin-crumb" aria-label="Навигация">
            <button type="button" className="admin-crumb-btn" onClick={onBackUsers}>
              Пользователи
            </button>
            <span className="admin-crumb-sep" aria-hidden="true">/</span>
            <button type="button" className="admin-crumb-btn" onClick={onBackChats}>
              {user.name}
            </button>
            <span className="admin-crumb-sep" aria-hidden="true">/</span>
            <span className="admin-crumb-cur" title={detail?.title || ""}>
              {detail?.title || "Переписка"}
            </span>
          </nav>
          {detail ? (
            <span className="admin-count-pill">{detail.messages.length} сообщ.</span>
          ) : null}
          {detail && chatDocuments.length > 0 ? (
            <span className="admin-count-pill">{formatFilesCountRu(chatDocuments.length)}</span>
          ) : null}
          {detail?.generating ? (
            <Badge tone="accent" dot>
              Генерируется…
            </Badge>
          ) : null}
          {detail?.deleted_at ? <Badge tone="danger">Архив</Badge> : null}
        </div>

        <div className="admin-chat-actions">
          {detail && detail.messages.length > 0 ? (
            <CopyButton
              text={fullTranscript}
              label="Копировать всё"
              copiedLabel="Скопировано"
            />
          ) : null}
          {detail ? (
            <Button
              variant="danger"
              size="sm"
              onClick={() => onDelete(detail)}
              disabled={restoring || deleting}
            >
              {deleting ? "Удаляю…" : "Удалить"}
            </Button>
          ) : null}
          {detail?.deleted_at ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => onRestore(detail.id)}
              disabled={restoring || deleting}
            >
              {restoring ? "Восстанавливаю…" : "Восстановить"}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="admin-transcript-scroll">
        {loading ? (
          <div className="admin-skeleton-pad">
            <SkeletonRows count={4} />
          </div>
        ) : error || !detail ? (
          <AdminEmptyState
            message={error || "Чат недоступен"}
            isError
            onRetry={onRetry}
          />
        ) : detail.messages.length === 0 && chatDocuments.length === 0 ? (
          <AdminEmptyState message="Сообщений в этом чате нет" />
        ) : (
          <div className="admin-transcript-col">
            {chatDocuments.length > 0 ? (
              <section className="admin-transcript-files" aria-label="Файлы чата">
                <div className="admin-transcript-files-head">
                  <span className="admin-transcript-files-label">
                    <IconPaperclip size={13} />
                    <span>Файлы чата</span>
                  </span>
                  <span className="admin-count-pill">
                    {formatFilesCountRu(chatDocuments.length)}
                  </span>
                </div>
                <div className="admin-transcript-files-list">
                  {chatDocuments.map((doc) => {
                    const chip = archivedDocChipProps(doc.status);
                    return (
                      <AttachmentChip
                        key={doc.id}
                        filename={doc.original_filename}
                        extOrName={doc.ext || doc.original_filename}
                        status={chip.status}
                        error={chip.error}
                        doc={doc}
                        variant="message"
                        onPreview={doc.status === "ready" ? setPreviewDoc : undefined}
                      />
                    );
                  })}
                </div>
              </section>
            ) : null}

            {detail.messages.map((message) => (
              <article
                key={message.id}
                className={`admin-transcript-msg is-${message.role}`}
              >
                <header className="admin-transcript-msg-head">
                  <span className="admin-transcript-role">
                    {message.role === "user" ? user.name : "Ассистент"}
                  </span>
                  {message.text.trim() ? (
                    <CopyButton
                      text={message.text}
                      compact
                      title="Копировать сообщение"
                    />
                  ) : null}
                </header>
                {message.role === "user" ? (
                  <>
                    {message.attachments && message.attachments.length > 0 ? (
                      <div className="admin-transcript-attachments">
                        {message.attachments.map((doc) => {
                          const chip = archivedDocChipProps(doc.status);
                          return (
                            <AttachmentChip
                              key={doc.id}
                              filename={doc.original_filename}
                              extOrName={doc.ext || doc.original_filename}
                              status={chip.status}
                              error={chip.error}
                              doc={doc}
                              variant="message"
                              onPreview={doc.status === "ready" ? setPreviewDoc : undefined}
                            />
                          );
                        })}
                      </div>
                    ) : null}
                    {message.text.trim() ? (
                      <p className="admin-transcript-user-text">{message.text}</p>
                    ) : null}
                  </>
                ) : (
                  <MarkdownRenderer text={message.text} />
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      <DocumentPreviewDialog
        doc={previewDoc}
        onClose={() => setPreviewDoc(null)}
        showToast={showToast}
      />
    </div>
  );
}
