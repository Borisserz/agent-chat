/** Documents API client (mirrors backend/app/api/routers/documents.py). */

import type { DocumentDetail, DocumentPublic } from "../types/chat";
import { apiJson, apiUpload, apiUrl } from "./client";

export const documentApi = {
  upload: (chatId: string, file: File, signal?: AbortSignal): Promise<DocumentPublic> => {
    const formData = new FormData();
    formData.append("file", file);
    return apiUpload<DocumentPublic>(
      `/api/chats/${encodeURIComponent(chatId)}/documents`,
      formData,
      signal,
    );
  },
  list: (chatId: string, signal?: AbortSignal): Promise<DocumentPublic[]> =>
    apiJson<DocumentPublic[]>(
      `/api/chats/${encodeURIComponent(chatId)}/documents`,
      signal ? { signal } : undefined,
    ),
  get: (docId: string, signal?: AbortSignal): Promise<DocumentDetail> =>
    apiJson<DocumentDetail>(
      `/api/documents/${encodeURIComponent(docId)}`,
      signal ? { signal } : undefined,
    ),
  remove: (docId: string): Promise<void> =>
    apiJson<void>(`/api/documents/${encodeURIComponent(docId)}`, { method: "DELETE" }),
  downloadUrl: (docId: string): string =>
    apiUrl(`/api/documents/${encodeURIComponent(docId)}/download`),
  previewUrl: (docId: string, size: "thumb" | "full" = "thumb"): string =>
    apiUrl(`/api/documents/${encodeURIComponent(docId)}/preview?size=${size}`),
};
