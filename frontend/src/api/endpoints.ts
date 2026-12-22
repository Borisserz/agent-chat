/** Catalog of backend API endpoints used by the minimal frontend. */

import type {
  ChatSendRequest,
  ChatSendResponse,
  HealthSnapshot,
} from "../domain/chatTypes";
import type { AuthResponse, AuthUser } from "../features/auth/authTypes";
import { apiJson } from "./client";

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
  send: (payload: ChatSendRequest, signal?: AbortSignal) =>
    apiJson<ChatSendResponse>("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    }),
};
