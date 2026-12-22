/** Folders API client (mirrors backend/app/api/routers/folders.py). */

import type { FolderPublic } from "../domain/chat";
import { apiJson } from "./client";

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
