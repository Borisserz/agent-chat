/** 3-level drill-down archive orchestrator delegating views to focused components. */

import { useEffect, useMemo, useState } from "react";
import { adminApi } from "../../api/endpoints";
import type { AdminChat, AdminChatDetail, AdminUser } from "../../domain/chatTypes";
import { errorText } from "./adminFormat";
import { ArchiveChatsTable, type ArchiveChatFilter } from "./ArchiveChatsTable";
import { ArchiveTranscript } from "./ArchiveTranscript";
import { ArchiveUsersTable } from "./ArchiveUsersTable";

type Props = {
  onError: (value: string | null) => void;
};

export function ArchiveSection({ onError }: Props) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [chats, setChats] = useState<AdminChat[]>([]);
  const [detail, setDetail] = useState<AdminChatDetail | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chatFilter, setChatFilter] = useState<ArchiveChatFilter>("all");
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingChats, setLoadingChats] = useState(false);
  const [loadingChat, setLoadingChat] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingUsers(true);
    onError(null);
    void adminApi
      .users()
      .then((rows) => {
        if (!cancelled) setUsers(rows);
      })
      .catch((err) => {
        if (!cancelled) onError(errorText(err, "Не удалось загрузить пользователей"));
      })
      .finally(() => {
        if (!cancelled) setLoadingUsers(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError]);

  useEffect(() => {
    if (!selectedUserId) {
      setChats([]);
      setDetail(null);
      setSelectedChatId(null);
      setLoadingChats(false);
      return;
    }
    let cancelled = false;
    setLoadingChats(true);
    setDetail(null);
    setSelectedChatId(null);
    void adminApi
      .userChats(selectedUserId)
      .then((rows) => {
        if (!cancelled) setChats(rows);
      })
      .catch((err) => {
        if (cancelled) return;
        setChats([]);
        onError(errorText(err, "Не удалось загрузить чаты пользователя"));
      })
      .finally(() => {
        if (!cancelled) setLoadingChats(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedUserId, onError]);

  useEffect(() => {
    if (!selectedChatId) {
      setDetail(null);
      setLoadingChat(false);
      return;
    }
    let cancelled = false;
    setLoadingChat(true);
    void adminApi
      .chat(selectedChatId)
      .then((next) => {
        if (!cancelled) setDetail(next);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetail(null);
        onError(errorText(err, "Не удалось открыть переписку"));
      })
      .finally(() => {
        if (!cancelled) setLoadingChat(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedChatId, onError]);

  const selectedUser = useMemo(
    () => users.find((user) => user.id === selectedUserId) ?? null,
    [users, selectedUserId],
  );

  const visibleUsers = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return users;
    return users.filter((user) =>
      `${user.name} ${user.email} ${user.role}`.toLowerCase().includes(needle),
    );
  }, [users, query]);

  const visibleChats = useMemo(() => {
    if (chatFilter === "active") return chats.filter((c) => !c.deleted_at);
    if (chatFilter === "archived") return chats.filter((c) => Boolean(c.deleted_at));
    return chats;
  }, [chats, chatFilter]);

  async function restoreChat(chatId: string) {
    if (restoringId) return;
    setRestoringId(chatId);
    onError(null);
    try {
      const restored = await adminApi.restore(chatId);
      setChats((rows) =>
        rows.map((row) =>
          row.id === restored.id ? { ...row, deleted_at: restored.deleted_at } : row,
        ),
      );
      setDetail((prev) =>
        prev?.id === restored.id
          ? { ...prev, deleted_at: restored.deleted_at }
          : prev,
      );
      try {
        setUsers(await adminApi.users());
      } catch {
        // Restore succeeded; ignore secondary counter refresh failure.
      }
    } catch (err) {
      onError(errorText(err, "Не удалось восстановить чат"));
    } finally {
      setRestoringId(null);
    }
  }

  if (selectedUser && selectedChatId) {
    return (
      <ArchiveTranscript
        user={selectedUser}
        detail={detail}
        loading={loadingChat}
        restoring={restoringId === detail?.id}
        onBackUsers={() => {
          setSelectedChatId(null);
          setSelectedUserId(null);
        }}
        onBackChats={() => setSelectedChatId(null)}
        onRestore={(chatId) => void restoreChat(chatId)}
      />
    );
  }

  if (selectedUser) {
    return (
      <ArchiveChatsTable
        user={selectedUser}
        chats={chats}
        visibleChats={visibleChats}
        filter={chatFilter}
        loading={loadingChats}
        restoringId={restoringId}
        onFilterChange={setChatFilter}
        onBack={() => {
          setSelectedUserId(null);
          setChatFilter("all");
        }}
        onSelectChat={setSelectedChatId}
        onRestore={(chatId) => void restoreChat(chatId)}
      />
    );
  }

  return (
    <ArchiveUsersTable
      users={visibleUsers}
      totalCount={users.length}
      query={query}
      loading={loadingUsers}
      onQueryChange={setQuery}
      onSelectUser={setSelectedUserId}
    />
  );
}
