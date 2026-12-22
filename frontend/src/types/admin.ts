/** Admin domain types and API contracts (mirrors backend/app/schemas/admin.py). */

import type { ChatMessagePublic, ChatPublic } from "./chat";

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
  messages: ChatMessagePublic[];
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

export type AdminSettingsUpdate = {
  model_path?: string;
  model_name?: string;
  model_api_key?: string;
  clear_api_key?: boolean;
  signup_enabled?: boolean;
  deleted_chat_retention_days?: number;
};

export type AdminModel = {
  id: string;
  owned_by: string;
};

export type AdminModelProbe = {
  model_path?: string;
  model_name?: string;
  model_api_key?: string;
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
