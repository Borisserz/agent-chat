/** Admin API client (mirrors backend/app/api/routers/admin.py). */

import type {
  AdminChat,
  AdminChatDetail,
  AdminModelList,
  AdminModelProbe,
  AdminModelTest,
  AdminSavedModel,
  AdminSavedModelCreate,
  AdminSavedModelUpdate,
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
  usage: (params?: { from?: string; to?: string }) => {
    const query = new URLSearchParams();
    if (params?.from) query.set("from", params.from);
    if (params?.to) query.set("to", params.to);
    const suffix = query.size ? `?${query.toString()}` : "";
    return apiJson<AdminUsage>(`/api/admin/usage${suffix}`);
  },
  settings: () => apiJson<AdminSettings>("/api/admin/settings"),
  saveSettings: (payload: AdminSettingsUpdate) =>
    apiJson<AdminSettings>("/api/admin/settings", jsonInit("PATCH", payload)),
  models: (payload: AdminModelProbe = {}) =>
    apiJson<AdminModelList>("/api/admin/models", jsonInit("POST", payload)),
  testModel: (payload: AdminModelProbe = {}) =>
    apiJson<AdminModelTest>("/api/admin/models/test", jsonInit("POST", payload)),
  savedModels: () => apiJson<AdminSavedModel[]>("/api/admin/saved-models"),
  addSavedModel: (payload: AdminSavedModelCreate) =>
    apiJson<AdminSavedModel>("/api/admin/saved-models", jsonInit("POST", payload)),
  updateSavedModel: (modelId: string, payload: AdminSavedModelUpdate) =>
    apiJson<AdminSavedModel>(
      `/api/admin/saved-models/${encodeURIComponent(modelId)}`,
      jsonInit("PATCH", payload),
    ),
  deleteSavedModel: (modelId: string) =>
    apiJson<void>(`/api/admin/saved-models/${encodeURIComponent(modelId)}`, {
      method: "DELETE",
    }),
};
