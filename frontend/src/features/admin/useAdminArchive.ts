/** State and data-fetching hook for the Admin Archive Master-Detail workspace. */

import { useCallback, useEffect, useMemo, useState } from "react";
import { adminApi } from "../../api";
import { getErrorMessage } from "../../core/errors";
import { useAsyncResource } from "../../shared/hooks/useAsyncResource";
import type { ToastTone } from "../../shared/ui/ToastBar";
import type { AdminChat, AdminChatDetail, AdminUser } from "../../types/admin";
import type { ArchiveChatFilter } from "./ArchiveChatsTable";

type Options = {
  initialUserId?: string | null;
  onToast?: (message: string, ms?: number, tone?: ToastTone) => void;
};

export function useAdminArchive(
  onError: (value: string | null) => void,
  options: Options = {},
) {
  const { initialUserId = null, onToast } = options;
  const [selectedUserId, setSelectedUserId] = useState<string | null>(initialUserId);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chatQuery, setChatQuery] = useState("");
  const [chatFilter, setChatFilter] = useState<ArchiveChatFilter>("all");
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    if (initialUserId) {
      setSelectedUserId(initialUserId);
      setSelectedChatId(null);
      setChatQuery("");
    }
  }, [initialUserId]);

  const usersRes = useAsyncResource<AdminUser[]>(
    () => adminApi.users(),
    [],
    {
      errorFallback: "Не удалось загрузить пользователей",
      onError,
    },
  );

  const chatsRes = useAsyncResource<AdminChat[]>(
    () => adminApi.userChats(selectedUserId!),
    [selectedUserId],
    {
      enabled: Boolean(selectedUserId),
      errorFallback: "Не удалось загрузить чаты пользователя",
      onError,
    },
  );

  const detailRes = useAsyncResource<AdminChatDetail>(
    () => adminApi.chat(selectedChatId!),
    [selectedChatId],
    {
      enabled: Boolean(selectedChatId),
      errorFallback: "Не удалось открыть переписку",
      onError,
    },
  );

  const users = usersRes.data ?? [];
  const chats = chatsRes.data ?? [];
  const detail = detailRes.data;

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
    const byStatus =
      chatFilter === "active"
        ? chats.filter((c) => !c.deleted_at)
        : chatFilter === "archived"
          ? chats.filter((c) => Boolean(c.deleted_at))
          : chats;
    const needle = chatQuery.trim().toLowerCase();
    if (!needle) return byStatus;
    return byStatus.filter((c) => c.title.toLowerCase().includes(needle));
  }, [chats, chatFilter, chatQuery]);

  const selectUser = useCallback((userId: string) => {
    setSelectedChatId(null);
    setChatQuery("");
    setChatFilter("all");
    setSelectedUserId(userId);
  }, []);

  const restoreChat = useCallback(
    async (chatId: string) => {
      if (restoringId) return;
      setRestoringId(chatId);
      onError(null);
      try {
        const restored = await adminApi.restore(chatId);
        chatsRes.setData((rows) =>
          (rows ?? []).map((row) =>
            row.id === restored.id ? { ...row, deleted_at: restored.deleted_at } : row,
          ),
        );
        detailRes.setData((prev) =>
          prev?.id === restored.id
            ? { ...prev, deleted_at: restored.deleted_at }
            : prev,
        );
        onToast?.("Чат восстановлен", 2200, "ok");
        try {
          usersRes.setData(await adminApi.users());
        } catch {
          // Restore succeeded; ignore secondary counter refresh failure.
        }
      } catch (err) {
        onError(getErrorMessage(err, "Не удалось восстановить чат"));
      } finally {
        setRestoringId(null);
      }
    },
    [chatsRes.setData, detailRes.setData, onError, onToast, restoringId, usersRes.setData],
  );

  const backToUsers = useCallback(() => {
    setSelectedChatId(null);
    setSelectedUserId(null);
    setChatFilter("all");
    setChatQuery("");
  }, []);

  const backToChats = useCallback(() => {
    setSelectedChatId(null);
  }, []);

  return {
    users,
    chats,
    detail,
    selectedUser,
    selectedChatId,
    visibleUsers,
    visibleChats,
    query,
    setQuery,
    chatQuery,
    setChatQuery,
    chatFilter,
    setChatFilter,
    loadingUsers: usersRes.loading,
    loadingChats: chatsRes.loading,
    loadingChat: detailRes.loading,
    restoringId,
    reloadUsers: usersRes.reload,
    reloadChats: chatsRes.reload,
    reloadChat: detailRes.reload,
    selectUser,
    selectChat: setSelectedChatId,
    backToUsers,
    backToChats,
    restoreChat,
  };
}
