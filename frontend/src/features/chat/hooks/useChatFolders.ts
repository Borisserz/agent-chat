/** Chat folders state and CRUD mutations with error toasts and rollback. */

import { useCallback, useState } from "react";
import { folderApi } from "../../../api";
import { getErrorMessage } from "../../../core/errors";
import type { HistoryFolder } from "../../../types/chat";
import { sortFolders, toHistoryFolder } from "../lib/chatMappers";

type Deps = {
  showToast: (message: string, ms?: number, tone?: "default" | "warn") => void;
  onFolderDeleted?: (folderId: string) => void;
};

export function useChatFolders({ showToast, onFolderDeleted }: Deps) {
  const [folders, setFolders] = useState<HistoryFolder[]>([]);

  const refreshFolders = useCallback(async () => {
    const remote = await folderApi.list();
    setFolders(sortFolders(remote.map(toHistoryFolder)));
    return remote;
  }, []);

  const createFolder = useCallback(
    (name: string) => {
      void folderApi
        .create(name)
        .then((folder) => {
          setFolders((prev) => sortFolders([...prev, toHistoryFolder(folder)]));
        })
        .catch((err) => {
          showToast(getErrorMessage(err, "Не удалось создать папку"), 3200, "warn");
          void refreshFolders().catch(() => {});
        });
    },
    [refreshFolders, showToast],
  );

  const renameFolder = useCallback(
    (id: string, name: string) => {
      void folderApi
        .update(id, name)
        .then((folder) => {
          setFolders((prev) =>
            sortFolders(
              prev.map((item) => (item.id === id ? toHistoryFolder(folder) : item)),
            ),
          );
        })
        .catch((err) => {
          showToast(getErrorMessage(err, "Не удалось переименовать папку"), 3200, "warn");
          void refreshFolders().catch(() => {});
        });
    },
    [refreshFolders, showToast],
  );

  const deleteFolder = useCallback(
    (id: string) => {
      void folderApi
        .remove(id)
        .then(() => {
          setFolders((prev) => prev.filter((folder) => folder.id !== id));
          onFolderDeleted?.(id);
        })
        .catch((err) => {
          showToast(getErrorMessage(err, "Не удалось удалить папку"), 3200, "warn");
          void refreshFolders().catch(() => {});
        });
    },
    [onFolderDeleted, refreshFolders, showToast],
  );

  return {
    folders,
    setFolders,
    refreshFolders,
    createFolder,
    renameFolder,
    deleteFolder,
  };
}
