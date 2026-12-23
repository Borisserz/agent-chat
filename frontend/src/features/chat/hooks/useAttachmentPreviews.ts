/** Manages local object-URL previews for staged image attachments. */

import { useCallback, useRef } from "react";
import { isImageFile } from "../lib/documents";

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

export function useAttachmentPreviews() {
  const previewUrlsRef = useRef<Map<string, string>>(new Map());

  const createPreview = useCallback(
    (localId: string, file: File, allowedImageExtensions: string[]): string | undefined => {
      if (!isImageFile(file, allowedImageExtensions)) return undefined;
      const url = createLocalPreviewUrl(file);
      if (url) previewUrlsRef.current.set(localId, url);
      return url;
    },
    [],
  );

  const revokePreview = useCallback((localId: string) => {
    const url = previewUrlsRef.current.get(localId);
    if (url) {
      previewUrlsRef.current.delete(localId);
      revokeObjectUrl(url);
    }
  }, []);

  const revokeAll = useCallback(() => {
    for (const url of previewUrlsRef.current.values()) {
      revokeObjectUrl(url);
    }
    previewUrlsRef.current.clear();
  }, []);

  return { createPreview, revokePreview, revokeAll };
}
