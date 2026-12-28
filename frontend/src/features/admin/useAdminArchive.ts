/** State and data-fetching hook for the Admin Archive Master-Detail workspace. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminApi } from "../../api";
import { notifyChatRemoved } from "../../core/chatEvents";
import { getErrorMessage } from "../../core/errors";
import { useAsyncResource } from "../../shared/hooks/useAsyncResource";
import { useToast } from "../../shared/providers/ToastProvider";
import { useConfirm } from "../../shared/ui/ConfirmModal";
import type { AdminChat, AdminChatDetail, AdminUser } from "../../types/admin";
import type { ArchiveChatFilter } from "./ArchiveChatsTable";

type Options = {
  initialUserId?: string | null;
};

export function useAdminArchive(
  onError: (value: string | null) => void,
  options: Options = {},
) {
  const { initialUserId = null } = options;
  const showToast = useToast();
  const confirm = useConfirm();
  const [selectedUserId, setSelectedUserId] = useState<string | null>(initialUserId);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chatQuery, setChatQuery] = useState("");
  const [chatFilter, setChatFilter] = useState<ArchiveChatFilter>("all");
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialUserId) {
      setSelectedUserId(initialUserId);
      setSelectedChatId(null);
      setChatQuery("");
      setChatsError(null);
      setTranscriptError(null);
    }
  }, [initialUserId]);

  const usersRes = useAsyncResource<AdminUser[]>(
    (signal) => adminApi.users(signal),
    [],
    {
      errorFallback: "Не удалось загрузить пользователей",
      onError: setUsersError,
    },
  );

  const users = usersRes.data ?? [];

  const selectedUser = useMemo(
    () => users.find((user) => user.id === selectedUserId) ?? null,
    [users, selectedUserId],
  );

  const chatsRes = useAsyncResource<AdminChat[]>(
    (signal) => adminApi.userChats(selectedUser!.id, signal),
    [selectedUser?.id],
    {
      enabled: Boolean(selectedUser),
      errorFallback: "Не удалось загрузить чаты пользователя",
      onError: setChatsError,
    },
  );

  const detailRes = useAsyncResource<AdminChatDetail>(
    (signal) => adminApi.chat(selectedChatId!, signal),
    [selectedChatId],
    {
      enabled: Boolean(selectedUser && selectedChatId),
      errorFallback: "Не удалось открыть переписку",
      onError: setTranscriptError,
    },
  );

  const chats = chatsRes.data ?? [];
  const detail = detailRes.data;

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
    setChatsError(null);
    setTranscriptError(null);
    setSelectedUserId(userId);
  }, []);

  const restoreChat = useCallback(
    async (chatId: string) => {
      if (restoringId || deletingId) return;
      setRestoringId(chatId);
      onError(null);
      try {
        const restored = await adminApi.restore(chatId);
        if (!mountedRef.current) return;
        chatsRes.setData((rows) =>
          (rows ?? []).map((row) =>
            row.id === restored.id ? { ...row, ...restored } : row,
          ),
        );
        detailRes.setData((prev) =>
          prev?.id === restored.id ? { ...prev, ...restored } : prev,
        );
        showToast("Чат восстановлен", "ok", 2200);
        try {
          const nextUsers = await adminApi.users();
          if (mountedRef.current) {
            usersRes.setData(nextUsers);
          }
        } catch {
          // Restore succeeded; ignore secondary counter refresh failure.
        }
      } catch (err) {
        if (mountedRef.current) {
          onError(getErrorMessage(err, "Не удалось восстановить чат"));
        }
      } finally {
        if (mountedRef.current) {
          setRestoringId(null);
        }
      }
    },
    [
      chatsRes.setData,
      deletingId,
      detailRes.setData,
      onError,
      restoringId,
      showToast,
      usersRes.setData,
    ],
  );

  const deleteChat = useCallback(
    async (chat: Pick<AdminChat, "id" | "title">) => {
      if (deletingId || restoringId) return;
      const ok = await confirm({
        title: "Удалить чат навсегда?",
        eyebrow: "Администрирование",
        message: `«${chat.title}» будет удалён вместе с сообщениями и файлами. Восстановить его будет нельзя.`,
        confirmLabel: "Удалить",
        danger: true,
      });
      if (!ok || !mountedRef.current) return;
      setDeletingId(chat.id);
      onError(null);
      try {
        await adminApi.deleteChat(chat.id);
        notifyChatRemoved(chat.id);
        if (!mountedRef.current) return;
        chatsRes.setData((rows) => (rows ?? []).filter((row) => row.id !== chat.id));
        setSelectedChatId((current) => (current === chat.id ? null : current));
        showToast("Чат удалён", "ok", 2200);
        try {
          const nextUsers = await adminApi.users();
          if (mountedRef.current) {
            usersRes.setData(nextUsers);
          }
        } catch {
          // Delete succeeded; ignore secondary counter refresh failure.
        }
      } catch (err) {
        if (mountedRef.current) {
          onError(getErrorMessage(err, "Не удалось удалить чат"));
        }
      } finally {
        if (mountedRef.current) {
          setDeletingId(null);
        }
      }
    },
    [chatsRes.setData, confirm, deletingId, onError, restoringId, showToast, usersRes.setData],
  );

  const backToUsers = useCallback(() => {
    setSelectedChatId(null);
    setSelectedUserId(null);
    setChatFilter("all");
    setChatQuery("");
    setChatsError(null);
    setTranscriptError(null);
    onError(null);
  }, [onError]);

  const backToChats = useCallback(() => {
    setSelectedChatId(null);
    setTranscriptError(null);
    onError(null);
  }, [onError]);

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
    usersError,
    chatsError,
    transcriptError,
    restoringId,
    deletingId,
    reloadUsers: usersRes.reload,
    reloadChats: chatsRes.reload,
    reloadChat: detailRes.reload,
    selectUser,
    selectChat: setSelectedChatId,
    backToUsers,
    backToChats,
    restoreChat,
    deleteChat,
  };
}
