/** Chats & streaming API client (mirrors backend/app/api/routers/chat.py & chats.py). */

import type {
  ChatDetail,
  ChatPublic,
  ChatSearchHit,
  ChatSendRequest,
  ChatUpdateRequest,
} from "../types/chat";
import { apiJson, apiStream, apiStreamOrNoContent, jsonInit } from "./client";

export const chatApi = {
  list: () => apiJson<ChatPublic[]>("/api/chats"),
  search: (query: string, signal?: AbortSignal) =>
    apiJson<ChatSearchHit[]>(
      `/api/chats/search?q=${encodeURIComponent(query)}`,
      signal ? { signal } : undefined,
    ),
  create: (title?: string) =>
    apiJson<ChatPublic>("/api/chats", jsonInit("POST", title ? { title } : {})),
  get: (chatId: string, signal?: AbortSignal) =>
    apiJson<ChatDetail>(
      `/api/chats/${encodeURIComponent(chatId)}`,
      signal ? { signal } : undefined,
    ),
  update: (chatId: string, payload: ChatUpdateRequest) =>
    apiJson<ChatPublic>(
      `/api/chats/${encodeURIComponent(chatId)}`,
      jsonInit("PATCH", payload),
    ),
  remove: (chatId: string) =>
    apiJson<void>(`/api/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" }),
  send: (payload: ChatSendRequest, signal?: AbortSignal) =>
    apiStream("/api/chat", jsonInit("POST", payload, signal)),
  stream: (chatId: string, signal?: AbortSignal) =>
    apiStreamOrNoContent(`/api/chats/${encodeURIComponent(chatId)}/stream`, { signal }),
  stop: (chatId: string) =>
    apiJson<{ ok: boolean; stopped: boolean }>(
      `/api/chats/${encodeURIComponent(chatId)}/stop`,
      { method: "POST" },
    ),
};
