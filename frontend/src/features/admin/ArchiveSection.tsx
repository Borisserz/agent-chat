/** Full-width 3-level drill-down archive workspace delegating state to useAdminArchive. */

import { ArchiveChatsTable } from "./ArchiveChatsTable";
import { ArchiveTranscript } from "./ArchiveTranscript";
import { ArchiveUsersTable } from "./ArchiveUsersTable";
import { useAdminArchive } from "./useAdminArchive";

type Props = {
  onError: (value: string | null) => void;
  initialUserId?: string | null;
};

export function ArchiveSection({ onError, initialUserId = null }: Props) {
  const archive = useAdminArchive(onError, { initialUserId });

  if (archive.selectedUser && archive.selectedChatId) {
    return (
      <ArchiveTranscript
        user={archive.selectedUser}
        detail={archive.detail}
        loading={archive.loadingChat}
        error={archive.transcriptError}
        restoring={archive.restoringId === archive.detail?.id}
        onBackUsers={archive.backToUsers}
        onBackChats={archive.backToChats}
        onRestore={(chatId) => void archive.restoreChat(chatId)}
        deleting={archive.deletingId === archive.detail?.id}
        onDelete={(chat) => void archive.deleteChat(chat)}
        onRetry={archive.reloadChat}
      />
    );
  }

  if (archive.selectedUser) {
    return (
      <ArchiveChatsTable
        user={archive.selectedUser}
        chats={archive.chats}
        visibleChats={archive.visibleChats}
        chatQuery={archive.chatQuery}
        filter={archive.chatFilter}
        loading={archive.loadingChats}
        error={archive.chatsError}
        restoringId={archive.restoringId}
        onChatQueryChange={archive.setChatQuery}
        onFilterChange={archive.setChatFilter}
        onBack={archive.backToUsers}
        onRetry={archive.reloadChats}
        onSelectChat={archive.selectChat}
        onRestore={(chatId) => void archive.restoreChat(chatId)}
        deletingId={archive.deletingId}
        onDelete={(chat) => void archive.deleteChat(chat)}
      />
    );
  }

  return (
    <ArchiveUsersTable
      users={archive.visibleUsers}
      totalCount={archive.users.length}
      query={archive.query}
      loading={archive.loadingUsers}
      error={archive.usersError}
      onQueryChange={archive.setQuery}
      onSelectUser={archive.selectUser}
      onRefresh={archive.reloadUsers}
    />
  );
}
