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
  users: (signal?: AbortSignal) =>
    apiJson<AdminUser[]>("/api/admin/users", signal ? { signal } : undefined),
  userChats: (userId: string, signal?: AbortSignal) =>
    apiJson<AdminChat[]>(
      `/api/admin/users/${encodeURIComponent(userId)}/chats`,
      signal ? { signal } : undefined,
    ),
  chat: (chatId: string, signal?: AbortSignal) =>
    apiJson<AdminChatDetail>(
      `/api/admin/chats/${encodeURIComponent(chatId)}`,
      signal ? { signal } : undefined,
    ),
  restore: (chatId: string) =>
    apiJson<AdminChat>(`/api/admin/chats/${encodeURIComponent(chatId)}/restore`, {
      method: "POST",
    }),
  deleteChat: (chatId: string) =>
    apiJson<void>(`/api/admin/chats/${encodeURIComponent(chatId)}`, {
      method: "DELETE",
    }),
  usage: (params?: { from?: string; to?: string }, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (params?.from) query.set("from", params.from);
    if (params?.to) query.set("to", params.to);
    const suffix = query.size ? `?${query.toString()}` : "";
    return apiJson<AdminUsage>(`/api/admin/usage${suffix}`, signal ? { signal } : undefined);
  },
  settings: (signal?: AbortSignal) =>
    apiJson<AdminSettings>("/api/admin/settings", signal ? { signal } : undefined),
  saveSettings: (payload: AdminSettingsUpdate) =>
    apiJson<AdminSettings>("/api/admin/settings", jsonInit("PATCH", payload)),
  models: (payload: AdminModelProbe = {}) =>
    apiJson<AdminModelList>("/api/admin/models", jsonInit("POST", payload)),
  testModel: (payload: AdminModelProbe = {}) =>
    apiJson<AdminModelTest>("/api/admin/models/test", jsonInit("POST", payload)),
  savedModels: (signal?: AbortSignal) =>
    apiJson<AdminSavedModel[]>("/api/admin/saved-models", signal ? { signal } : undefined),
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
