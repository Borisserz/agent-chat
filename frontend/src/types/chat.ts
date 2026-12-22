/** Chat domain types and API contracts (mirrors backend/app/schemas/chat.py). */

export type ChatMessagePublic = {
  id: string;
  role: "user" | "bot";
  text: string;
};

export type ChatMsg = ChatMessagePublic & {
  pending?: boolean;
  streaming?: boolean;
  error?: string;
  createdAt?: number;
};

export type ChatSearchHit = {
  chat_id: string;
  title: string;
  message_id: string;
  role: string;
  text: string;
  snippet: string;
  created_at: string;
};

export type ChatSendRequest = {
  message: string;
  chat_id: string;
};

export type ChatUpdateRequest = {
  title?: string;
  pinned?: boolean;
  folder_id?: string | null;
};

export type ChatPublic = {
  id: string;
  title: string;
  pinned: boolean;
  folder_id: string | null;
  created_at: string;
  updated_at: string;
};

export type FolderPublic = {
  id: string;
  name: string;
  created_at: string;
};

export type ChatDetail = ChatPublic & {
  messages: ChatMessagePublic[];
  generating: boolean;
};

export type HistoryItem = {
  id: string;
  title: string;
  savedAt: number;
  pinned?: boolean;
  folderId?: string | null;
};

export type HistoryFolder = {
  id: string;
  name: string;
  createdAt: number;
};
