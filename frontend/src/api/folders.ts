/** Folders API client (mirrors backend/app/api/routers/folders.py). */

import type { FolderPublic } from "../types/chat";
import { apiJson, jsonInit } from "./client";

export const folderApi = {
  list: () => apiJson<FolderPublic[]>("/api/folders"),
  create: (name: string) => apiJson<FolderPublic>("/api/folders", jsonInit("POST", { name })),
  update: (folderId: string, name: string) =>
    apiJson<FolderPublic>(
      `/api/folders/${encodeURIComponent(folderId)}`,
      jsonInit("PATCH", { name }),
    ),
  remove: (folderId: string) =>
    apiJson<void>(`/api/folders/${encodeURIComponent(folderId)}`, { method: "DELETE" }),
};
