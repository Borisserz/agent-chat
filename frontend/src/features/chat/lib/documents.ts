/** Pure validation, formatting, deduplication, and token-estimation helpers for chat documents. */

import { formatBytes } from "../../../core/format";
import type { DocumentPublic } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";

export const DEFAULT_UPLOAD_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_UPLOAD_MAX_FILES_PER_CHAT = 10;
export const DEFAULT_UPLOAD_ALLOWED_EXTENSIONS = [".pdf", ".docx", ".doc", ".txt", ".md"];
export const DEFAULT_UPLOAD_ALLOWED_IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
export const DEFAULT_UPLOAD_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_VISION_MAX_IMAGES_PER_TURN = 4;
export const DEFAULT_DOCUMENT_CONTEXT_MAX_TOKENS = 24_000;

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

export function isImageDocument(
  doc: Partial<Pick<DocumentPublic, "kind" | "ext">>,
  allowedImageExtensions: string[] = DEFAULT_UPLOAD_ALLOWED_IMAGE_EXTENSIONS,
): boolean {
  if (doc.kind === "image") return true;
  if (doc.kind === "document") return false;
  const raw = (doc.ext ?? "").trim().toLowerCase();
  if (!raw) return false;
  const ext = raw.startsWith(".") ? raw : `.${raw}`;
  return allowedImageExtensions.includes(ext);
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

export function normalizeClipboardImageFile(file: File, now: Date = new Date()): File {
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
  const name = `image-${hh}-${mm}-${ss}${ext}`;
  return new File([file], name, {
    type: file.type || "image/png",
    lastModified: file.lastModified,
  });
}

export function getFileExtension(filename: string): string {
  const clean = filename.trim();
  const dot = clean.lastIndexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return "";
  return clean.slice(dot).toLowerCase();
}

export function formatDocFormatLabel(extOrName: string): string {
  const raw = extOrName.trim().toLowerCase();
  const ext = raw.startsWith(".") ? raw : getFileExtension(raw) || raw;
  const label = ext.replace(/^\./, "").toUpperCase();
  return label || "FILE";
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
  Partial<Pick<DocumentPublic, "kind" | "ext" | "status" | "message_seq" | "created_at">>;

export function getActiveVisionImageIds(
  docs: VisionWindowDoc[],
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
): Set<string> {
  if (maxVisionImages <= 0) return new Set();
  const byId = new Map<string, { doc: VisionWindowDoc; index: number }>();
  docs.forEach((doc, index) => {
    byId.set(doc.id, { doc, index });
  });
  const readyImages = Array.from(byId.values()).filter(
    ({ doc }) =>
      doc.status !== "parsing" &&
      doc.status !== "failed" &&
      isImageDocument(doc),
  );
  readyImages.sort((a, b) => {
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
    return a.index - b.index;
  });
  const windowSlice = readyImages.slice(-maxVisionImages);
  return new Set(windowSlice.map((entry) => entry.doc.id));
}

export function sumDocumentTokens(
  docs: Array<
    Pick<DocumentPublic, "id" | "char_count" | "token_estimate"> &
      Partial<Pick<DocumentPublic, "kind" | "ext" | "status" | "message_seq" | "created_at">>
  >,
  maxDocTokens?: number,
  maxVisionImages = DEFAULT_VISION_MAX_IMAGES_PER_TURN,
): number {
  const byId = new Map<string, (typeof docs)[number]>();
  for (const doc of docs) {
    byId.set(doc.id, doc);
  }
  const unique = Array.from(byId.values());
  const activeImageIds = getActiveVisionImageIds(unique, maxVisionImages);
  let total = 0;
  for (const doc of unique) {
    if (doc.status === "parsing" || doc.status === "failed") continue;
    if (isImageDocument(doc)) {
      if (!activeImageIds.has(doc.id)) continue;
    }
    total += estimateDocTokens(doc);
  }
  if (maxDocTokens !== undefined && maxDocTokens > 0) {
    return Math.min(total, maxDocTokens);
  }
  return total;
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

export type DocumentPreviewMode = "plain" | "markdown" | "document";

export function resolveDocumentPreviewMode(extOrName: string): DocumentPreviewMode {
  const raw = extOrName.trim().toLowerCase();
  const ext = raw.startsWith(".") ? raw : getFileExtension(raw) || `.${raw}`;
  if (ext === ".txt") return "plain";
  if (ext === ".md" || ext === ".markdown") return "markdown";
  return "document";
}

export type MarkdownFrontmatterEntry = {
  key: string;
  value: string;
};

export function parseMarkdownFrontmatter(source: string): {
  entries: MarkdownFrontmatterEntry[];
  body: string;
} {
  const normalized = (source || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { entries: [], body: source };
  }
  const closeMatch = normalized.slice(4).match(/^([\s\S]*?)\n---(?:\n([\s\S]*)|$)/);
  if (!closeMatch) {
    return { entries: [], body: source };
  }
  const rawBlock = closeMatch[1];
  const rest = closeMatch[2] ?? "";
  const entries: MarkdownFrontmatterEntry[] = [];

  for (const rawLine of rawBlock.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const kv = line.match(/^([A-Za-zА-Яа-яЁё0-9_.-]+)[ \t]*:[ \t]*(.*)$/);
    if (!kv) {
      return { entries: [], body: source };
    }
    let value = kv[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    entries.push({ key: kv[1], value });
  }

  if (entries.length === 0) {
    return { entries: [], body: source };
  }
  return { entries, body: rest };
}
