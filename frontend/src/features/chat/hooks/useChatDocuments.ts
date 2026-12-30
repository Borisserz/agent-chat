/** Manages chat document uploads, ephemeral chat lifecycle, previews, warnings, and removals. */

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { chatApi, documentApi } from "../../../api";
import { ApiError, getErrorMessage, isAbortError } from "../../../core/errors";
import type { ShowToast } from "../../../shared/providers/ToastProvider";
import type { DocumentPublic } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";
import { uid } from "../lib/chatMappers";
import {
  countActiveAttachments,
  isRetryableUploadError,
  mergeUniqueDocuments,
  partitionValidUploadFiles,
  patchPendingSlot,
  removePendingSlot,
  resolveUploadLimits,
  restorePendingSlot,
  validateUploadFile,
  type PendingAttachment,
} from "../lib/documents";
import { useAttachmentPreviews } from "./useAttachmentPreviews";

export type { PendingAttachment };

type Deps = {
  activeChatId: string | null;
  activeChatIdRef?: MutableRefObject<string | null>;
  setActiveChatId: (chatId: string | null) => void;
  ensureChatId?: () => Promise<string | null>;
  ephemeralChatIdRef?: MutableRefObject<string | null>;
  hasMessages: () => boolean;
  isChatBusy?: (chatId: string) => boolean;
  config: PublicConfig;
  showToast: ShowToast;
  onDocumentRemoved?: (docId: string) => void;
};

