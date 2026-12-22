/** Folders API client (mirrors backend/app/api/routers/folders.py). */

import type { FolderPublic } from "../types/chat";
import { apiJson, apiVoid, jsonInit } from "./client";

export const folderApi = {
  list: () => apiJson<FolderPublic[]>("/api/folders"),
  create: (name: string) => apiJson<FolderPublic>("/api/folders", jsonInit("POST", { name })),
  update: (folderId: string, name: string) =>
    apiJson<FolderPublic>(`/api/folders/${folderId}`, jsonInit("PATCH", { name })),
  remove: (folderId: string) => apiVoid(`/api/folders/${folderId}`, { method: "DELETE" }),
};
