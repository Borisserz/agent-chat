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

export type PublicConfig = {
  message_max_length: number;
  search_query_max_length: number;
  chat_title_max_length: number;
  folder_name_max_length: number;
  signup_enabled: boolean;
  generation_poll_interval_ms: number;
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

export type ChatSendRequest = {
  message: string;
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

export type AdminUser = {
  id: string;
  email: string;
  name: string;
  role: string;
  is_active: boolean;
  created_at: string;
  chat_count: number;
  deleted_chat_count: number;
};

export type AdminChat = ChatPublic & {
  user_id: string;
  deleted_at: string | null;
};

export type AdminChatDetail = AdminChat & {
  messages: Array<{
    id: string;
    role: "user" | "bot";
    text: string;
  }>;
  generating?: boolean;
};

export type AdminSettings = {
  model_path: string;
  model_name: string;
  model_api_key_masked: string;
  has_api_key: boolean;
  signup_enabled: boolean;
  deleted_chat_retention_days: number;
};

export type AdminModel = {
  id: string;
  owned_by: string;
};

export type AdminModelTest = {
  ok: boolean;
  model: string;
  latency_ms: number;
  reply: string;
  total_tokens: number;
};

export type AdminUsageUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  archived_tokens: number;
  live_tokens: number;
};

export type AdminUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  archived_tokens: number;
  live_tokens: number;
  estimated_tokens: number;
  provider_tokens: number;
  users: AdminUsageUser[];
};

export function uid(prefix = "m"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
