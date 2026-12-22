/** Level 3 archive view: full-width chat transcript with breadcrumbs, metadata, copy-all, restore. */

import { useMemo } from "react";
import { MarkdownRenderer } from "../../shared/markdown";
import { Badge } from "../../shared/ui/Badge";
import { Button } from "../../shared/ui/Button";
import { CopyButton } from "../../shared/ui/CopyButton";
import { SkeletonRows } from "../../shared/ui/Skeleton";
import type { AdminChatDetail, AdminUser } from "../../types/admin";
import { AdminEmptyState } from "./AdminPrimitives";

type Props = {
  user: AdminUser;
  detail: AdminChatDetail | null;
  loading: boolean;
  error: string | null;
  restoring: boolean;
  onBackUsers: () => void;
  onBackChats: () => void;
  onRestore: (chatId: string) => void;
  onRetry: () => void;
};

export function ArchiveTranscript({
  user,
  detail,
  loading,
  error,
  restoring,
  onBackUsers,
  onBackChats,
  onRestore,
  onRetry,
}: Props) {
  const fullTranscript = useMemo(() => {
    if (!detail) return "";
    return detail.messages
      .map((m) => `${m.role === "user" ? user.name : "Ассистент"}:\n${m.text}`)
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
          {detail?.deleted_at ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => onRestore(detail.id)}
              disabled={restoring}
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
        ) : detail.messages.length === 0 ? (
          <AdminEmptyState message="Сообщений в этом чате нет" />
        ) : (
          <div className="admin-transcript-col">
            {detail.messages.map((message) => (
              <article
                key={message.id}
                className={`admin-transcript-msg is-${message.role}`}
              >
                <header className="admin-transcript-msg-head">
                  <span className="admin-transcript-role">
                    {message.role === "user" ? user.name : "Ассистент"}
                  </span>
                  <CopyButton
                    text={message.text}
                    compact
                    title="Копировать сообщение"
                  />
                </header>
                {message.role === "user" ? (
                  <p className="admin-transcript-user-text">{message.text}</p>
                ) : (
                  <MarkdownRenderer text={message.text} />
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
