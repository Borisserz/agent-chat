/** Catalog of backend API endpoints used by the minimal frontend. */

import type {
  AdminChat,
  AdminChatDetail,
  AdminModel,
  AdminModelTest,
  AdminSettings,
  AdminUsage,
  AdminUser,
  ChatDetail,
  ChatPublic,
  ChatSearchHit,
  ChatSendRequest,
  FolderPublic,
  HealthSnapshot,
  PublicConfig,
} from "../domain/chatTypes";
import type { AuthResponse, AuthUser } from "../features/auth/authTypes";
import { apiFetch, apiJson, apiStream } from "./client";

export const authApi = {
  me: () => apiJson<AuthUser>("/api/auth/me"),
  signin: (payload: { email: string; password: string }) =>
    apiJson<AuthResponse>("/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  signup: (payload: { name: string; email: string; password: string }) =>
    apiJson<AuthResponse>("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  signout: () =>
    apiJson<{ ok: boolean }>("/api/auth/signout", {
      method: "POST",
    }),
};

export const systemApi = {
  health: () => apiJson<HealthSnapshot>("/api/health"),
  config: () => apiJson<PublicConfig>("/api/config"),
};

export const chatApi = {
  list: () => apiJson<ChatPublic[]>("/api/chats"),
  search: (query: string) =>
    apiJson<ChatSearchHit[]>(`/api/chats/search?q=${encodeURIComponent(query)}`),
  create: (title?: string) =>
    apiJson<ChatPublic>("/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(title ? { title } : {}),
    }),
  get: (chatId: string) => apiJson<ChatDetail>(`/api/chats/${chatId}`),
  update: (
    chatId: string,
    payload: { title?: string; pinned?: boolean; folder_id?: string | null },
  ) =>
    apiJson<ChatPublic>(`/api/chats/${chatId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  remove: (chatId: string) =>
    apiJson<null>(`/api/chats/${chatId}`, {
      method: "DELETE",
    }),
  send: (payload: ChatSendRequest, signal?: AbortSignal) =>
    apiStream("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    }),
  stream: (chatId: string, signal?: AbortSignal) =>
    apiFetch(`/api/chats/${chatId}/stream`, { signal }),
  stop: (chatId: string) =>
    apiJson<{ ok: boolean; stopped: boolean }>(`/api/chats/${chatId}/stop`, {
      method: "POST",
    }),
};

export type AdminProbePayload = {
  model_path?: string;
  model_name?: string;
  model_api_key?: string;
};

export const adminApi = {
  users: () => apiJson<AdminUser[]>("/api/admin/users"),
  userChats: (userId: string) =>
    apiJson<AdminChat[]>(`/api/admin/users/${userId}/chats`),
  chat: (chatId: string) => apiJson<AdminChatDetail>(`/api/admin/chats/${chatId}`),
  restore: (chatId: string) =>
    apiJson<AdminChat>(`/api/admin/chats/${chatId}/restore`, { method: "POST" }),
  usage: () => apiJson<AdminUsage>("/api/admin/usage"),
  settings: () => apiJson<AdminSettings>("/api/admin/settings"),
  saveSettings: (payload: {
    model_path?: string;
    model_name?: string;
    model_api_key?: string;
    clear_api_key?: boolean;
    signup_enabled?: boolean;
    deleted_chat_retention_days?: number;
  }) =>
    apiJson<AdminSettings>("/api/admin/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  models: (payload: AdminProbePayload = {}) =>
    apiJson<AdminModel[]>("/api/admin/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  testModel: (payload: AdminProbePayload = {}) =>
    apiJson<AdminModelTest>("/api/admin/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
};

export const folderApi = {
  list: () => apiJson<FolderPublic[]>("/api/folders"),
  create: (name: string) =>
    apiJson<FolderPublic>("/api/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  update: (folderId: string, name: string) =>
    apiJson<FolderPublic>(`/api/folders/${folderId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  remove: (folderId: string) =>
    apiJson<null>(`/api/folders/${folderId}`, {
      method: "DELETE",
    }),
};
