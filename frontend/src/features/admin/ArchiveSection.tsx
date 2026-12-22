/** 3-level drill-down archive orchestrator delegating state to useAdminArchive. */

import { ArchiveChatsTable } from "./ArchiveChatsTable";
import { ArchiveTranscript } from "./ArchiveTranscript";
import { ArchiveUsersTable } from "./ArchiveUsersTable";
import { useAdminArchive } from "./useAdminArchive";

type Props = {
  onError: (value: string | null) => void;
};

export function ArchiveSection({ onError }: Props) {
  const archive = useAdminArchive(onError);

  if (archive.selectedUser && archive.selectedChatId) {
    return (
      <ArchiveTranscript
        user={archive.selectedUser}
        detail={archive.detail}
        loading={archive.loadingChat}
        restoring={archive.restoringId === archive.detail?.id}
        onBackUsers={archive.backToUsers}
        onBackChats={archive.backToChats}
        onRestore={(chatId) => void archive.restoreChat(chatId)}
      />
    );
  }

  if (archive.selectedUser) {
    return (
      <ArchiveChatsTable
        user={archive.selectedUser}
        chats={archive.chats}
        visibleChats={archive.visibleChats}
        filter={archive.chatFilter}
        loading={archive.loadingChats}
        restoringId={archive.restoringId}
        onFilterChange={archive.setChatFilter}
        onBack={archive.backToUsers}
        onSelectChat={archive.selectChat}
        onRestore={(chatId) => void archive.restoreChat(chatId)}
      />
    );
  }

  return (
    <ArchiveUsersTable
      users={archive.visibleUsers}
      totalCount={archive.users.length}
      query={archive.query}
      loading={archive.loadingUsers}
      onQueryChange={archive.setQuery}
      onSelectUser={archive.selectUser}
    />
  );
}
