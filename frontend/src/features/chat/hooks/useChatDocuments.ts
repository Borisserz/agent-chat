/** Manages chat document uploads, ephemeral chat lifecycle, previews, warnings, and removals. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chatApi, documentApi } from "../../../api";
import { getErrorMessage, isAbortError } from "../../../core/errors";
import type { ShowToast } from "../../../shared/providers/ToastProvider";
import type { DocumentPublic } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";
import { uid } from "../lib/chatMappers";
import {
  isImageFile,
  mergeUniqueDocuments,
  resolveUploadLimits,
  validateUploadFile,
} from "../lib/documents";

export type PendingAttachment = {
  localId: string;
  file: File;
  status: "uploading" | "ready" | "error";
  doc?: DocumentPublic;
  error?: string;
  localPreviewUrl?: string;
};

function createLocalPreviewUrl(file: File): string | undefined {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return undefined;
  }
  return URL.createObjectURL(file);
}

function revokeObjectUrl(url: string | undefined): void {
  if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

type Deps = {
  activeChatId: string | null;
  setActiveChatId: (chatId: string | null) => void;
  hasMessages: () => boolean;
  config: PublicConfig;
  showToast: ShowToast;
  onDocumentRemoved?: (docId: string) => void;
};

export function useChatDocuments({
  activeChatId,
  setActiveChatId,
  hasMessages,
  config,
  showToast,
  onDocumentRemoved,
}: Deps) {
  const [chatDocuments, setChatDocuments] = useState<DocumentPublic[]>([]);
  const [pending, setPending] = useState<PendingAttachment[]>([]);

  const activeChatIdRef = useRef<string | null>(activeChatId);
  activeChatIdRef.current = activeChatId;
  const ephemeralChatIdRef = useRef<string | null>(null);
  const ensureChatPromiseRef = useRef<Promise<string | null> | null>(null);
  const switchGenRef = useRef(0);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const previewUrlsRef = useRef<Map<string, string>>(new Map());
  const loadSeqRef = useRef(0);
  const chatDocumentsRef = useRef(chatDocuments);
  chatDocumentsRef.current = chatDocuments;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const limits = useMemo(() => resolveUploadLimits(config), [config]);
  const limitsRef = useRef(limits);
  limitsRef.current = limits;

  const cleanupEphemeralChat = useCallback((resetActive: boolean) => {
    const ephemeralId = ephemeralChatIdRef.current;
    ephemeralChatIdRef.current = null;
    ensureChatPromiseRef.current = null;
    if (!ephemeralId) return;
    if (resetActive && activeChatIdRef.current === ephemeralId) {
      activeChatIdRef.current = null;
      setActiveChatId(null);
    }
    void chatApi.remove(ephemeralId).catch(() => {});
  }, [setActiveChatId]);

  const abortAllUploads = useCallback(() => {
    for (const ctrl of uploadControllersRef.current.values()) {
      ctrl.abort();
    }
    uploadControllersRef.current.clear();
  }, []);

  const revokePreviewForSlot = useCallback((localId: string) => {
    const url = previewUrlsRef.current.get(localId);
    if (url) {
      previewUrlsRef.current.delete(localId);
      revokeObjectUrl(url);
    }
  }, []);

  const revokeAllPreviewUrls = useCallback(() => {
    for (const url of previewUrlsRef.current.values()) {
      revokeObjectUrl(url);
    }
    previewUrlsRef.current.clear();
  }, []);

  useEffect(() => () => {
    switchGenRef.current += 1;
    abortAllUploads();
    revokeAllPreviewUrls();
    const ephemeralId = ephemeralChatIdRef.current;
    ephemeralChatIdRef.current = null;
    ensureChatPromiseRef.current = null;
    if (ephemeralId) {
      void chatApi.remove(ephemeralId).catch(() => {});
    }
  }, [abortAllUploads, revokeAllPreviewUrls]);

  const refreshDocuments = useCallback(async (chatId: string) => {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    try {
      const docs = await documentApi.list(chatId);
      if (loadSeqRef.current === seq && activeChatIdRef.current === chatId) {
        setChatDocuments(docs);
      }
      return docs;
    } catch {
      return null;
    }
  }, []);

  const replaceChatDocuments = useCallback((_chatId: string, docs: DocumentPublic[]) => {
    loadSeqRef.current += 1;
    setChatDocuments(docs);
  }, []);

  const clearForChatSwitch = useCallback(() => {
    switchGenRef.current += 1;
    loadSeqRef.current += 1;
    abortAllUploads();
    revokeAllPreviewUrls();
    cleanupEphemeralChat(false);
    setPending([]);
    setChatDocuments([]);
  }, [abortAllUploads, cleanupEphemeralChat, revokeAllPreviewUrls]);

  const promoteEphemeralChat = useCallback((chatId: string) => {
    if (ephemeralChatIdRef.current === chatId) {
      ephemeralChatIdRef.current = null;
    }
  }, []);

  const ensureChatId = useCallback(async (): Promise<string | null> => {
    if (activeChatIdRef.current) return activeChatIdRef.current;
    if (ensureChatPromiseRef.current) return ensureChatPromiseRef.current;

    const gen = switchGenRef.current;
    const promise: Promise<string | null> = chatApi
      .create()
      .then((created) => {
        if (switchGenRef.current !== gen) {
          void chatApi.remove(created.id).catch(() => {});
          return null;
        }
        // Only adopt the newly created chat if the user hasn't opened another one meanwhile.
        if (activeChatIdRef.current === null) {
          ephemeralChatIdRef.current = created.id;
          activeChatIdRef.current = created.id;
          setActiveChatId(created.id);
          return created.id;
        }
        void chatApi.remove(created.id).catch(() => {});
        return activeChatIdRef.current;
      })
      .finally(() => {
        if (ensureChatPromiseRef.current === promise) {
          ensureChatPromiseRef.current = null;
        }
      });

    ensureChatPromiseRef.current = promise;
    return promise;
  }, [setActiveChatId]);

  const uploadIntoSlot = useCallback(
    async (localId: string, file: File, targetChatId: string) => {
      const controller = new AbortController();
      uploadControllersRef.current.set(localId, controller);
      try {
        const doc = await documentApi.upload(targetChatId, file, controller.signal);
        uploadControllersRef.current.delete(localId);
        if (controller.signal.aborted || activeChatIdRef.current !== targetChatId) {
          revokePreviewForSlot(localId);
          return;
        }
        revokePreviewForSlot(localId);
        setPending((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? { ...item, status: "ready", doc, error: undefined, localPreviewUrl: undefined }
              : item,
          ),
        );
        setChatDocuments((prev) => mergeUniqueDocuments(prev, [doc]));
        if (doc.warnings.length > 0) {
          const extra = doc.warnings.length > 1 ? ` (+${doc.warnings.length - 1})` : "";
          showToast(`${doc.original_filename}: ${doc.warnings[0].message}${extra}`, "warn", 4400);
        }
      } catch (err) {
        uploadControllersRef.current.delete(localId);
        if (isAbortError(err) || controller.signal.aborted) {
          revokePreviewForSlot(localId);
          return;
        }
        if (activeChatIdRef.current !== targetChatId) {
          revokePreviewForSlot(localId);
          return;
        }
        const message = getErrorMessage(err, "Не удалось загрузить файл");
        setPending((prev) =>
          prev.map((item) =>
            item.localId === localId ? { ...item, status: "error", error: message } : item,
          ),
        );
        showToast(message, "warn", 4400);
      }
    },
    [revokePreviewForSlot, showToast],
  );

  const attachFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const currentLimits = limitsRef.current;
      const existingReadyDocs = pendingRef.current
        .filter((item) => item.status === "ready" && item.doc)
        .map((item) => item.doc!);
      const uploadingCount = pendingRef.current.filter((item) => item.status === "uploading").length;
      let count = mergeUniqueDocuments(chatDocumentsRef.current, existingReadyDocs).length + uploadingCount;

      const accepted: File[] = [];
      for (const file of files) {
        const validationError = validateUploadFile(file, count, currentLimits);
        if (validationError) {
          showToast(validationError, "warn", 4000);
          continue;
        }
        accepted.push(file);
        count += 1;
      }

      if (accepted.length === 0) return;

      const gen = switchGenRef.current;
      let targetChatId: string | null;
      try {
        targetChatId = await ensureChatId();
      } catch (err) {
        if (switchGenRef.current !== gen) return;
        showToast(getErrorMessage(err, "Не удалось подготовить чат для загрузки"), "warn", 3600);
        return;
      }
      if (!targetChatId || switchGenRef.current !== gen) return;

      const slots: PendingAttachment[] = accepted.map((file) => {
        const localId = uid("doc");
        const localPreviewUrl = isImageFile(file, currentLimits.allowedImageExtensions)
          ? createLocalPreviewUrl(file)
          : undefined;
        if (localPreviewUrl) {
          previewUrlsRef.current.set(localId, localPreviewUrl);
        }
        return {
          localId,
          file,
          status: "uploading",
          localPreviewUrl,
        };
      });
      setPending((prev) => [...prev, ...slots]);

      await Promise.all(
        slots.map((slot) => uploadIntoSlot(slot.localId, slot.file, targetChatId)),
      );
    },
    [ensureChatId, showToast, uploadIntoSlot],
  );

  const retryAttachment = useCallback(
    async (localId: string) => {
      const item = pendingRef.current.find((p) => p.localId === localId);
      if (!item || item.status !== "error") return;
      const gen = switchGenRef.current;
      let targetChatId: string | null;
      try {
        targetChatId = await ensureChatId();
      } catch (err) {
        if (switchGenRef.current !== gen) return;
        showToast(getErrorMessage(err, "Не удалось подготовить чат"), "warn", 3600);
        return;
      }
      if (!targetChatId || switchGenRef.current !== gen) return;
      setPending((prev) =>
        prev.map((p) =>
          p.localId === localId ? { ...p, status: "uploading", error: undefined } : p,
        ),
      );
      await uploadIntoSlot(localId, item.file, targetChatId);
    },
    [ensureChatId, showToast, uploadIntoSlot],
  );

  const maybeCleanupEmptyEphemeral = useCallback(
    (nextPending: PendingAttachment[], nextDocs: DocumentPublic[]) => {
      const hasAnyRemaining = nextPending.length > 0 || nextDocs.length > 0;
      if (!hasAnyRemaining && !hasMessages() && ephemeralChatIdRef.current) {
        cleanupEphemeralChat(true);
      }
    },
    [cleanupEphemeralChat, hasMessages],
  );

  const removePending = useCallback(
    async (localId: string) => {
      const removedIdx = pendingRef.current.findIndex((p) => p.localId === localId);
      if (removedIdx === -1) return;
      const item = pendingRef.current[removedIdx];
      const gen = switchGenRef.current;

      const controller = uploadControllersRef.current.get(localId);
      if (controller) {
        controller.abort();
        uploadControllersRef.current.delete(localId);
      }
      revokePreviewForSlot(localId);

      setPending((prev) => prev.filter((p) => p.localId !== localId));

      if (item.doc) {
        const docId = item.doc.id;
        try {
          await documentApi.remove(docId);
          if (switchGenRef.current !== gen) return;
          setChatDocuments((prev) => prev.filter((d) => d.id !== docId));
          onDocumentRemoved?.(docId);
          const nextPending = pendingRef.current.filter((p) => p.localId !== localId);
          const nextDocs = chatDocumentsRef.current.filter((d) => d.id !== docId);
          maybeCleanupEmptyEphemeral(nextPending, nextDocs);
        } catch (err) {
          if (switchGenRef.current !== gen) return;
          setPending((prev) => {
            if (prev.some((p) => p.localId === localId)) return prev;
            const copy = [...prev];
            copy.splice(Math.min(Math.max(removedIdx, 0), copy.length), 0, item);
            return copy;
          });
          showToast(getErrorMessage(err, "Не удалось удалить документ"), "warn", 3400);
          return;
        }
        return;
      }

      const nextPending = pendingRef.current.filter((p) => p.localId !== localId);
      maybeCleanupEmptyEphemeral(nextPending, chatDocumentsRef.current);
    },
    [maybeCleanupEmptyEphemeral, onDocumentRemoved, revokePreviewForSlot, showToast],
  );

  const removeDocument = useCallback(
    async (docId: string): Promise<boolean> => {
      const gen = switchGenRef.current;
      try {
        await documentApi.remove(docId);
        if (switchGenRef.current !== gen) return false;
        for (const p of pendingRef.current) {
          if (p.doc?.id === docId) revokePreviewForSlot(p.localId);
        }
        const nextDocs = chatDocumentsRef.current.filter((d) => d.id !== docId);
        const nextPending = pendingRef.current.filter((p) => p.doc?.id !== docId);
        setChatDocuments((prev) => prev.filter((d) => d.id !== docId));
        setPending((prev) => prev.filter((p) => p.doc?.id !== docId));
        onDocumentRemoved?.(docId);
        showToast("Файл удалён", "ok", 2200);
        maybeCleanupEmptyEphemeral(nextPending, nextDocs);
        return true;
      } catch (err) {
        if (switchGenRef.current !== gen) return false;
        showToast(getErrorMessage(err, "Не удалось удалить файл"), "warn", 3400);
        return false;
      }
    },
    [maybeCleanupEmptyEphemeral, onDocumentRemoved, revokePreviewForSlot, showToast],
  );

  const markPendingSent = useCallback((docIds: string[]) => {
    if (docIds.length === 0) return;
    const sentSet = new Set(docIds);
    const sentDocs = pendingRef.current
      .filter((p) => p.doc && sentSet.has(p.doc.id))
      .map((p) => p.doc!);
    for (const p of pendingRef.current) {
      if (p.doc && sentSet.has(p.doc.id)) revokePreviewForSlot(p.localId);
    }
    if (sentDocs.length > 0) {
      setChatDocuments((prev) => mergeUniqueDocuments(prev, sentDocs));
    }
    setPending((prev) => prev.filter((p) => !p.doc || !sentSet.has(p.doc.id)));
  }, [revokePreviewForSlot]);

  const readyPending = useMemo(
    () => pending.filter((p): p is PendingAttachment & { doc: DocumentPublic } => p.status === "ready" && Boolean(p.doc)),
    [pending],
  );

  const hasUploading = useMemo(
    () => pending.some((p) => p.status === "uploading"),
    [pending],
  );

  const allDocuments = useMemo(
    () => mergeUniqueDocuments(chatDocuments, readyPending.map((p) => p.doc)),
    [chatDocuments, readyPending],
  );

  return {
    limits,
    chatDocuments,
    allDocuments,
    pending,
    readyPending,
    hasUploading,
    attachFiles,
    retryAttachment,
    removePending,
    removeDocument,
    markPendingSent,
    refreshDocuments,
    replaceChatDocuments,
    clearForChatSwitch,
    promoteEphemeralChat,
  };
}
