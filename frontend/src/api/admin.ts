/** Admin API client (mirrors backend/app/api/routers/admin.py). */

import type {
  AdminChat,
  AdminChatDetail,
  AdminModel,
  AdminModelProbe,
  AdminModelTest,
  AdminSettings,
  AdminSettingsUpdate,
  AdminUsage,
  AdminUser,
} from "../types/admin";
import { apiJson, jsonInit } from "./client";

export const adminApi = {
  users: () => apiJson<AdminUser[]>("/api/admin/users"),
  userChats: (userId: string) =>
    apiJson<AdminChat[]>(`/api/admin/users/${encodeURIComponent(userId)}/chats`),
  chat: (chatId: string) =>
    apiJson<AdminChatDetail>(`/api/admin/chats/${encodeURIComponent(chatId)}`),
  restore: (chatId: string) =>
    apiJson<AdminChat>(`/api/admin/chats/${encodeURIComponent(chatId)}/restore`, {
      method: "POST",
    }),
  usage: () => apiJson<AdminUsage>("/api/admin/usage"),
  settings: () => apiJson<AdminSettings>("/api/admin/settings"),
  saveSettings: (payload: AdminSettingsUpdate) =>
    apiJson<AdminSettings>("/api/admin/settings", jsonInit("PATCH", payload)),
  models: (payload: AdminModelProbe = {}) =>
    apiJson<AdminModel[]>("/api/admin/models", jsonInit("POST", payload)),
  testModel: (payload: AdminModelProbe = {}) =>
    apiJson<AdminModelTest>("/api/admin/models/test", jsonInit("POST", payload)),
};
