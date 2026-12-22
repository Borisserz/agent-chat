/** Level 3 archive view: full-width chat transcript with Markdown and copy buttons. */

import { CopyButton } from "../../shared/ui/CopyButton";
import type { AdminChatDetail, AdminUser } from "../../types/admin";
import { MarkdownRenderer } from "../../shared/markdown";

type Props = {
  user: AdminUser;
  detail: AdminChatDetail | null;
  loading: boolean;
  restoring: boolean;
  onBackUsers: () => void;
  onBackChats: () => void;
  onRestore: (chatId: string) => void;
};

export function ArchiveTranscript({
  user,
  detail,
  loading,
  restoring,
  onBackUsers,
  onBackChats,
  onRestore,
}: Props) {
  return (
    <div className="admin-drill">
      <div className="admin-transcript-bar">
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

        <div className="admin-chat-actions">
          {detail?.deleted_at ? (
            <>
              <span className="admin-deleted-badge">Архив</span>
              <button
                type="button"
                className="admin-primary-btn"
                onClick={() => onRestore(detail.id)}
                disabled={restoring}
              >
                {restoring ? "Восстанавливаю…" : "Восстановить"}
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="admin-transcript-scroll">
        {loading ? (
          <p className="admin-empty">Загружаю переписку…</p>
        ) : !detail ? (
          <p className="admin-empty">Чат недоступен</p>
        ) : detail.messages.length === 0 ? (
          <p className="admin-empty">Сообщений в этом чате нет</p>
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
                {message.role === "bot" ? (
                  <MarkdownRenderer text={message.text} />
                ) : (
                  <p className="admin-transcript-user-text">{message.text}</p>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
