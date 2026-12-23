/** Pure validation, formatting, deduplication, and token-estimation helpers for chat documents. */

import { ApiError } from "../../../core/errors";
import { formatBytes } from "../../../core/format";
import {
  DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS,
  formatDocFormatLabel,
  getFileExtension,
  IMAGE_EXTENSIONS,
  isImageDocument,
} from "../../../shared/documents/helpers";
import type { DocumentPublic } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";

export {
  formatDocFormatLabel,
  formatFilesCountRu,
  getFileExtension,
  IMAGE_EXTENSIONS,
  isImageDocument,
  parseMarkdownFrontmatter,
  resolveDocumentPreviewMode,
  type DocumentPreviewMode,
  type FrontmatterEntry,
  type ParsedFrontmatter,
} from "../../../shared/documents/helpers";

export const DEFAULT_UPLOAD_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_UPLOAD_MAX_FILES_PER_CHAT = 10;
export const DEFAULT_UPLOAD_ALLOWED_EXTENSIONS = DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS;
export const DEFAULT_UPLOAD_ALLOWED_IMAGE_EXTENSIONS = IMAGE_EXTENSIONS;
export const DEFAULT_UPLOAD_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_VISION_MAX_IMAGES_PER_TURN = 4;
export const DEFAULT_DOCUMENT_CONTEXT_MAX_TOKENS = 24_000;

const MACRO_BLOCKED_EXTENSIONS = new Set([
  ".docm",
  ".xlsm",
  ".xlsb",
  ".pptm",
  ".ppsm",
  ".potm",
  ".ppam",
]);

export const NON_RETRYABLE_UPLOAD_ERROR_CODES = new Set([
  "file_too_large",
  "unsupported_format",
  "macro_blocked",
  "excel_too_large",
  "too_many_pages",
  "scanned_pdf",
  "encrypted_pdf",
  "archive_limit",
  "empty_document",
  "invalid_encoding",
  "chat_file_limit",
]);

export function isRetryableUploadError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.errorCode && NON_RETRYABLE_UPLOAD_ERROR_CODES.has(err.errorCode)) {
      return false;
    }
    if (err.status === 413) {
      return false;
    }
  }
  return true;
}

export function effectiveDocumentContextBudget(
  configuredMax: number,
  modelContextWindow: number,
): number {
  return Math.min(Math.max(0, configuredMax), Math.max(0, Math.floor(modelContextWindow * 0.6)));
}

const IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const GENERIC_CLIPBOARD_NAME_RE = /^(blob|image(\.(png|jpe?g|webp|gif))?)$/i;

export type UploadLimits = {
  maxFileBytes: number;
  maxImageBytes: number;
  maxFilesPerChat: number;
  allowedExtensions: string[];
  allowedImageExtensions: string[];
  maxVisionImages: number;
  maxContextTokens: number;
};

