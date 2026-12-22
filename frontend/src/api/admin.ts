/** Admin API client (mirrors backend/app/api/routers/admin.py). */

import type {
  AdminChat,
  AdminChatDetail,
  AdminModel,
  AdminModelTest,
  AdminSettings,
  AdminUsage,
  AdminUser,
} from "../domain/admin";
import { apiJson } from "./client";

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
