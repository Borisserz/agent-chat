/** Chats & streaming API client (mirrors backend/app/api/routers/chat.py & chats.py). */

import type {
  ChatDetail,
  ChatPublic,
  ChatSearchHit,
  ChatSendRequest,
} from "../domain/chat";
import { apiFetch, apiJson, apiStream } from "./client";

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