function normalizeExtensions(raw: string[] | undefined, fallback: string[]): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return fallback;
  return raw.map((ext) => (ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`));
}

export function resolveUploadLimits(config: Partial<PublicConfig>): UploadLimits {
  return {
    maxFileBytes:
      config.upload_max_file_bytes && config.upload_max_file_bytes > 0
        ? config.upload_max_file_bytes
        : DEFAULT_UPLOAD_MAX_FILE_BYTES,
    maxImageBytes:
      config.upload_max_image_bytes && config.upload_max_image_bytes > 0
        ? config.upload_max_image_bytes
        : DEFAULT_UPLOAD_MAX_IMAGE_BYTES,
    maxFilesPerChat:
      config.upload_max_files_per_chat && config.upload_max_files_per_chat > 0
        ? config.upload_max_files_per_chat
        : DEFAULT_UPLOAD_MAX_FILES_PER_CHAT,
    allowedExtensions: normalizeExtensions(
      config.upload_allowed_extensions,
      DEFAULT_UPLOAD_ALLOWED_EXTENSIONS,
    ),
    allowedImageExtensions: normalizeExtensions(
      config.upload_allowed_image_extensions,
      DEFAULT_UPLOAD_ALLOWED_IMAGE_EXTENSIONS,
    ),
    maxVisionImages:
      config.vision_max_images_per_turn && config.vision_max_images_per_turn > 0
        ? Math.floor(config.vision_max_images_per_turn)
        : DEFAULT_VISION_MAX_IMAGES_PER_TURN,
    maxContextTokens:
      config.document_context_max_tokens && config.document_context_max_tokens > 0
        ? config.document_context_max_tokens
        : DEFAULT_DOCUMENT_CONTEXT_MAX_TOKENS,
  };
}

export function getAllAllowedUploadExtensions(
  source:
    | Partial<PublicConfig>
    | Pick<UploadLimits, "allowedExtensions" | "allowedImageExtensions">,
): string[] {
  const docExts =
    "allowedExtensions" in source
      ? source.allowedExtensions
      : normalizeExtensions(source.upload_allowed_extensions, DEFAULT_UPLOAD_ALLOWED_EXTENSIONS);
  const imgExts =
    "allowedImageExtensions" in source
      ? source.allowedImageExtensions
      : normalizeExtensions(
          source.upload_allowed_image_extensions,
          DEFAULT_UPLOAD_ALLOWED_IMAGE_EXTENSIONS,
        );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ext of [...docExts, ...imgExts]) {
    const normalized = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function isImageFile(
  file: Pick<File, "name" | "type">,
  allowedImageExtensions: string[] = DEFAULT_UPLOAD_ALLOWED_IMAGE_EXTENSIONS,
): boolean {
  const ext = getFileExtension(file.name);
  if (ext) return allowedImageExtensions.includes(ext);
  const mimeExt = IMAGE_MIME_TO_EXT[(file.type ?? "").trim().toLowerCase()];
  return Boolean(mimeExt && allowedImageExtensions.includes(mimeExt));
}

export function normalizeClipboardImageFile(
  file: File,
  now: Date = new Date(),
  suffix?: number | string,
): File {
  const trimmed = file.name.trim();
  if (trimmed && !GENERIC_CLIPBOARD_NAME_RE.test(trimmed)) {
    return file;
  }
  const existingExt = getFileExtension(trimmed);
  const mime = (file.type ?? "").trim().toLowerCase();
  const ext =
    existingExt && DEFAULT_UPLOAD_ALLOWED_IMAGE_EXTENSIONS.includes(existingExt)
      ? existingExt
      : IMAGE_MIME_TO_EXT[mime] ?? ".png";
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const suffixPart = suffix !== undefined && String(suffix).trim() !== "" ? `-${suffix}` : "";
  const name = `image-${hh}-${mm}-${ss}${suffixPart}${ext}`;
  return new File([file], name, {
    type: file.type || "image/png",
    lastModified: file.lastModified,
  });
}

export function formatAllowedExtensionsLabel(extensions: string[]): string {
  return extensions.map((ext) => formatDocFormatLabel(ext)).join(", ");
}

export function validateUploadFile(
  file: { name: string; size: number },
  currentCount: number,
  limits: UploadLimits,
): string | null {
  if (currentCount >= limits.maxFilesPerChat) {
    return `Лимит файлов в чате (${limits.maxFilesPerChat})`;
  }
  const rawExt = getFileExtension(file.name);
  if (rawExt && MACRO_BLOCKED_EXTENSIONS.has(rawExt)) {
    return "Документы с макросами (.docm, .xlsm, .xlsb, .pptm или VBA) запрещены из соображений безопасности.";
  }
  const ext = rawExt === ".markdown" ? ".md" : rawExt;
  const isAllowedDoc = Boolean(ext && limits.allowedExtensions.includes(ext));
  const isAllowedImg = Boolean(ext && limits.allowedImageExtensions.includes(ext));
  if (!isAllowedDoc && !isAllowedImg) {
    const allowed = formatAllowedExtensionsLabel(getAllAllowedUploadExtensions(limits));
    return `Формат не поддерживается «${file.name}». Разрешены: ${allowed}`;
  }
  if (file.size <= 0) {
    return `Файл «${file.name}» пустой`;
  }
  if (isAllowedImg && !isAllowedDoc) {
    if (file.size > limits.maxImageBytes) {
      return `Изображение превышает лимит ${formatBytes(limits.maxImageBytes)}`;
    }
  } else if (file.size > limits.maxFileBytes) {
    return `Файл «${file.name}» больше ${formatBytes(limits.maxFileBytes)}`;
  }
  return null;
}

/** Conservative mixed RU/EN char-to-token estimate for parsed documents. */
export function estimateTextTokensFromChars(charCount: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0;
  return Math.max(1, Math.ceil(charCount / 3.2));
}

export function estimateDocTokens(
  doc: Pick<DocumentPublic, "char_count" | "token_estimate">,
): number {
  if (Number.isFinite(doc.token_estimate) && doc.token_estimate > 0) {
    return Math.ceil(doc.token_estimate);
  }
  return estimateTextTokensFromChars(doc.char_count);
}

type VisionWindowDoc = Pick<DocumentPublic, "id"> &
  Partial<
    Pick<
      DocumentPublic,
      | "kind"
      | "ext"
      | "status"
      | "message_seq"
      | "created_at"
      | "char_count"
      | "token_estimate"
      | "image_count"
    >
  >;

function getDocumentVisionSlotCount(doc: VisionWindowDoc): number {
  if (doc.status === "parsing" || doc.status === "failed") return 0;
  if (isImageDocument(doc)) return 1;
  return typeof doc.image_count === "number" && Number.isFinite(doc.image_count) && doc.image_count > 0
    ? Math.floor(doc.image_count)
    : 0;
}

function computeImageTokenBudget(hasTextDocs: boolean, maxDocTokens?: number): number | undefined {
  if (maxDocTokens === undefined) return undefined;
  if (maxDocTokens <= 0) return 0;
  return hasTextDocs
    ? Math.max(0, maxDocTokens - Math.min(1000, Math.floor(maxDocTokens / 3)))
    : maxDocTokens;
}

function selectVisionWindow(
  docs: VisionWindowDoc[],
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
  maxDocTokens?: number,
): { activeIds: Set<string>; activeImageCount: number; totalImageCount: number } {
  const byId = new Map<string, { doc: VisionWindowDoc; index: number }>();
  docs.forEach((doc, index) => {
    byId.set(doc.id, { doc, index });
  });
  const unique = Array.from(byId.values());
  const readyVisionEntries = unique
    .map((entry) => ({ ...entry, slots: getDocumentVisionSlotCount(entry.doc) }))
    .filter((entry) => entry.slots > 0);
  const totalImageCount = readyVisionEntries.reduce((sum, entry) => sum + entry.slots, 0);

  if (maxVisionImages <= 0 || readyVisionEntries.length === 0) {
    return { activeIds: new Set(), activeImageCount: 0, totalImageCount };
  }

  const hasTextDocs = unique.some(
    ({ doc }) => doc.status !== "parsing" && doc.status !== "failed" && !isImageDocument(doc),
  );
  const imageBudget = computeImageTokenBudget(hasTextDocs, maxDocTokens);
  if (imageBudget !== undefined && imageBudget <= 0) {
    return { activeIds: new Set(), activeImageCount: 0, totalImageCount };
  }

  readyVisionEntries.sort((a, b) => {
    const aHasSeq = a.doc.message_seq !== null && a.doc.message_seq !== undefined;
    const bHasSeq = b.doc.message_seq !== null && b.doc.message_seq !== undefined;
    if (aHasSeq && bHasSeq && a.doc.message_seq !== b.doc.message_seq) {
      return a.doc.message_seq! - b.doc.message_seq!;
    }
    if (aHasSeq !== bHasSeq) {
      return aHasSeq ? -1 : 1;
    }
    const aTime = a.doc.created_at ?? "";
    const bTime = b.doc.created_at ?? "";
    if (aTime && bTime && aTime !== bTime) {
      return aTime < bTime ? -1 : 1;
    }
    if (a.doc.id !== b.doc.id) {
      return a.doc.id < b.doc.id ? -1 : 1;
    }
    return a.index - b.index;
  });

  const activeIds = new Set<string>();
  let activeImageCount = 0;
  let usedTokens = 0;
  for (let i = readyVisionEntries.length - 1; i >= 0; i -= 1) {
    const remainingSlots = maxVisionImages - activeImageCount;
    if (remainingSlots <= 0) break;
    const entry = readyVisionEntries[i];
    const standaloneImage = isImageDocument(entry.doc);
    // Standalone image docs carry image tokens in token_estimate; non-image docs carry text tokens.
    const cost =
      standaloneImage &&
      (entry.doc.token_estimate !== undefined || entry.doc.char_count !== undefined)
        ? Math.max(
            0,
            estimateDocTokens({
              char_count: entry.doc.char_count ?? 0,
              token_estimate: entry.doc.token_estimate ?? 0,
            }),
          )
        : 0;
    if (
      standaloneImage &&
      imageBudget !== undefined &&
      activeImageCount > 0 &&
      usedTokens + cost > imageBudget
    ) {
      continue;
    }
    const takenSlots = Math.min(entry.slots, remainingSlots);
    activeIds.add(entry.doc.id);
    activeImageCount += takenSlots;
    usedTokens += cost;
  }
  return { activeIds, activeImageCount, totalImageCount };
}

export function getActiveVisionImageIds(
  docs: VisionWindowDoc[],
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
  maxDocTokens?: number,
): Set<string> {
  return selectVisionWindow(docs, maxVisionImages, maxDocTokens).activeIds;
}

export type DocumentContextSummary = {
  activeVisionIds: Set<string>;
  activeVisionImageCount: number;
  totalVisionImageCount: number;
  rawTotal: number;
  cappedTotal: number;
  fillPct: number;
  meterTone: "calm" | "mid" | "high";
  isTruncated: boolean;
};

export function summarizeDocumentContext(
  docs: Array<
    Pick<DocumentPublic, "id" | "char_count" | "token_estimate"> &
      Partial<
        Pick<
          DocumentPublic,
          "kind" | "ext" | "status" | "message_seq" | "created_at" | "image_count"
        >
      >
  >,
  effectiveMaxTokens?: number,
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
): DocumentContextSummary {
  const byId = new Map<string, (typeof docs)[number]>();
  for (const doc of docs) {
    byId.set(doc.id, doc);
  }
  const unique = Array.from(byId.values());
  const {
    activeIds: activeVisionIds,
    activeImageCount: activeVisionImageCount,
    totalImageCount: totalVisionImageCount,
  } = selectVisionWindow(unique, maxVisionImages, effectiveMaxTokens);
  let rawTotal = 0;
  for (const doc of unique) {
    if (doc.status === "parsing" || doc.status === "failed") continue;
    if (isImageDocument(doc) && !activeVisionIds.has(doc.id)) continue;
    rawTotal += estimateDocTokens(doc);
  }
  const hasLimit = effectiveMaxTokens !== undefined;
  const safeLimit = hasLimit ? Math.max(0, effectiveMaxTokens) : 0;
  const cappedTotal = hasLimit ? Math.min(rawTotal, safeLimit) : rawTotal;
  const fillPct =
    cappedTotal === 0
      ? 0
      : safeLimit <= 0
        ? 100
        : Math.min(100, Math.max(1, Math.round((cappedTotal / safeLimit) * 100)));
  return {
    activeVisionIds,
    activeVisionImageCount,
    totalVisionImageCount,
    rawTotal,
    cappedTotal,
    fillPct,
    meterTone: fillPct >= 90 ? "high" : fillPct >= 70 ? "mid" : "calm",
    isTruncated: hasLimit && rawTotal > safeLimit,
  };
}

export function sumDocumentTokens(
  docs: Array<
    Pick<DocumentPublic, "id" | "char_count" | "token_estimate"> &
      Partial<
        Pick<
          DocumentPublic,
          "kind" | "ext" | "status" | "message_seq" | "created_at" | "image_count"
        >
      >
  >,
  maxDocTokens?: number,
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
): number {
  return summarizeDocumentContext(docs, maxDocTokens, maxVisionImages).cappedTotal;
}

export function mergeUniqueDocuments(...lists: DocumentPublic[][]): DocumentPublic[] {
  const byId = new Map<string, DocumentPublic>();
  for (const list of lists) {
    for (const doc of list) {
      byId.set(doc.id, doc);
    }
  }
  return Array.from(byId.values());
}

export type PendingAttachment = {
  localId: string;
  file: File;
  status: "uploading" | "ready" | "error";
  doc?: DocumentPublic;
  error?: string;
  retryable?: boolean;
  localPreviewUrl?: string;
};

export function countActiveAttachments(
  chatDocuments: DocumentPublic[],
  pending: PendingAttachment[],
): number {
  const readyDocs = pending
    .filter((item) => item.status === "ready" && item.doc)
    .map((item) => item.doc!);
  const uploadingCount = pending.filter((item) => item.status === "uploading").length;
  return mergeUniqueDocuments(chatDocuments, readyDocs).length + uploadingCount;
}

export function partitionValidUploadFiles(
  files: File[],
  currentCount: number,
  limits: UploadLimits,
): { accepted: File[]; errors: string[] } {
  let count = currentCount;
  const accepted: File[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const validationError = validateUploadFile(file, count, limits);
    if (validationError) {
      errors.push(validationError);
      continue;
    }
    accepted.push(file);
    count += 1;
  }
  return { accepted, errors };
}

export function patchPendingSlot(
  pending: PendingAttachment[],
  localId: string,
  patch: Partial<PendingAttachment>,
): PendingAttachment[] {
  return pending.map((item) => (item.localId === localId ? { ...item, ...patch } : item));
}

export function removePendingSlot(
  pending: PendingAttachment[],
  localId: string,
): PendingAttachment[] {
  return pending.filter((item) => item.localId !== localId);
}

export function restorePendingSlot(
  pending: PendingAttachment[],
  item: PendingAttachment,
  index: number,
): PendingAttachment[] {
  if (pending.some((p) => p.localId === item.localId)) return pending;
  const copy = [...pending];
  copy.splice(Math.min(Math.max(index, 0), copy.length), 0, item);
  return copy;
}
