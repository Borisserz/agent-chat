/** Minimal chat types and API contracts. */

export type ChatMsg = {
  id: string;
  role: "user" | "bot";
  text: string;
  pending?: boolean;
  streaming?: boolean;
  error?: string;
  createdAt?: number;
};

export type HealthSnapshot = {
  ok: boolean;
  db?: string;
  graph?: string;
  checkpointer?: string;
  model?: string;
};

export type ChatSearchHit = {
  chat_id: string;
  title: string;
  message_id: string;
  role: string;
  text: string;
  snippet?: string;
  created_at: string;
};

export type ChatHistoryTurn = {
  role: "user" | "assistant";
  content: string;
};

export type ChatSendRequest = {
  message: string;
  history: ChatHistoryTurn[];
  chat_id: string;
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
  messages: Array<{
    id: string;
    role: "user" | "bot";
    text: string;
  }>;
  generating?: boolean;
};

export type ChatSendResponse = {
  reply?: string;
  content?: string;
  message?: string;
};

export function uid(prefix = "m"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