export function useChatDocuments({
  activeChatId,
  activeChatIdRef: externalActiveChatIdRef,
  setActiveChatId,
  ensureChatId: externalEnsureChatId,
  ephemeralChatIdRef: externalEphemeralChatIdRef,
  hasMessages,
  isChatBusy,
  config,
  showToast,
  onDocumentRemoved,
}: Deps) {
  const [chatDocuments, setChatDocuments] = useState<DocumentPublic[]>([]);
  const [documentsHydrated, setDocumentsHydrated] = useState(true);
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const { createPreview, revokePreview, revokeAll } = useAttachmentPreviews();

  const internalActiveChatIdRef = useRef<string | null>(activeChatId);
  if (!externalActiveChatIdRef) internalActiveChatIdRef.current = activeChatId;
  const activeChatIdRef = externalActiveChatIdRef ?? internalActiveChatIdRef;

  const internalEphemeralChatIdRef = useRef<string | null>(null);
  const ephemeralChatIdRef = externalEphemeralChatIdRef ?? internalEphemeralChatIdRef;
  const ensureChatPromiseRef = useRef<Promise<string | null> | null>(null);
  const switchGenRef = useRef(0);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const listAbortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  const chatDocumentsRef = useRef(chatDocuments);
  chatDocumentsRef.current = chatDocuments;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const limits = useMemo(() => resolveUploadLimits(config), [config]);
  const limitsRef = useRef(limits);
  limitsRef.current = limits;

  const updatePending = useCallback((updater: (prev: PendingAttachment[]) => PendingAttachment[]) => {
    const next = updater(pendingRef.current);
    pendingRef.current = next;
    setPending(next);
  }, []);

  const updateChatDocuments = useCallback(
    (updater: (prev: DocumentPublic[]) => DocumentPublic[]) => {
      const next = updater(chatDocumentsRef.current);
      chatDocumentsRef.current = next;
      setChatDocuments(updater);
      return next;
    },
    [],
  );

  const cleanupEphemeralChat = useCallback((resetActive: boolean) => {
    const ephemeralId = ephemeralChatIdRef.current;
    ephemeralChatIdRef.current = null;
    ensureChatPromiseRef.current = null;
    if (!ephemeralId) return;
    if (isChatBusy?.(ephemeralId)) return;
    if (resetActive && activeChatIdRef.current === ephemeralId) {
      activeChatIdRef.current = null;
      setActiveChatId(null);
    }
    void chatApi.remove(ephemeralId).catch(() => {});
  }, [activeChatIdRef, ephemeralChatIdRef, isChatBusy, setActiveChatId]);

  const abortAllUploads = useCallback(() => {
    for (const ctrl of uploadControllersRef.current.values()) ctrl.abort();
    uploadControllersRef.current.clear();
  }, []);

  const abortListRequest = useCallback(() => {
    listAbortRef.current?.abort();
    listAbortRef.current = null;
  }, []);

  useEffect(() => () => {
    switchGenRef.current += 1;
    abortAllUploads();
    abortListRequest();
    revokeAll();
    if (!externalEphemeralChatIdRef) {
      const ephemeralId = ephemeralChatIdRef.current;
      ephemeralChatIdRef.current = null;
      ensureChatPromiseRef.current = null;
      if (ephemeralId) void chatApi.remove(ephemeralId).catch(() => {});
    }
  }, [abortAllUploads, abortListRequest, ephemeralChatIdRef, externalEphemeralChatIdRef, revokeAll]);

  const refreshDocuments = useCallback(async (chatId: string) => {
    abortListRequest();
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    const controller = new AbortController();
    listAbortRef.current = controller;
    try {
      const docs = await documentApi.list(chatId, controller.signal);
      if (listAbortRef.current === controller) listAbortRef.current = null;
      if (!controller.signal.aborted && loadSeqRef.current === seq && activeChatIdRef.current === chatId) {
        chatDocumentsRef.current = docs;
        setChatDocuments(docs);
        setDocumentsHydrated(true);
      }
      return docs;
    } catch {
      if (listAbortRef.current === controller) listAbortRef.current = null;
      if (!controller.signal.aborted && loadSeqRef.current === seq && activeChatIdRef.current === chatId) {
        setDocumentsHydrated(true);
      }
      return null;
    }
  }, [abortListRequest, activeChatIdRef]);

  const replaceChatDocuments = useCallback((chatId: string, docs: DocumentPublic[]) => {
    if (activeChatIdRef.current !== chatId) return;
    abortListRequest();
    loadSeqRef.current += 1;
    chatDocumentsRef.current = docs;
    setChatDocuments(docs);
    setDocumentsHydrated(true);
  }, [abortListRequest, activeChatIdRef]);

  const clearForChatSwitch = useCallback(() => {
    switchGenRef.current += 1;
    loadSeqRef.current += 1;
    abortListRequest();
    abortAllUploads();
    revokeAll();
    cleanupEphemeralChat(false);
    updatePending(() => []);
    chatDocumentsRef.current = [];
    setChatDocuments([]);
    setDocumentsHydrated(false);
  }, [abortAllUploads, abortListRequest, cleanupEphemeralChat, revokeAll, updatePending]);

  const promoteEphemeralChat = useCallback((chatId: string) => {
    if (ephemeralChatIdRef.current === chatId) ephemeralChatIdRef.current = null;
  }, [ephemeralChatIdRef]);

  const ensureChatId = useCallback(async (): Promise<string | null> => {
    if (externalEnsureChatId) return externalEnsureChatId();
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
        if (ensureChatPromiseRef.current === promise) ensureChatPromiseRef.current = null;
      });

    ensureChatPromiseRef.current = promise;
    return promise;
  }, [activeChatIdRef, ephemeralChatIdRef, externalEnsureChatId, setActiveChatId]);

  const uploadIntoSlot = useCallback(
    async (localId: string, file: File, targetChatId: string) => {
      uploadControllersRef.current.get(localId)?.abort();
      const controller = new AbortController();
      uploadControllersRef.current.set(localId, controller);
      try {
        const doc = await documentApi.upload(targetChatId, file, controller.signal);
        const isCurrent = uploadControllersRef.current.get(localId) === controller;
        if (isCurrent) uploadControllersRef.current.delete(localId);

        if (controller.signal.aborted || activeChatIdRef.current !== targetChatId) {
          void documentApi.remove(doc.id).catch(() => {});
          if (isCurrent) {
            revokePreview(localId);
            updatePending((prev) => removePendingSlot(prev, localId));
          }
          return;
        }

        revokePreview(localId);
        updatePending((prev) =>
          patchPendingSlot(prev, localId, {
            status: "ready",
            doc,
            error: undefined,
            retryable: undefined,
            localPreviewUrl: undefined,
          }),
        );
        updateChatDocuments((prev) => mergeUniqueDocuments(prev, [doc]));
        if (doc.warnings.length > 0) {
          const extra = doc.warnings.length > 1 ? ` (+${doc.warnings.length - 1})` : "";
          showToast(`${doc.original_filename}: ${doc.warnings[0].message}${extra}`, "warn", 4400);
        }
      } catch (err) {
        const isCurrent = uploadControllersRef.current.get(localId) === controller;
        if (isCurrent) uploadControllersRef.current.delete(localId);
        if (isAbortError(err) || controller.signal.aborted) {
          if (isCurrent) revokePreview(localId);
          return;
        }
        if (activeChatIdRef.current !== targetChatId) {
          if (isCurrent) {
            revokePreview(localId);
            updatePending((prev) => removePendingSlot(prev, localId));
          }
          return;
        }
        if (err instanceof ApiError && (err.status === 409 || err.errorCode === "chat_file_limit")) {
          void refreshDocuments(targetChatId);
        }
        const message = getErrorMessage(err, "Не удалось загрузить файл");
        updatePending((prev) =>
          patchPendingSlot(prev, localId, {
            status: "error",
            error: message,
            retryable: isRetryableUploadError(err),
          }),
        );
        showToast(message, "warn", 4400);
      }
    },
    [activeChatIdRef, refreshDocuments, revokePreview, showToast, updatePending],
  );

  const attachFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const currentLimits = limitsRef.current;
      const count = countActiveAttachments(chatDocumentsRef.current, pendingRef.current);
      const { accepted, errors } = partitionValidUploadFiles(files, count, currentLimits);
      for (const message of errors) showToast(message, "warn", 4000);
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
        return {
          localId,
          file,
          status: "uploading",
          localPreviewUrl: createPreview(localId, file, currentLimits.allowedImageExtensions),
        };
      });
      updatePending((prev) => [...prev, ...slots]);
      await Promise.all(slots.map((slot) => uploadIntoSlot(slot.localId, slot.file, targetChatId)));
    },
    [createPreview, ensureChatId, showToast, updatePending, uploadIntoSlot],
  );

  const retryAttachment = useCallback(
    async (localId: string) => {
      const item = pendingRef.current.find((p) => p.localId === localId);
      if (!item || item.status !== "error" || item.retryable === false) return;

      const count = countActiveAttachments(chatDocumentsRef.current, pendingRef.current);
      const validationError = validateUploadFile(item.file, count, limitsRef.current);
      if (validationError) {
        updatePending((prev) =>
          patchPendingSlot(prev, localId, { status: "error", error: validationError, retryable: false }),
        );
        showToast(validationError, "warn", 4000);
        return;
      }

      // Synchronously mark as uploading before awaiting chat creation to block double-clicks.
      updatePending((prev) =>
        patchPendingSlot(prev, localId, { status: "uploading", error: undefined, retryable: undefined }),
      );

      const gen = switchGenRef.current;
      let targetChatId: string | null;
      try {
        targetChatId = await ensureChatId();
      } catch (err) {
        if (switchGenRef.current !== gen) return;
        const message = getErrorMessage(err, "Не удалось подготовить чат");
        updatePending((prev) =>
          patchPendingSlot(prev, localId, { status: "error", error: message, retryable: true }),
        );
        showToast(message, "warn", 3600);
        return;
      }
      if (!targetChatId || switchGenRef.current !== gen) {
        if (switchGenRef.current === gen) {
          updatePending((prev) =>
            patchPendingSlot(prev, localId, {
              status: "error",
              error: "Не удалось подготовить чат",
              retryable: true,
            }),
          );
        }
        return;
      }
      await uploadIntoSlot(localId, item.file, targetChatId);
    },
    [ensureChatId, showToast, updatePending, uploadIntoSlot],
  );

  const maybeCleanupEmptyEphemeral = useCallback(
    (nextPending: PendingAttachment[], nextDocs: DocumentPublic[]) => {
      if (nextPending.length === 0 && nextDocs.length === 0 && !hasMessages() && ephemeralChatIdRef.current) {
        cleanupEphemeralChat(true);
      }
    },
    [cleanupEphemeralChat, ephemeralChatIdRef, hasMessages],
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
      revokePreview(localId);
      updatePending((prev) => removePendingSlot(prev, localId));

      if (!item.doc) {
        maybeCleanupEmptyEphemeral(pendingRef.current, chatDocumentsRef.current);
        return;
      }

      const docId = item.doc.id;
      try {
        await documentApi.remove(docId);
        if (switchGenRef.current !== gen) return;
        const nextDocs = updateChatDocuments((prev) => prev.filter((d) => d.id !== docId));
        onDocumentRemoved?.(docId);
        maybeCleanupEmptyEphemeral(pendingRef.current, nextDocs);
      } catch (err) {
        if (switchGenRef.current !== gen) return;
        updatePending((prev) => restorePendingSlot(prev, item, removedIdx));
        showToast(getErrorMessage(err, "Не удалось удалить документ"), "warn", 3400);
      }
    },
    [
      maybeCleanupEmptyEphemeral,
      onDocumentRemoved,
      revokePreview,
      showToast,
      updateChatDocuments,
      updatePending,
    ],
  );

  const removeDocument = useCallback(
    async (docId: string): Promise<boolean> => {
      const gen = switchGenRef.current;
      try {
        await documentApi.remove(docId);
        if (switchGenRef.current !== gen) return false;
        for (const p of pendingRef.current) {
          if (p.doc?.id === docId) revokePreview(p.localId);
        }
        const nextDocs = updateChatDocuments((prev) => prev.filter((d) => d.id !== docId));
        updatePending((prev) => prev.filter((p) => p.doc?.id !== docId));
        onDocumentRemoved?.(docId);
        showToast("Файл удалён", "ok", 2200);
        maybeCleanupEmptyEphemeral(pendingRef.current, nextDocs);
        return true;
      } catch (err) {
        if (switchGenRef.current !== gen) return false;
        showToast(getErrorMessage(err, "Не удалось удалить файл"), "warn", 3400);
        return false;
      }
    },
    [
      maybeCleanupEmptyEphemeral,
      onDocumentRemoved,
      revokePreview,
      showToast,
      updateChatDocuments,
      updatePending,
    ],
  );

  const markPendingSent = useCallback((docIds: string[]) => {
    if (docIds.length === 0) return;
    const sentSet = new Set(docIds);
    const sentDocs = pendingRef.current
      .filter((p) => p.doc && sentSet.has(p.doc.id))
      .map((p) => p.doc!);
    for (const p of pendingRef.current) {
      if (p.doc && sentSet.has(p.doc.id)) revokePreview(p.localId);
    }
    if (sentDocs.length > 0) {
      updateChatDocuments((prev) => mergeUniqueDocuments(prev, sentDocs));
    }
    updatePending((prev) => prev.filter((p) => !p.doc || !sentSet.has(p.doc.id)));
  }, [revokePreview, updateChatDocuments, updatePending]);

  const readyPending = useMemo(
    () => pending.filter((p): p is PendingAttachment & { doc: DocumentPublic } => p.status === "ready" && Boolean(p.doc)),
    [pending],
  );
  const hasUploading = useMemo(() => pending.some((p) => p.status === "uploading"), [pending]);
  const allDocuments = useMemo(
    () => mergeUniqueDocuments(chatDocuments, readyPending.map((p) => p.doc)),
    [chatDocuments, readyPending],
  );

  return {
    limits,
    chatDocuments,
    allDocuments,
    documentsHydrated,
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
