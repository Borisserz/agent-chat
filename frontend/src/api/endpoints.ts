/** Catalog of backend API endpoints used by the minimal frontend. */

import type {
  ChatDetail,
  ChatPublic,
  ChatSendRequest,
  HealthSnapshot,
} from "../domain/chatTypes";
import type { AuthResponse, AuthUser } from "../features/auth/authTypes";
import { apiJson, apiStream } from "./client";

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
};

export const chatApi = {
  list: () => apiJson<ChatPublic[]>("/api/chats"),
  create: (title?: string) =>
    apiJson<ChatPublic>("/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(title ? { title } : {}),
    }),
  get: (chatId: string) => apiJson<ChatDetail>(`/api/chats/${chatId}`),
  update: (chatId: string, payload: { title?: string; pinned?: boolean }) =>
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
};
