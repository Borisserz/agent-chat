/** Single source of truth for chat/folder mappers, IDs, and pure history helpers. */

import type {
  ChatMessagePublic,
  ChatMsg,
  ChatPublic,
  FolderPublic,
  HistoryFolder,
  HistoryItem,
} from "../../../types/chat";

export function uid(prefix = "m"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function toChatMsgs(messages: ChatMessagePublic[]): ChatMsg[] {
  return messages.map((m) =>
    m.attachments && m.attachments.length > 0
      ? { id: m.id, role: m.role, text: m.text, attachments: m.attachments }
      : { id: m.id, role: m.role, text: m.text },
  );
}

export function withGeneratingState(messages: ChatMsg[], generating: boolean): ChatMsg[] {
  if (!generating) return messages;
  const last = messages[messages.length - 1];
  if (last?.role === "bot") {
    return messages.map((m, i) =>
      i === messages.length - 1 ? { ...m, pending: !m.text.trim(), streaming: true } : m,
    );
  }
  return [
    ...messages,
    { id: uid("b"), role: "bot", text: "", pending: true, streaming: true, createdAt: Date.now() },
  ];
}

export function toHistoryItem(chat: ChatPublic): HistoryItem {
  return {
    id: chat.id,
    title: chat.title,
    savedAt: Date.parse(chat.updated_at) || Date.now(),
    pinned: chat.pinned,
    folderId: chat.folder_id ?? null,
  };
}

export function toHistoryFolder(folder: FolderPublic): HistoryFolder {
  return {
    id: folder.id,
    name: folder.name,
    createdAt: Date.parse(folder.created_at) || Date.now(),
  };
}

export function sortFolders(folders: HistoryFolder[]): HistoryFolder[] {
  return [...folders].sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

export function historyInFolder(items: HistoryItem[], folderId: string): HistoryItem[] {
  return items.filter((h) => h.folderId === folderId);
}

export function deriveChatTitle(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (!oneLine) return "Новый чат";
  if (oneLine.length <= 48) return oneLine;
  return `${oneLine.slice(0, 47).trimEnd()}…`;
}
